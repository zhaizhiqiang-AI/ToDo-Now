'use strict';

// 仅在临时目录装配隐藏检查。复用预发包的页面、预加载、主进程与用量代码。
// 不向预发包注入测试，不带入真实剪贴板、Codex 传输、播放器适配器或正式播放助手。
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {makeStage,stagingUsage,stagingDir,originalTree,verifyBundle} = require('./mac-preview');
const {required,regular,inventory} = require('./preview-files');
const {verify} = require('./check-preview');
const {isolate} = require('./check-usage');
const {helperDiagnostics} = require('./helper-diagnostics');
const {readReport} = require('./stability-report');
const project = path.resolve(__dirname,'..');

function soakWatchdog(source,minutes) {
  required(Number.isInteger(minutes) && minutes>=5 && minutes<=60,'持续时间应为 5 至 60 分钟');
  const gate='smoke ? 90000 : 15000';
  required(source.split(gate).length===2,'自检计时保护与预期不符');
  // 仅延长临时副本的自检截止时间。不替换页面时钟、生产超时或打包输入。
  return source.replace(gate,'smoke ? '+(minutes*60000+60000)+' : 15000');
}

function assemble(stage,bundle,{minutes=0,restMinutes=0,recovery=false}={}) {
  const app = path.join(stage,'hidden-ui');
  const resources = path.join(bundle,'Contents/Resources/app');
  function copy(from,to) {
    regular(from);
    const dest = path.join(app,to);
    fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
    fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);
    required(fs.readFileSync(from).equals(fs.readFileSync(dest)),'隔离检查模块与预发资源不一致');
  }
  for (const [,to] of stagingUsage.inputs) {
    if (!to.startsWith('app/')) continue;
    const rel = to.slice(4);
    if (['main/staging-entry.js','main/system-actions.js','main/codex-transport.js','main/music-native.js','main/music-helper.js',
      'native/music-helper.json'].includes(rel)) continue;
    copy(path.join(resources,rel),rel === 'main/private-profile.js' ? 'main/staging-profile.js' : rel);
  }
  for (const [source,dest] of [['staging-ui-profile','main/private-profile'],['staging-ui','tests/adapters-check'],
    ['action-fixtures','tests/action-fixtures'],['clipboard-fixtures','tests/clipboard-fixtures']]) {
    copy(path.join(project,'tests',source+'.js'),dest+'.js');
  }
  if (minutes) {
    const main = path.join(app,'main.js');
    const source = fs.readFileSync(main,'utf8');
    fs.writeFileSync(main,soakWatchdog(source,minutes+restMinutes));
    copy(path.join(project,'tests/stability.js'),'tests/stability.js');
  }
  if(recovery) copy(path.join(project,'tests/recovery.js'),'tests/recovery.js');
  fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'todo-now-ui-check',main:'main.js',minutes,restMinutes,
    hasBalance:true,cli:path.join(bundle,'Contents/MacOS',stagingUsage.cli)}),{flag:'wx',mode:0o600});
  return app;
}

function checkedRuntime() {
  required(process.env.CODEX_SANDBOX!=='seatbelt','受限环境未启动 GUI。');
  const runtime=path.join(project,'node_modules/electron/dist');
  required(inventory(runtime).digest===originalTree,'需项目内已核对的 Electron 44.0.0');
  return path.join(runtime,'Electron.app/Contents/MacOS/Electron');
}

function hiddenArgs(app,profile) {
  return ['--user-data-dir='+profile,'--disable-background-networking','--disable-component-update',app,'--adapters-check'];
}

function runPlan(args) {
  let minutes=0, restMinutes=0, pos=0;
  if(args[0]==='--pomodoro') {
    minutes=25;
    restMinutes=5;
    pos=1;
  } else if(args[0]==='--soak') {
    required(/^(?:[5-9]|[1-5][0-9]|60)$/.test(args[1]),'用法 --soak 分钟数（5 至 60） [预发包标签]');
    minutes=Number(args[1]);
    pos=2;
  }
  required(args.length<=pos+1,'仅支持单个测试模式和一个可选预发包标签');
  const dir=stagingDir(args[pos] ?? stagingUsage.label);
  return {dir,minutes,restMinutes};
}

function main(args) {
  const plan=runPlan(args);
  const {minutes,restMinutes,dir}=plan;
  required(process.platform==='darwin' && process.arch==='arm64','仅支持 macOS arm64');
  const runtime=checkedRuntime();
  const stage = makeStage();
  console.log('隐藏界面检查目录',stage);
  const {bundle,meta} = verify(stage,dir,stagingUsage,{run:true});
  const app = assemble(stage,bundle,plan);
  const ctx = isolate(stage);
  const profile = ctx.startProfile({isPackaged:true});
  const r = spawnSync(runtime,hiddenArgs(app,profile),{cwd:ctx.home,env:ctx.env,
    timeout:100000+(minutes+restMinutes)*60000,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const log = (r.stdout||'')+(r.stderr||'');
  fs.writeFileSync(path.join(stage,'helper-diagnostics.json'),JSON.stringify(helperDiagnostics(r.stderr||'',runtime))+'\n',
    {flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(stage,'ui.log'),log,{flag:'wx',mode:0o600});
  process.stdout.write(log);
  required(!r.error && !r.signal && r.status===0 && log.includes('PASS 隐藏界面收尾'),'隐藏界面验证失败');
  if(minutes) {
    const result=readReport(path.basename(stage));
    required(result.minutes===minutes && Boolean(result.restSamples)===Boolean(restMinutes),'运行记录与请求不符');
    console.log('PASS 心跳和汇总逐条一致',result.samples,'条，最长间隔',result.maxGapMs,'ms');
    if(result.gapsOver16s) console.warn('待复核，心跳间隔超过 16 秒',result.gapsOver16s,'次');
  }
  required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'残留锁或管道');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发包有变动');
  console.log('PASS 签名和资源不变，无残留管道或锁');
}

if (require.main===module) {
  try {main(process.argv.slice(2));}
  catch (error) {console.error(error.message);process.exitCode=1;}
}
module.exports = {assemble,soakWatchdog,checkedRuntime,hiddenArgs,runPlan};
