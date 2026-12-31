'use strict';

// 便携预览只用项目内已校验的发行目录。没有下载、安装、原工程回退或签名身份查找。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { required, regular, realDirectory, inventory, hash } = require('./preview-files');
const { resource, manifest, inspectHelper } = require('../main/music-helper');
const { previousBuild } = require('./previous-builds');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'node_modules/electron/dist');
const name = 'ToDo Now';
const id = 'local.todonow.preview';
const electron = '44.0.0';
// 由项目已验证的官方 macOS arm64 ZIP 在全新目录解包，按 inventory 的规则计算。
const originalTree = '54821580a6ccb6867b7352ce6c9c0dad1fda20860ed43d65d52df3780b800f21';
const helpers = ['', ' (GPU)', ' (Plugin)', ' (Renderer)'];
const archiveName = 'ToDo-Now-' + pkg.version + '-macos-arm64-preview.zip';
const icon = 'ToDo-Now.icns';
const accountFiles=['main/account-query.js','main/account-window.js','preload-account.js','renderer/account.html'];
function bundleInputs(plan,previous) {
  if (!previous) return plan.inputs;
  // 已移除的输入只用于验证原目录中已固定应用树的历史包，不能加入新构建。
  const archived=plan.inputs.filter(([src])=>Object.hasOwn(previous.inputs,src) &&
    (previous.edition>=9 || src!=='main/display-preferences.js') &&
    (previous.edition>=5 || !accountFiles.includes(src)));
  for (const [since,file] of [[7,'main/claude-connection.js'],[8,'main/claude-share.js']]) {
    if (previous.edition>=since && Object.hasOwn(previous.inputs,file)) archived.push([file,'app/'+file]);
  }
  return archived;
}
const appFiles = [
  'main/codex-account.js','main/codex-transport.js',
  'main/display-preferences.js',
  ...accountFiles,
  'LICENSE', 'main.js', 'platform.js', 'preload-island.js', manifest,
  ...['actions','clip-shortcut','clipboard-capture','layout','music-control','music-helper','music-native',
    'private-profile','routes','system-actions','usage','usage-feed','usage-hook','usage-input','usage-pipe']
    .map(f => 'main/' + f + '.js'),
  ...['adapter-views.mjs','agent-usage.mjs','clip-view.mjs','clipboard-store.js','island.css','island.html',
    'island.js','local-player.mjs','model.mjs','preview.css'].map(f => 'renderer/' + f)
];
// 可对交付的同一 .app 做离线自检，无全量测试目录、安装脚本或外部测试代码入口。
const diagnostics = ['action-fixtures','clipboard-fixtures','smoke','window-check','adapters-check','capture-check'];
const inputs = [
  ...appFiles.map(f => [f,'app/' + f]),
  ...diagnostics.map(f => ['tests/' + f + '.js','app/checks/' + f + '.js']),
  [resource,resource], ['assets/' + icon,icon],
  ['node_modules/electron/dist/LICENSE','LICENSE.electron'],
  ['node_modules/electron/dist/LICENSES.chromium.html','LICENSES.chromium.html']
];
// 预发包和便携包使用不同的入口、标识、目录校验模块和输出目录，其他应用资源相同。
const profile = require('../main/staging-profile');
const portable = {id, inputs, archiveName, label:'mac-arm64-daily23', record:'preview.json', main:pkg.main};
const staging = {
  id:profile.id, main:'main/staging-entry.js', record:'staging.json',
  archiveName:archiveName.replace('-preview.zip','-staging.zip'),
  inputs:[
    ...inputs.filter(([,to]) => !to.startsWith('app/checks/')).map(([from,to]) =>
      [from === 'main/private-profile.js' ? 'main/staging-profile.js' : from,to]),
    ['main/staging-entry.js','app/main/staging-entry.js']
  ]
};
// 不改变已交付的两种包。附带命令的预发版沿用同一目录格式，单独输出。
const stagingUsage = {
  ...staging, cli:'todo-now-usage', label:'staging-arm64-daily23',
  archiveName:staging.archiveName.replace('-staging.zip','-staging-usage.zip')
};

function launcherHash(source = 'staging-main.c') {
  const file = path.join(root,'native',source);
  regular(file);
  return hash(fs.readFileSync(file));
}
function metadata(plan) {
  return { name:pkg.name, productName:name, main:plan.main, version:pkg.version, private:true,
    ...(plan !== portable ? {todoNowStaging:true, bundleId:profile.id, profileFormat:profile.format,
      launcherSource:launcherHash(), ...(plan.cli && {usageCLI:plan.cli,usageSource:launcherHash('usage-main.c')})}
      : {todoNowPreview:true}), runtimeVersion:electron };
}

function stagingDir(label = 'staging-arm64') {
  required(/^staging-arm64(?:-[a-zA-Z0-9]{1,24})?$/.test(label),'预发包仅支持 staging-arm64 或 staging-arm64-短标签');
  return path.join(root,'dist',label);
}

function outputDir(label = 'mac-arm64') {
  required(/^mac-arm64(?:-[a-zA-Z0-9]{1,24})?$/.test(label), '目录名须为 mac-arm64 或 mac-arm64-短标签');
  return path.join(root,'dist',label);
}

function makeStage() {
  const base = path.join(realDirectory(root),'.runtime');
  if (!fs.existsSync(base)) fs.mkdirSync(base,{mode:0o700});
  realDirectory(base);
  const tmp = fs.mkdtempSync(path.join(base,'pkg-'));
  for (const folder of ['tmp','home']) fs.mkdirSync(path.join(tmp,folder),{mode:0o700});
  return tmp;
}

function command(stage, file, args, input, cwd = stage) {
  const env = { PATH:'/usr/bin:/bin', HOME:path.join(stage,'home'), TMPDIR:path.join(stage,'tmp') + '/' };
  return execFileSync('/usr/bin/' + file, args, {
    cwd, env, encoding:'utf8', stdio:'pipe', input, timeout:120000, maxBuffer:2*1024*1024
  });
}

function readInfo(stage, bundle) {
  const file = path.join(bundle,'Contents/Info.plist');
  regular(file);
  return JSON.parse(command(stage,'plutil',['-convert','json','-o','-',file]));
}

function updateInfo(stage, bundle, title, identifier, main) {
  const plist = readInfo(stage,bundle);
  const old = plist.CFBundleExecutable || plist.CFBundleName;
  required(old === title.replace(name,'Electron') && plist.CFBundlePackageType === 'APPL', '原始应用标识异常');
  const bin = path.join(bundle,'Contents/MacOS');
  fs.renameSync(path.join(bin,old),path.join(bin,title));
  Object.assign(plist, {
    CFBundleName:title, CFBundleDisplayName:title, CFBundleExecutable:title, CFBundleIdentifier:identifier,
    CFBundleVersion:pkg.version, CFBundleShortVersionString:pkg.version
  });
  if (main) {
    plist.CFBundleIconFile = icon;
    plist.LSApplicationCategoryType = 'public.app-category.productivity';
    plist.LSUIElement = true;
    // 不携带 Electron 示例归档和它的清单，使用独立 Resources/app 目录。
    delete plist.ElectronAsarIntegrity;
    delete plist.NSAppTransportSecurity;
    for (const key of Object.keys(plist)) if (key.endsWith('UsageDescription')) delete plist[key];
  }
  const file = path.join(bundle,'Contents/Info.plist');
  command(stage,'plutil',['-convert','xml1','-o',file,'--','-'],JSON.stringify(plist));
  command(stage,'plutil',['-lint',file]);
}

function preflight(stage, plan) {
  required(process.platform === 'darwin' && process.arch === 'arm64', '请在原生 Apple Silicon Mac 上构建');
  required(pkg.devDependencies.electron === electron && pkg.productName === name && pkg.build.appId === id &&
    pkg.private === true && /^\d+\.\d+\.\d+$/.test(pkg.version) && pkg.main === 'main.js', '工程版本或应用标识异常');
  for (const tool of ['codesign','plutil','ditto','zip','unzip']) fs.accessSync('/usr/bin/'+tool,fs.constants.X_OK);
  for (const dir of ['node_modules','node_modules/electron','node_modules/electron/dist']) {
    realDirectory(path.join(root,dir));
  }
  required(inventory(runtime).digest === originalTree, '项目内 Electron 内容与已核对的 44.0.0 arm64 发行目录不一致');
  const original = readInfo(stage,path.join(runtime,'Electron.app'));
  required(original.CFBundleVersion === electron && original.LSMinimumSystemVersion === '13.0', 'Electron 版本或系统目标不符');
  const native = inspectHelper({checkSource:true});
  required(native.status === 'ready','播放助手检查失败 ' + native.status);
  for (const [input] of plan.inputs) regular(path.join(root,input));
  if (plan !== portable) {
    regular(path.join(root,'native/staging-main.c'));
    if (plan.cli) regular(path.join(root,'native/usage-main.c'));
    required(require('../native/build-music-helper').available(), '预发构建需要本机已有 Apple Clang、ld 和 macOS SDK');
  }
}

function usageHeader(appRoot) {
  const files = ['package.json', 'main/private-profile.js','main/usage.js','main/usage-input.js',
    'main/usage-hook.js','main/usage-pipe.js'];
  return files.map(file => {
    const full = path.join(appRoot,file);
    const info = regular(full);
    required(info.size > 0 && info.size <= 65536,'用量模块大小异常');
    const bytes = hash(fs.readFileSync(full)).match(/../g).map(hex => '0x'+hex);
    return '{"'+file+'",{'+bytes.join(',')+'}},\n';
  }).join('');
}

function compileEntry(stage,bundle,cli) {
  const tools = '/Library/Developer/CommandLineTools';
  const source = path.join(root,'native',cli ? 'usage-main.c' : 'staging-main.c');
  const output = path.join(stage,cli || 'staging-entry');
  const frameworks = path.join(bundle,'Contents/Frameworks');
  if (cli) {
    const header = usageHeader(path.join(bundle,'Contents/Resources/app'));
    fs.writeFileSync(path.join(stage,'usage-files.h'),header,{flag:'wx',mode:0o600});
  }
  execFileSync(tools+'/usr/bin/clang',[
    '-isysroot',tools+'/SDKs/MacOSX.sdk','-arch','arm64','-mmacosx-version-min=13.0',
    '-Wall','-Wextra','-Werror','-O2',...(cli ? ['-I',stage] : []),
    '-F',frameworks,'-framework','Electron Framework',
    '-Wl,-rpath,@executable_path/../Frameworks',source,'-o',output
  ],{cwd:stage,timeout:30000,stdio:'pipe',
    env:{PATH:'/usr/bin:/bin',HOME:path.join(stage,'home'),TMPDIR:path.join(stage,'tmp')+'/'}});
  // 只替换暂存副本中的主程序。签名前保留原始运行时，便携版仍使用原入口。
  fs.renameSync(output,path.join(bundle,'Contents/MacOS',cli || name));
}

function copyApplication(stage, bundle, plan) {
  const original = path.join(runtime,'Electron.app');
  const exclude = new Set(['default_app.asar','electron.icns'].map(f => path.join(original,'Contents/Resources',f)));
  fs.cpSync(original,bundle,{ recursive:true, dereference:false, verbatimSymlinks:true,
    errorOnExist:true, force:false, filter: file => !exclude.has(file) });
  const res = path.join(bundle,'Contents/Resources');
  for (const [from,to] of plan.inputs) {
    const target = path.join(res,to);
    fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o755});
    fs.copyFileSync(path.join(root,from),target,fs.constants.COPYFILE_EXCL);
  }
  const meta = metadata(plan);
  fs.writeFileSync(path.join(res,'app/package.json'),JSON.stringify(meta,null,2)+'\n',{flag:'wx',mode:0o644});
  updateInfo(stage,bundle,name,plan.id,true);
  if (plan !== portable) compileEntry(stage,bundle);
  if (plan.cli) compileEntry(stage,bundle,plan.cli);
  for (const suffix of helpers) {
    const title = name + ' Helper' + suffix;
    const parent = path.join(bundle,'Contents/Frameworks');
    const next = path.join(parent,title+'.app');
    fs.renameSync(path.join(parent,'Electron Helper'+suffix+'.app'),next);
    const tag = suffix ? '.'+suffix.slice(2,-1).toLowerCase() : '';
    updateInfo(stage,next,title,plan.id+'.helper'+tag,false);
    // Chromium 为 Helper 的 Resources 目录申请只读访问。随包放置对应的本地显示名称。
    const labels = { '':'辅助进程', ' (GPU)':'图形进程', ' (Plugin)':'插件进程', ' (Renderer)':'渲染进程' };
    for (const [lang,display] of [['en',title],['zh-Hans',name+' '+labels[suffix]]]) {
      const dir = path.join(next,'Contents/Resources',lang+'.lproj');
      fs.mkdirSync(dir,{recursive:true,mode:0o755});
      const strings = path.join(dir,'InfoPlist.strings');
      fs.writeFileSync(strings,'"CFBundleDisplayName" = "' + display + '";\n',{flag:'wx'});
      command(stage,'plutil',['-lint',strings]);
    }
  }
}

function seal(stage, bundle, plan) {
  // 只在新建的暂存副本上操作。破折号表示本地 ad-hoc，绝不选择证书或时间戳服务。
  const sign = file => command(stage,'codesign',['--force','--sign','-','--timestamp=none',file]);
  const frameworks = path.join(bundle,'Contents/Frameworks');
  for (const item of ['Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib',
    'Electron Framework.framework/Versions/A/Libraries/libvk_swiftshader.dylib',
    'Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler',
    'Squirrel.framework/Versions/A/Resources/ShipIt','Mantle.framework','ReactiveObjC.framework',
    'Squirrel.framework','Electron Framework.framework', ...helpers.map(s => name + ' Helper' + s + '.app')]) {
    sign(path.join(frameworks,item));
  }
  if (plan.cli) sign(path.join(bundle,'Contents/MacOS',plan.cli));
  sign(bundle);
}

function verifyBundle(stage, bundle, plan = portable) {
  const tree = inventory(bundle);
  const info = readInfo(stage,bundle);
  required(info.CFBundleIdentifier === plan.id && info.CFBundleExecutable === name &&
    info.CFBundleShortVersionString === pkg.version && info.LSMinimumSystemVersion === '13.0' &&
    info.CFBundleIconFile === icon && info.LSUIElement === true, '应用清单与项目不符');
  const res = path.join(bundle,'Contents/Resources'), appRoot = path.join(res,'app');
  const bin = path.join(bundle,'Contents/MacOS');
  const entries = [name, ...(plan.cli ? [plan.cli] : [])];
  required(require('node:util').isDeepStrictEqual(fs.readdirSync(bin).sort(),entries.sort()),'可执行入口清单不符');
  for (const entry of entries) {
    const file = path.join(bin,entry);
    regular(file);
    fs.accessSync(file,fs.constants.X_OK);
  }
  if (plan.cli) command(stage,'codesign',['--verify','--strict',path.join(bin,plan.cli)]);
  for (const suffix of helpers) {
    const title = name + ' Helper' + suffix;
    const helper = path.join(bundle,'Contents/Frameworks',title+'.app');
    const plist = readInfo(stage,helper);
    const tag = suffix ? '.'+suffix.slice(2,-1).toLowerCase() : '';
    required(plist.CFBundleExecutable === title && plist.CFBundleIdentifier === plan.id+'.helper'+tag,
      '辅助进程身份不符 ' + title);
    for (const lang of ['en','zh-Hans']) regular(path.join(helper,'Contents/Resources',lang+'.lproj/InfoPlist.strings'));
  }
  const meta = JSON.parse(fs.readFileSync(path.join(appRoot,'package.json'),'utf8'));
  const previous = previousBuild(path.dirname(bundle),tree.digest);
  const expected = metadata(plan);
  if (previous && plan!==portable) expected.launcherSource=previous.launcherSource;
  if (previous && plan.cli) expected.usageSource=previous.usageSource;
  required(require('node:util').isDeepStrictEqual(meta,expected), '包内入口不符合预期');
  const packagedInputs=bundleInputs(plan,previous);
  const allowed = new Set(['app/package.json', ...packagedInputs.map(([,to]) => to)]);
  for (const [rel,kind] of tree.rows) {
    if (rel.startsWith('Contents/Resources/') && kind !== 'dir') {
      required(allowed.delete(rel.slice('Contents/Resources/'.length)), '未声明的资源 ' + rel);
    }
    if (kind === 'link') required(rel.startsWith('Contents/Frameworks/'), '只允许框架内部链接');
    if (kind !== 'exec') continue;
    const data = fs.readFileSync(path.join(bundle,rel));
    required(data.length >= 32 && data.readUInt32LE(0) === 0xfeedfacf &&
      data.readUInt32LE(4) === 0x0100000c && data.readUInt32LE(8) === 0, '可执行架构不符 ' + rel);
  }
  required(!allowed.size,'缺少资源 ' + [...allowed].join(', '));
  for (const [from,to] of packagedInputs) {
    const actual = fs.readFileSync(path.join(res,to));
    if (previous) {
      required(Object.hasOwn(previous.inputs,from) && hash(actual)===previous.inputs[from], '历史资源有变动 ' + to);
    } else {
      regular(path.join(root,from));
      required(fs.readFileSync(path.join(root,from)).equals(actual), '包内资源有变动 ' + to);
    }
  }
  const native = inspectHelper({packaged:true, resourcesPath:res, appRoot});
  required(native.status === 'ready', '包内播放助手异常 ' + native.status);
  command(stage,'codesign',['--verify','--deep','--strict','--verbose=2',bundle]);
  return tree.digest;
}

function verifyArchive(stage, zip, bundle) {
  // ZIP 内只能有这个应用的目录、文件和相对框架链接。不收集运行数据、额外元数据或主机路径。
  const prefix = name + '.app/';
  const expected = new Set([prefix]);
  for (const [file,kind] of inventory(bundle).rows) {
    expected.add(prefix + file + (kind === 'dir' ? '/' : ''));
  }
  const list = command(stage,'unzip',['-Z1',zip]).trimEnd().split('\n');
  for (const file of list) required(expected.delete(file),'压缩包内出现未声明或重复条目');
  required(!expected.size,'压缩包未完整包含应用');
  return list.length;
}

function build(label,plan) {
  const out = plan === portable ? outputDir(label ?? plan.label) : stagingDir(label ?? plan.label);
  required(!plan.cli || process.env.CODEX_SANDBOX !== 'seatbelt',
    '命令版构建需在本机正常终端执行包内命令自检。受限环境仅可静态验证。');
  const stage = makeStage();
  console.log('隔离构建目录',stage);
  preflight(stage,plan);
  const parent = path.dirname(out);
  if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700});
  realDirectory(parent);
  required(!fs.lstatSync(out,{throwIfNoEntry:false}), '目标已存在，保留原包。请使用新的目录标签。');
  const built = path.join(stage,'product');
  fs.mkdirSync(built,{mode:0o700});
  const app = path.join(built,name+'.app');
  copyApplication(stage,app,plan);
  seal(stage,app,plan);
  const appDigest = verifyBundle(stage,app,plan);
  const zip = path.join(built,plan.archiveName);
  command(stage,'zip',['-q','-X','-r','-y',zip,path.basename(app)],undefined,built);
  console.log('PASS ZIP 仅收录应用包本身，条目数',verifyArchive(stage,zip,app));
  const unpacked = path.join(stage,'解包 验证');
  command(stage,'ditto',['-x','-k',zip,unpacked]);
  required(fs.readdirSync(unpacked).join('') === name+'.app' &&
    verifyBundle(stage,path.join(unpacked,name+'.app'),plan) === appDigest, '压缩前后内容不一致');
  if (plan.cli) {
    const {probe} = require('./check-usage');
    probe(stage,app,plan.cli);
    probe(stage,path.join(unpacked,name+'.app'),plan.cli);
  }
  const digest = hash(fs.readFileSync(zip));
  fs.writeFileSync(path.join(built,'SHA256SUMS'),digest+'  '+plan.archiveName+'\n',{flag:'wx'});
  fs.writeFileSync(path.join(built,plan.record),JSON.stringify({
    name, id:plan.id, version:pkg.version, electron, arch:'arm64', minMacOS:'13.0', signing:'ad-hoc',
    archive:plan.archiveName, sha256:digest, appTree:appDigest, electronTree:originalTree,
    ...(plan.cli && {usageCLI:plan.cli, usageSource:launcherHash('usage-main.c')})
  },null,2)+'\n',{flag:'wx'});
  required(!fs.lstatSync(out,{throwIfNoEntry:false}), '目标已存在，已停止');
  fs.renameSync(built,out);
  console.log(plan !== portable ? 'PASS 本地预发包' : 'PASS 本地预览包',path.join(out,name+'.app'));
  console.log('PASS arm64 资源、助手、ad-hoc 完整性与解包复核',appDigest);
  console.log('ZIP SHA-256',digest,plan.archiveName);
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const plan = args[0] === '--staging-usage' ? stagingUsage : args[0] === '--staging' ? staging : portable;
    if (plan !== portable) args.shift();
    required(args.length <= 1,'只接受一个输出目录标签');
    build(args[0],plan);
  } catch (error) {
    console.error('预览包构建停止',error.message);
    process.exitCode = 1;
  }
}
module.exports = { name, id, electron, archiveName, originalTree, inputs, bundleInputs, outputDir, makeStage, verifyBundle,
  verifyArchive, portable, staging, stagingUsage, stagingDir, metadata, usageHeader };
