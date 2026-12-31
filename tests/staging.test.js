'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stagingLayout, id, format } = require('../main/staging-profile');
const { accepts } = require('../main/staging-entry');
const { stagingDir, staging, portable, metadata, makeStage } = require('../scripts/mac-preview');
const { isolate } = require('../scripts/check-staging');
const { available } = require('../native/build-music-helper');
const launch = {isPackaged:true};
const project = path.resolve(__dirname,'..');
const fresh = () => isolate(makeStage());

test('预发和便携包输出、身份、目录模块、主入口隔离。预发包不嵌入检查工具', () => {
  assert.notEqual(portable.id,id);
  assert.equal(staging.id,id);
  assert.equal(stagingDir(),path.join(project,'dist/staging-arm64'));
  for (const label of ['mac-arm64','..','/tmp','staging-arm64/../other','staging-arm64-']) {
    assert.throws(()=>stagingDir(label));
  }
  const meta = metadata(staging);
  assert.equal(meta.main,'main/staging-entry.js');
  assert.equal(meta.profileFormat,format);
  assert.equal(meta.todoNowPreview,undefined);
  assert.equal(meta.todoNowStaging,true);
  assert.equal(metadata(portable).todoNowStaging,undefined);
  assert.equal(new Set(staging.inputs.map(([,to]) => to)).size,staging.inputs.length);
  assert.ok(staging.inputs.some(([f,to]) => f==='main/staging-profile.js' && to==='app/main/private-profile.js'));
  for(const [from,to] of staging.inputs) {
    assert.doesNotMatch(from+' '+to,/(tests|checks)\/|fixture|\.test\.|\.runtime|\.todo-now|\.c$/);
  }
  const common = portable.inputs.filter(([,to]) => !to.startsWith('app/checks/') && to!=='app/main/private-profile.js');
  assert.deepEqual(staging.inputs.filter(([f])=>!f.startsWith('main/staging-')),common);
});

const yes = [[],['--clip'],['--quota'],['--aihubmix'],['--codex-live'],['--codex-once'],['--music'],['--focus'],['-psn_0_12345'],['-psn_0_12345','--quota']];
const no = [['--user-data-dir=elsewhere'],['--user-data-dir','other'],['--smoke'],['--adapters-check'],['--capture-check'],
  ['--aihubmix=synthetic'],['--aihubmix','synthetic'],['--aihubmix','--quota'],
  ['--codex-live=synthetic'],['--codex-once','--codex-live'],['--codex-live','--quota'],['--codex-once','--aihubmix'],
  ['--window-check'],['--check-handoff','--focus'],['-psn_0_1','-psn_0_2'],['-psn_0_1/other'],['--focus','--music'],['--'],['file']];
test('预发启动只接受无参或单个工具，可附带合法 Finder 进程序号', () => {
  for(const args of yes) assert.equal(accepts(args),true);
  for(const args of no) assert.equal(accepts(args),false);
});

test('原生入口在调用 Electron 前拒绝外部开关，测试只链接无界面的替身', {
  skip:!available(),timeout:30000
},() => {
  const ctx = fresh();
  const fake = path.join(ctx.home,'fake.c');
  fs.writeFileSync(fake,'#include <stdlib.h>\nint ElectronMain(int n, char **v) { return (n && v && !getenv("NODE_OPTIONS") && !getenv("NODE_PATH") && !getenv("ELECTRON_RUN_AS_NODE")) ? 37 : 38; }\n',{flag:'wx'});
  const exe = path.join(ctx.home,'entry');
  const tools='/Library/Developer/CommandLineTools';
  const built=spawnSync(tools+'/usr/bin/clang',['-isysroot',tools+'/SDKs/MacOSX.sdk','-arch','arm64',
    '-mmacosx-version-min=13.0','-Wall','-Wextra','-Werror',path.join(project,'native/staging-main.c'),fake,'-o',exe],
    {encoding:'utf8',env:{...ctx.env,PATH:'/usr/bin:/bin'},cwd:ctx.home,timeout:20000});
  assert.equal(built.status,0,built.stderr);
  for (const [list,code] of [[yes,37],[no,2]]) for(const args of list) {
    const result=spawnSync(exe,args,{cwd:ctx.home,timeout:2000,
      env:{...ctx.env,NODE_OPTIONS:'synthetic',NODE_PATH:'synthetic',ELECTRON_RUN_AS_NODE:'1'}});
    assert.equal(result.status,code,JSON.stringify(args));
  }
  assert.equal(fs.existsSync(path.join(ctx.home,'elsewhere')),false);
});

test('目录不跟随应用移动或版本号改变，同一主目录复用，两个主目录严格分离',()=>{
  const a=fresh(), b=fresh();
  const p=a.startProfile(launch);
  assert.equal(p,path.join(a.support,id,'profile'));
  const marker=path.join(a.root,'layout.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(marker,'utf8')),{id,format});
  for(const folder of [a.root,p,path.join(p,'logs'),path.join(p,'tmp')]){
    assert.equal(fs.lstatSync(folder).mode & 0o777,0o700);
  }
  const data=path.join(p,'kept');
  fs.writeFileSync(data,'synthetic',{flag:'wx'});
  const before=[marker,p,data].map(f=>fs.lstatSync(f).ino);
  assert.equal(stagingLayout(a.home).startProfile(launch),p);
  assert.deepEqual([marker,p,data].map(f=>fs.lstatSync(f).ino),before);
  assert.throws(()=>b.privateProfile(p));
  assert.notEqual(b.startProfile(launch),p);
  assert.equal(fs.existsSync(path.join(b.preview,'kept')),false);
});

test('拒绝无效主目录、开发入口、检查模式及数据路径注入。独立脚本不得先建立目录',()=>{
  for (const home of ['',null,'/','relative','/does/../not','/bad\0path']) assert.throws(()=>stagingLayout(home));
  const p=fresh();
  assert.throws(()=>p.privateProfile(p.preview));
  for(const flags of [{isPackaged:false},{checking:true},{forwarding:true},{requested:''},{requested:p.preview}]) {
    assert.throws(()=>p.startProfile({...launch,...flags}));
  }
  const missing=makeStage();
  assert.throws(()=>stagingLayout(missing).startProfile(launch));
  assert.equal(fs.existsSync(path.join(missing,'Library')),false);
  assert.deepEqual(fs.readdirSync(p.support),[]);
});

test('缺失、空、损坏、高版本和其他应用的格式标记不得覆盖，不自动导入便携版数据',()=>{
  for(const data of [null,'','{','x'.repeat(600),JSON.stringify({id,format:2})+'\n',JSON.stringify({id:'other',format})+'\n']){
    const p=fresh();
    fs.mkdirSync(p.root,{mode:0o700});
    const marker=path.join(p.root,'layout.json');
    if(data!==null) fs.writeFileSync(marker,data,{flag:'wx',mode:0o600});
    assert.throws(()=>p.startProfile(launch));
    assert.equal(fs.existsSync(p.preview),false);
    if(data!==null) assert.equal(fs.readFileSync(marker,'utf8'),data);
    else assert.deepEqual(fs.readdirSync(p.root),[]);
  }
});

test('拒绝 Application Support、专属目录、运行目录、标记、临时目录和日志链接',()=>{
  for(const part of ['support','root','profile','layout.json','tmp','logs']) {
    const p=fresh();
    p.startProfile(launch);
    const item=part==='support'?p.support:part==='root'?p.root:
      path.join(['profile','layout.json'].includes(part)?p.root:p.preview,part);
    const saved=path.join(p.home,'substitute');
    fs.renameSync(item,saved);
    fs.symlinkSync(saved,item);
    assert.throws(()=>p.startProfile(launch),part);
  }
  const p=fresh();
  p.startProfile(launch);
  fs.linkSync(path.join(p.root,'layout.json'),path.join(p.home,'other'));
  assert.throws(()=>p.privateProfile(p.preview));
});

test('拒绝其他所有者或可由组写入的目录，不改变实际权限',t=>{
  const p=fresh();
  p.startProfile(launch);
  const original=fs.lstatSync;
  for(const dir of [p.home,p.support,p.root,p.preview]) for(const key of ['mode','uid']) {
    const mock=t.mock.method(fs,'lstatSync',(file,...args)=>{
      const st=original(file,...args);
      if (file===dir) {
        if(key==='uid')st.uid+=1;
        else st.mode|=0o020;
      }
      return st;
    });
    try { assert.throws(()=>p.privateProfile(p.preview)); }
    finally {mock.mock.restore();}
  }
});

test('预发包内用量入口统一指向私有目录。合成快照与 FIFO 不会跨越主目录', {skip:process.platform!=='darwin'},()=>{
  const a=fresh(),b=fresh();
  const root=path.join(makeStage(),'合成 应用.app/Contents/Resources/app');
  const main=path.join(root,'main');
  fs.mkdirSync(main,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify(metadata(staging)),{flag:'wx'});
  for(const [from,to] of staging.inputs.filter(([,to])=>/^app\/main\/(private-profile|usage.*)\.js$/.test(to))) {
    fs.copyFileSync(path.join(project,from),path.join(main,path.basename(to)),fs.constants.COPYFILE_EXCL);
  }
  const run=(ctx,script,input)=>spawnSync(process.execPath,[path.join(main,script),'codex'],{
    cwd:ctx.home,env:ctx.env,encoding:'utf8',input:JSON.stringify(input),timeout:4000});
  const sample={updatedAt:Date.now(),context:14};
  assert.equal(run(a,'usage-input.js',sample).status,1);
  assert.equal(fs.existsSync(a.root),false);
  a.startProfile(launch); b.startProfile(launch);
  assert.equal(run(a,'usage-input.js',sample).status,0);
  assert.equal(require('../main/usage').readUsage(a.preview).data.codex.context,14);
  assert.equal(require('../main/usage').readUsage(b.preview).state,'missing');
  const pipe=spawnSync(process.execPath,['-e',[
    "const {preview}=require('./private-profile'); const reader=require('./usage-pipe').openReader(preview,'codex');",
    "const input={type:'event_msg',timestamp:Date.now(),payload:{type:'token_count',info:{last_token_usage:{total_tokens:42},model_context_window:100}}};",
    "try{const r = require('node:child_process').spawnSync(process.execPath,['usage-hook.js','codex'],{encoding:'utf8',input:JSON.stringify(input),timeout:3000});",
    "if(r.status!==0)throw Error('writer'); process.stdout.write(reader.read())}finally{reader.close()}"
  ].join('\n')],{cwd:main,env:a.env,encoding:'utf8',timeout:6000});
  assert.equal(pipe.status,0,pipe.stderr);
  assert.deepEqual(JSON.parse(pipe.stdout).codex,{context:42,estimated:1});
  assert.equal(fs.readdirSync(a.preview).some(f=>f.endsWith('.fifo')),false);
  assert.deepEqual(fs.readdirSync(b.preview).sort(),['logs','tmp']);
});

test('包核查命令在受限环境仅允许静态模式，禁止直接开启窗口',()=>{
  const p=fresh();
  const result=spawnSync(process.execPath,[path.join(project,'scripts/check-staging.js'),'--run'],
    {env:{...p.env,CODEX_SANDBOX:'seatbelt'},cwd:p.home,encoding:'utf8',timeout:3000});
  assert.equal(result.status,1);
  assert.match(result.stderr,/未启动 GUI|macOS arm64/);
  assert.equal(result.stdout,'');
});
