'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { dataRoot, startProfile } = require('../main/private-profile');
const { outputDir, inputs, electron, id, verifyArchive, portable, stagingUsage, stagingDir, bundleInputs } = require('../scripts/mac-preview');
const { previousBuild } = require('../scripts/previous-builds');
const { inventory } = require('../scripts/preview-files');
const { checkProfile, verify } = require('../scripts/check-preview');

const project = path.resolve(__dirname,'..');
const packageStart = {isPackaged:true, checking:false, forwarding:false};
const check = { ...packageStart, checking:true };

function isolate() {
  const root = path.join(project,'.runtime');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  assert.equal(fs.realpathSync(root),root);
  return fs.mkdtempSync(path.join(root,'check-'));
}

// 最小模拟包。所有目录和数值在本次隔离区内，不接触开发版或已打包的普通预览目录。
function fixture() {
  const dir = isolate(), parent = path.join(dir,'隔离 预览');
  const app = path.join(parent,'ToDo Now.app/Contents/Resources/app');
  const root = path.join(parent,'.todo-now');
  fs.mkdirSync(path.join(app,'main'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(app,'package.json'),'{"todoNowPreview":true}',{flag:'wx'});
  const modulePath = name => path.join(app,'main',name+'.js');
  for (const name of ['private-profile','usage','usage-input','usage-hook','usage-pipe']) {
    fs.copyFileSync(path.join(project,'main',name+'.js'),modulePath(name),fs.constants.COPYFILE_EXCL);
  }
  return {dir,parent,app,root,modulePath,profiles:require(modulePath('private-profile'))};
}

test('打包根跟随 .app 位置，开发根不变。拒绝相对路径、目录伪装和开发入口混用', () => {
  const {app,root,profiles} = fixture();
  assert.equal(dataRoot(project,false),path.join(project,'.runtime'));
  assert.equal(dataRoot(app,true),root);
  assert.equal(profiles.root,root);
  assert.throws(()=>dataRoot('Contents/Resources/app',true));
  assert.throws(()=>dataRoot(project,true));
  assert.throws(()=>dataRoot(app+'.asar',true));
  assert.throws(()=>startProfile(packageStart));
  assert.throws(()=>profiles.startProfile({isPackaged:false,checking:false}));
  assert.equal(fs.existsSync(root),false);
});

test('包内普通启动复用专有目录，每项自检独占新目录，转交只能复用已有检查目录', () => {
  const {app,root,profiles:p} = fixture();
  const before = inventory(app).digest;
  const preview = p.startProfile(packageStart);
  assert.equal(preview,path.join(root,'preview'));
  assert.equal(p.startProfile(packageStart),preview);
  const first = p.startProfile(check), second = p.startProfile(check);
  assert.notEqual(first,second);
  assert.notEqual(first,preview);
  for (const dir of [preview,first,second]) {
    assert.equal(p.privateProfile(dir),dir);
    assert.equal(fs.lstatSync(dir).mode & 0o777,0o700);
    assert.equal(fs.lstatSync(path.join(dir,'tmp')).mode & 0o777,0o700);
  }
  const forward = { ...check,forwarding:true };
  assert.equal(p.startProfile({...forward,requested:first}),first);
  for (const requested of [preview,root,path.join(root,'check-000000'),isolate(),undefined]) {
    assert.throws(()=>p.startProfile({...forward,requested}));
  }
  assert.equal(inventory(app).digest,before);
});

test('普通预览与自检均拒绝由外部参数指定可写目录，根目录、预览和临时目录的链接被拒绝', () => {
  for (const opt of [packageStart,check]) {
    const {root,profiles:p} = fixture();
    for (const requested of ['',isolate(),p.preview,path.join(root,'check-000000')]) {
      assert.throws(()=>p.startProfile({...opt,requested}));
    }
    assert.equal(fs.existsSync(root),false);
  }
  for (const part of ['root','preview','tmp']) {
    const {root,dir,profiles:p} = fixture();
    const other = path.join(dir,'未触碰');
    fs.mkdirSync(other,{mode:0o700});
    const link = part === 'root' ? root : part === 'preview' ? p.preview : path.join(p.preview,'tmp');
    fs.mkdirSync(path.dirname(link),{recursive:true,mode:0o700});
    fs.symlinkSync(other,link);
    assert.throws(()=>p.startProfile(packageStart));
    assert.deepEqual(fs.readdirSync(other),[]);
  }
});

test('独立包内数值入口只写包旁普通目录，检查目录不复用样本。停用的事件入口不读取个人来源', () => {
  const { profiles:p,modulePath,dir } = fixture();
  const normal = p.startProfile(packageStart), isolated = p.startProfile(check);
  const cli = file => spawnSync(process.execPath,[modulePath(file),'codex'],{
    env:{HOME:dir,PATH:'',TMPDIR:dir+'/'}, cwd:dir, input:JSON.stringify({context:21,updatedAt:Date.now()}),
    encoding:'utf8',timeout:4000
  });
  assert.equal(cli('usage-input').status,0);
  const {readUsage} = require(modulePath('usage'));
  assert.equal(readUsage(normal).data.codex.context,21);
  assert.equal(readUsage(isolated).state,'missing');
  assert.equal(cli('usage-hook').status,0);
  assert.deepEqual(fs.readdirSync(normal).sort(),['tmp','usage-codex.json']);
});

test('已主动开启的包内 FIFO 接收另一进程的合成用量，停用释放端点且不落盘', {
  skip:process.platform !== 'darwin'
}, () => {
  const {profiles:p,modulePath,dir} = fixture();
  const normal = p.startProfile(packageStart);
  const reader = require(modulePath('usage-pipe')).openReader(normal,'codex');
  try {
    const proc = spawnSync(process.execPath,[modulePath('usage-hook'),'codex'],{
      cwd:dir, env:{HOME:dir,PATH:'',TMPDIR:dir+'/'}, encoding:'utf8',timeout:4000,
      input:JSON.stringify({type:'event_msg',timestamp:Date.now(),payload:{type:'token_count',
        info:{last_token_usage:{total_tokens:135},model_context_window:1000},model:{display_name:'ignored'}}})
    });
    assert.equal(proc.status,0);
    assert.equal(proc.stdout,'');
    assert.equal(proc.stderr,'');
    const frame = reader.read();
    assert.deepEqual(JSON.parse(frame).codex,{context:13.5,estimated:1});
    assert.doesNotMatch(frame,/ignored/);
  } finally {reader.close();}
  assert.deepEqual(fs.readdirSync(normal),['tmp']);
});

test('第二十三版使用独立标签，旧包及同版复验包仅按原位置及历史摘要静态检查',()=>{
  assert.equal(portable.label,'mac-arm64-daily23');
  assert.equal(stagingUsage.label,'staging-arm64-daily23');
  for (const plan of [portable,stagingUsage]) {
    assert.ok(!bundleInputs(plan).some(pair=>pair.some(name=>/claude/i.test(name))));
  }
  const trees=[
    [portable,outputDir,10,'mac-arm64-daily10','cca116aeb1e71f9ca4d83f744945c2c5dcb8b21dfe5ea9b63e881b58ee69ffa6'],
    [stagingUsage,stagingDir,10,'staging-arm64-daily10','9254f89905899eec6fe7243c9c1cdbd6df9525a6c268837c510fe6e9c57c0d0d'],
    [portable,outputDir,11,'mac-arm64-daily11','e79fab3e96ed734d11aa600df374b11d642a81903d2d8746474a6a5d3541a6a8'],
    [stagingUsage,stagingDir,11,'staging-arm64-daily11','cfc428549e67d1c5bc8d11072f60e05024acbe9aeb063100f25cb2290d3dbbea'],
    [portable,outputDir,12,'mac-arm64-daily12','24e1bff8c9993c6b73cfec3a1d7ad83e6f963357e9550cfe72153773437591f0'],
    [stagingUsage,stagingDir,12,'staging-arm64-daily12','cbf86a5405e28f057b75e0c01800b670ff2016f21c7748306e2be7f672f1e8c8'],
    [portable,outputDir,13,'mac-arm64-daily13','3fae4073409745068d0ad6efee7a562686ad00fb2afbbc86509a518e9e4107a9'],
    [stagingUsage,stagingDir,13,'staging-arm64-daily13','f33cd2736d6d997cfa6e441b3e888efd2a764d211089cd14cd4877eb75761b80'],
    [portable,outputDir,14,'mac-arm64-daily14','1f231556d9d32a4ad448257fa5fe23ed37ce9b0853cbd43ea2aed267fff73fb2'],
    [stagingUsage,stagingDir,14,'staging-arm64-daily14','07c9b402dc95827f2b72a53cb2ace9e1db06bb8f214f562444d2ce8b37e39fc8'],
    [portable,outputDir,15,'mac-arm64-daily15','92a91365461dc16c8cbe574d1877e62926cc6f83db87cce62fa9bc3964af6a8b'],
    [stagingUsage,stagingDir,15,'staging-arm64-daily15','ff2400b6395fc5c76b52ad34dbf12a864d45ae463188b4261c512478c100cadb'],
    [portable,outputDir,16,'mac-arm64-daily16','6fa7f0d64c4bee540245164d763a93bd7171f58643d2462ffebfe418c182841f'],
    [stagingUsage,stagingDir,16,'staging-arm64-daily16','d539361004d4fc52d340576e133e10d6f055325217334cc2a328e76d74df7c64'],
    [portable,outputDir,17,'mac-arm64-daily17','5295151f8f861559020e22032c303fdddf33e76540a6f6740c0c14f154877c6b'],
    [stagingUsage,stagingDir,17,'staging-arm64-daily17','17aa2778518e4d6787752e4a70fa259a7012a22f27eee8f02cacc9e7a39a155d'],
    [portable,outputDir,18,'mac-arm64-daily18','f2f3db71b873a00549bfa7ea65963a1d32242cd5b7b3f8fa37c33f29c88159e0'],
    [stagingUsage,stagingDir,18,'staging-arm64-daily18','02a4ab945c72967bf38879249a62c9709303952abbb02f2af62a637e7f0ec203'],
    [portable,outputDir,19,'mac-arm64-daily19','ebeaa22c2c16415d3f25cbb96744c5e8e4ddb5fd1a2a808ef0e6c60edd4efcc7'],
    [stagingUsage,stagingDir,19,'staging-arm64-daily19','bf2b3e7523ee27710df69522b037f9341a97e2978bafdb68d818042ec2cc8f7a'],
    [portable,outputDir,20,'mac-arm64-daily20','de8242c5b42ec7f3e3389c9bcc6d3791ae700026aaa628ab9e8330d41f4264d9'],
    [stagingUsage,stagingDir,20,'staging-arm64-daily20','0ec45145d11e04982367cd9ce47c8e91a3de4fefd00de96000a4da4c45ce7a67'],
    [portable,outputDir,20,'mac-arm64-daily20b','3a85df8029445c4eae5c04b9b2acea93fae1d6d19b8cc6e4f57570db5db73d9d'],
    [stagingUsage,stagingDir,20,'staging-arm64-daily20b','4cb050c7e1f7f87679a2badeddb1c478a7eed2cfc282faf112e032ae12e1aa7c'],
    [portable,outputDir,21,'mac-arm64-daily21','38cde8a21224cdc3b2455f1288c1253579b55cb366202ea438367b4802c23ec4'],
    [stagingUsage,stagingDir,21,'staging-arm64-daily21','a4e94e808746929a6d1e2a86ffd195394332a3953b16c18517e89c01b1335af7'],
    [portable,outputDir,22,'mac-arm64-daily22','cd0016eed6f2c5944c36de645181efffcc12753a717d2c0c978b745ee1e579b2'],
    [stagingUsage,stagingDir,22,'staging-arm64-daily22','3fc75da773a850f9e898378f8a7f2b98b99a6a0a5c2c8957b0a28d2f041b0d41']
  ];
  for(const [plan,dir,edition,label,digest] of trees) {
    const record=previousBuild(dir(label),digest);
    assert.equal(record.edition,edition);
    assert.throws(()=>verify(null,dir(label),plan,{run:true}),/旧包仅支持 --verify/);
    if (edition===11) {
      assert.equal(record.inputs['main/claude-connection.js'],'f91634d0840dc4afcbc443359eb18dd68cfb141855f1c734436331d6f73ac42b');
      assert.equal(previousBuild(dir(label.replace('daily11','daily10')),digest),null);
    }
    if (edition===12) {
      assert.equal(record.inputs['main/claude-connection.js'],'dd881bf9ea8c4dc2dc082074fce3c401a5e9477197615fe0330483b3746644ff');
      assert.equal(record.usageSource,'94fd4ddefb02d4f775e7a480c1adf3f258cbfcaf73bee34a7895ec3d8b8b3ae8');
    }
    if (edition===13) {
      assert.equal(record.zip,plan===portable ?
        '2871623efc35ecb7891e831b4778f38569c982d57c20adde7ae7af466b13e8c3' :
        '28afa8cb8d5ec77f573b5bcf41dda343119786978cc3a6e7fee6e38c45852358');
      assert.equal(record.inputs['main.js'],'7f5015e3c145b4fda39fe617f457126875ee9d6a639a03e5faf4d7b2412de980');
      assert.equal(record.inputs['tests/window-check.js'],'988e043f1f3e883ae338871b8611e83e039eae1293b74cb709ff7dc864b9732d');
    }
    if (edition===14) {
      assert.equal(record.daily14,true);
      assert.equal(record.zip,plan===portable ?
        '479856c6e6d87f01109f3699572282bd6e3521a9a758870b785b6ceba3e7473c' :
        'b020f1f8dfffeb6fb7805df8db4ca341b0ca8fd4ec9bc577eedc24b2bbe9fa19');
      assert.equal(record.inputs['main.js'],'4c629d02ab3a36453216fb8f6c8437d27fc1ba31bbe398cd91d2090a5f5df807');
      assert.equal(record.inputs['main/clipboard-capture.js'],'dedc528f593ea114260628f06a364354f13b104604584e824a67ee7c65295b6b');
      assert.equal(record.inputs['tests/window-check.js'],'ba5aac312c1b444e5f01afcc5d5247b701870cd48698e31f66c3b264fc5b83af');
      assert.equal(previousBuild(dir(label.replace('daily14','daily13')),digest),null);
    }
    if (edition===15) {
      assert.equal(record.daily15,true);
      assert.equal(record.zip,plan===portable ?
        'bae5d4b732f17ae9e493be20f2bf8822f82d2cb84528d2367d4b20efc70bf7cd' :
        '46fccd3395024295666ee32c431030f20d75313db26aad8d52dd29266355979a');
      assert.equal(record.inputs['main/clipboard-capture.js'],'17e809d7bc1c340bb69feacd2e78ed1f4f88e7c99948aae7b3fe87765f838836');
      assert.equal(record.inputs['renderer/clip-view.mjs'],'d791bbbd9ff2d7c20ef29e47c98c8dffc99aad95dc8a45d8485da5a15cdb2e16');
      assert.equal(record.inputs['tests/capture-check.js'],'af95c68fa925eed22f9bbdbfd8624f4b3cc5c2f2c433616837be40a06a3174aa');
      assert.equal(previousBuild(dir(label.replace('daily15','daily14')),digest),null);
    }
    if (edition===16) {
      assert.equal(record.daily16,true);
      assert.equal(record.zip,plan===portable ?
        '48d6e5b0c207e3eb09f546a8bc8c5d5c6a5a17d5e9319e1f33d78cc2663ce941' :
        '5cba6d4ce41b81a4bbbac98fe148a0440bce6cf016db4770e49b75db6001e5d8');
      assert.equal(record.inputs['main/codex-account.js'],'59e16185cfa149eb5361d4318c5ae6820b9fc08b3fe9d991a8c86334a060b864');
      assert.equal(record.inputs['main/layout.js'],'19cb55e50856bfb070f01af39c354b511e5345be5903dcb5670352a236fa7abc');
      assert.equal(record.inputs['renderer/clip-view.mjs'],'b6d83b62ba3e15cabbfce1b945ef9e38eb90c084f79a3cd26ab4912194fcc908');
      assert.equal(record.inputs['tests/capture-check.js'],'0bdab5fe880d879cf2ab8f801697c9896aef15fb9d4b1ad4ebff38432c5b88bd');
      assert.equal(previousBuild(dir(label.replace('daily16','daily15')),digest),null);
    }
    if (edition===17) {
      assert.equal(record.daily17,true);
      assert.equal(record.zip,plan===portable ?
        '954bc5f478e0adcbfff1d7f2187655a261310790fc90882769b6f2410a2f3c37' :
        'bf484a7d8c421867bcd255e5255de128c27654f9fd5a251fd106d2a474f4b702');
      assert.equal(record.inputs['main/music-control.js'],'5a1bb569678c1008c2bf77da124c3da79d4553dab820fe7791c7db10a7e0df57');
      assert.equal(record.inputs['renderer/island.js'],'c3c832810295a71625e27d67aa162d03178685d44dc2405515218a210a509ad8');
      assert.equal(record.inputs['renderer/clip-view.mjs'],'ecc78a2dc15b037342eb58c1e3d72e0c280ac00b5f39199cee5cdc0e6837b1ef');
      assert.equal(record.inputs['tests/capture-check.js'],'aa7ca53ba11f6235f196319aac18c0847bab0efdefd85cf3f339272e8bdd23d6');
      assert.equal(previousBuild(dir(label.replace('daily17','daily16')),digest),null);
    }
    if (edition===18) {
      assert.equal(record.daily18,true);
      assert.equal(record.zip,plan===portable ?
        'b87a5182c5cebc767bd491e1528cc873107295ced2211e9fb85063b486e23992' :
        '3ec6f9f4a681ad1b1ad3bcd91071045fc71033288e92bd54c69ec96b2097bc7c');
      assert.equal(record.inputs['main/codex-transport.js'],'e01626a4f8bb4e262bfe7225010262c24598a8c6d5f02206194828090ff80724');
      assert.equal(record.inputs['main/clipboard-capture.js'],'a29d3e2dafa8fa679f096d56a4990e6244072f0e02d0ee5c63f014bcd64f2f7f');
      assert.equal(record.inputs['renderer/clip-view.mjs'],'c784655367a78dadad3f211b6dd2f4781663aa8c507e2f4e6bc8f464fa444ee6');
      assert.equal(record.inputs['tests/capture-check.js'],'4168a5569e07c967506878aafa0b849990cb60c8caece3d2f36c48cc8a78eceb');
      assert.equal(previousBuild(dir(label.replace('daily18','daily17')),digest),null);
    }
    if (edition===19) {
      assert.equal(record.daily19,true);
      assert.equal(record.zip,plan===portable ?
        '6f4e0c50fbca9ab139b6bb050fdef73da9367a963f79f95d966c471718798f2f' :
        '4cdaba962750498a99e5ae1793db65bfe406158bbc354d483ac5bb2875d790c5');
      assert.equal(record.inputs['main/clip-shortcut.js'],'fd3147a1971d0dc61088e8c2440c2aded7ce5645b7144911e418b16fb15bd6a3');
      assert.equal(record.inputs['main/codex-account.js'],'35143986756f41e7c4e44476573eaaa91a7e551d0318d885a58631b14d7f73f4');
      assert.equal(record.inputs['renderer/island.js'],'5ca68fa45a436e5578707a613a816c888066a283c16802ede3baf06ac5de0ffc');
      assert.equal(record.inputs['tests/adapters-check.js'],'b5608e1863e749456e9d03d48ceaeee6b70d4d58318ad7104afd8b266d3c570a');
      assert.equal(previousBuild(dir(label.replace('daily19','daily18')),digest),null);
    }
    if (label.endsWith('daily20b')) {
      assert.equal(record.daily20b,true);
      assert.equal(record.daily20,false);
      assert.equal(record.zip,plan===portable ?
        '67c485acaf9fbd65b59ecfba5f3c95534a0ac71eec898cd030d7f9437db719ab' :
        '87d37d409d6a6e5ce2e89842e3748c6374f9959e4225b532477db2c6198e4a77');
      assert.equal(record.inputs['main.js'],'76d8f59c5dbb08228fd1e3ba1beaf71cef1eb57df76985025570653c63b7300d');
      assert.equal(record.inputs['main/clip-shortcut.js'],'3acbba11f6baba841c68f35e8dce3dd0f5bed0115cab54c764a48dc7b68a940d');
      assert.equal(record.inputs['main/codex-account.js'],'6d74f042d66d918d109fd6846b105896106805af5447248161226ea7b225e324');
      assert.equal(previousBuild(dir(label.slice(0,-1)),digest),null);
    } else if (edition===20) {
      assert.equal(record.daily20,true);
      assert.equal(record.daily20b,false);
      assert.equal(previousBuild(dir(label+'b'),digest),null);
      assert.equal(record.zip,plan===portable ?
        'f5761c3c51a49315249d29b4c864df0bf5d2bc578ce41aa2e03c8c0044986cc1' :
        '9266ad70c85128651df793ebfebd014e8a938206e94f2893a667a12e69365440');
      assert.equal(record.inputs['main/clip-shortcut.js'],'d1788b02a93039079892f6b3feee99b421837639c9eeb8b448f5a2eb3d36fbc7');
      assert.equal(record.inputs['main/codex-account.js'],'6d74f042d66d918d109fd6846b105896106805af5447248161226ea7b225e324');
      assert.equal(record.inputs['renderer/island.js'],'8ab7ff0da8d77ae6c2607a10b9675ba9fea06ff586d8430057fb79f0203002f7');
      assert.equal(record.inputs['renderer/model.mjs'],'1fc7fe46e09dddb1529474d17070d2ba11b0a3c7a7fd26d084a86735e415187d');
      assert.equal(previousBuild(dir(label.replace('daily20','daily19')),digest),null);
    }
    if (edition===21) {
      assert.equal(record.daily21,true);
      assert.equal(record.zip,plan===portable ?
        'dd41c2e23cc0455da6ebd57f0c3ae7599654a92dbf448b0bc7ecd1a70c78ebbb' :
        '097f479a83c374fe258e46d522dbde5e7ab14c6f4df7c57fed1ccd6a8f0598cc');
      assert.equal(record.inputs['main.js'],'a76f4f76bca8422099053a7de88e02739bf081fefd6a0df67e2a0403eb6e0ad6');
      assert.equal(record.inputs['main/layout.js'],'1d4a77f42f23911b59b81d2b5fa454004e78bb9a407bdd41ce42c15584ec8ad6');
      assert.equal(record.inputs['main/clip-shortcut.js'],'3acbba11f6baba841c68f35e8dce3dd0f5bed0115cab54c764a48dc7b68a940d');
      assert.equal(record.inputs['renderer/island.js'],'50b6d0f010e2947551cd4a356ae145bbc500224877726e8adbb99e3b75bd58c5');
      assert.equal(record.inputs['tests/adapters-check.js'],'463e17cfa3d5392711d8d4d4f3d7e60fe5e656c636376bad49ee7d8e84cf8d88');
      assert.equal(previousBuild(dir(label.replace('daily21','daily20b')),digest),null);
    }
    if (edition===22) {
      assert.equal(record.daily22,true);
      assert.equal(record.zip,plan===portable ?
        '8d99cfe8990650530e359793b4238fcebd959234a7b3e79d405d68be0a4580a3' :
        '60c360c786fe61e2c0763e039677058b323410cd3c7d05aabd518b5a56968e63');
      assert.equal(record.inputs['main/codex-account.js'],'a8329d84c659a37e38d20b1e80bc4941a797e858c44da6296e411a6b9a27efc1');
      assert.equal(record.inputs['main/layout.js'],'18849c2db28625043884d5a8b8eacc09db1e8a1dcdbe6b980d125bceb944dc90');
      assert.equal(record.inputs['renderer/island.js'],'d1dea8cfb439ed919a08775ff575d3ef1b8f262b57513cdb643aeced52c66239');
      assert.equal(record.inputs['tests/capture-check.js'],'ea5ed04a447b24cbf2f5646fe8d3e112b2fc0e4289be2d62d58397de90903c8b');
      assert.equal(previousBuild(dir(label.replace('daily22','daily21')),digest),null);
    }
    if (edition>=18) {
      assert.deepEqual(bundleInputs(plan,record),plan.inputs);
      assert.equal(plan.inputs.length,plan===portable ? 47 : 42);
    }
    if (edition>=13) {
      assert.equal(record.usageSource,'7d14ff129022865042d5c2cb767b45ee0cdb547a691a5083a309123f07dd6746');
      assert.ok(!Object.keys(record.inputs).some(file=>/claude/i.test(file)));
    }
    assert.equal(record.launcherSource,'853be7cfe6ff20bd4cf918c85906b177f599af809659732b34e3d1d93d1d1418');
    assert.equal(previousBuild(dir(label),'0'.repeat(64)),null);
    assert.equal(previousBuild(dir(plan.label),digest),null);
    const files=bundleInputs(plan,record).map(([source])=>source);
    for(const file of ['main/codex-account.js','main/codex-transport.js','main/display-preferences.js'])
      assert.ok(files.includes(file));
    for(const file of ['main/claude-connection.js','main/claude-share.js'])
      assert.equal(files.includes(file),edition<=12);
    for(const file of files) assert.match(record.inputs[file],/^[a-f0-9]{64}$/);
    const older=previousBuild(stagingDir('staging-arm64-daily9'),'5ffbe8a22556f262211bb24a95c6be5546e6a261c9d69dbcfd73d5e1282f9ef7');
    assert.ok(!bundleInputs(plan,older).some(([source])=>source.startsWith('main/codex-')));
  }
});

test('构建清单固定官方版本和产物范围，拒绝相邻项目及不受控输出位置', () => {
  const pkg = require('../package.json');
  assert.equal(id,pkg.build.appId);
  assert.equal(electron,pkg.devDependencies.electron);
  assert.equal(pkg.scripts['build:preview'],'node scripts/mac-preview.js');
  assert.equal(pkg.scripts['test:preview'],'node scripts/check-preview.js');
  assert.equal(outputDir(),path.join(project,'dist/mac-arm64'));
  for (const label of ['../other','mac-arm64/..','../TO-DO-Panel-main','/Applications','mac-arm64-','']) {
    assert.throws(()=>outputDir(label));
  }
  assert.equal(inputs.length,new Set(inputs.map(([,target])=>target)).size);
  for (const [source,target] of inputs) {
    assert.ok(path.resolve(project,source).startsWith(project+path.sep));
    assert.doesNotMatch(target,/^\/|\.\.|\.runtime|node_modules|\.test\.js|launch\.js|build-music|electron-runtime|^docs\/|\.m$/);
  }
  assert.ok(inputs.some(([source]) => source === 'native/prebuilt/darwin-arm64/music-send'));
  assert.ok(inputs.some(([,target]) => target === 'app/native/music-helper.json'));
});

test('离线目录摘要识别字节或链接变化，拒绝越界链接、硬链接与符号链接根', () => {
  const base = isolate(), dir = path.join(base,'发行目录');
  fs.mkdirSync(dir,{mode:0o700});
  const file = path.join(dir,'module');
  fs.writeFileSync(file,'A',{flag:'wx'});
  const first = inventory(dir).digest;
  fs.writeFileSync(file,'B');
  assert.notEqual(inventory(dir).digest,first);
  fs.symlinkSync('module',path.join(dir,'internal'));
  assert.ok(inventory(dir).rows.some(([,kind]) => kind === 'link'));
  const alias = path.join(base,'alias');
  fs.symlinkSync(dir,alias);
  assert.throws(()=>inventory(alias),/不安全/);
  fs.linkSync(file,path.join(dir,'another'));
  assert.throws(()=>inventory(dir),/不安全/);
  const sub = path.join(base,'sub');
  fs.mkdirSync(sub,{mode:0o700});
  fs.symlinkSync('../发行目录',path.join(sub,'outside'));
  assert.throws(()=>inventory(sub),/链接越界/);
});

test('包内回归证据必须对应独立检查目录，错误数量、假图片或残留实例锁不得通过', () => {
  const {parent,profiles:p} = fixture();
  const dir = p.startProfile(check);
  const line = '自检目录 ' + dir;
  assert.equal(checkProfile(parent,line,'自检目录',0),path.basename(dir));
  assert.throws(()=>checkProfile(parent,'自检目录 '+p.preview,'自检目录',0));
  assert.throws(()=>checkProfile(parent,line,'自检目录',1));
  fs.writeFileSync(path.join(dir,'SingletonLock'),'synthetic',{flag:'wx'});
  assert.throws(()=>checkProfile(parent,line,'自检目录',0),/残留/);
  fs.writeFileSync(path.join(dir,'bad.png'),'synthetic',{flag:'wx'});
  assert.throws(()=>checkProfile(parent,line,'自检目录',1),/界面图无效/);
});

test('受限命令环境的预览包回归在启动 GUI 前停止', () => {
  const proc = spawnSync(process.execPath,[path.join(project,'scripts/check-preview.js')],{
    env:{CODEX_SANDBOX:'seatbelt'},encoding:'utf8',timeout:5000
  });
  assert.equal(proc.status,1);
  assert.match(proc.stderr,/未启动 GUI|仅支持 macOS arm64/);
  assert.equal(proc.stdout,'');
});

test('ZIP 仅允许应用文件及包内相对链接，附带外部测试文件或缺失应用文件时必须失败', {
  skip: process.platform !== 'darwin'
}, () => {
  const stage = isolate(), app = path.join(stage,'ToDo Now.app');
  for (const sub of ['home','tmp','ToDo Now.app']) fs.mkdirSync(path.join(stage,sub),{mode:0o700});
  fs.writeFileSync(path.join(app,'stub'),'synthetic',{flag:'wx'});
  fs.symlinkSync('stub',path.join(app,'link'));
  fs.writeFileSync(path.join(stage,'outside'),'synthetic',{flag:'wx'});
  const zip = (name,extra=[]) => {
    const out = path.join(stage,name+'.zip');
    const proc = spawnSync('/usr/bin/zip',['-q','-X','-r','-y',out,'ToDo Now.app',...extra],{
      cwd:stage,env:{PATH:'',HOME:path.join(stage,'home'),TMPDIR:path.join(stage,'tmp')+'/'},timeout:5000
    });
    assert.equal(proc.status,0);
    return out;
  };
  const correct=zip('ok');
  assert.equal(verifyArchive(stage,correct,app),3);
  assert.throws(()=>verifyArchive(stage,zip('bad',['outside']),app),/未声明/);
  fs.writeFileSync(path.join(app,'new'),'synthetic',{flag:'wx'});
  assert.throws(()=>verifyArchive(stage,correct,app),/未完整/);
});
