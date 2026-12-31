'use strict';
// 只在显式授权入口编译通用板接收窗口。演练和正常构建均不包含该入口。
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process');
const {makeStage,stagingDir,stagingUsage,verifyBundle}=require('./mac-preview');
const {assemble,checkedRuntime,hiddenArgs}=require('./check-staging-ui');
const {verify}=require('./check-preview');
const {isolate}=require('./check-usage');
const {required,regular}=require('./preview-files');
function mode(args) {
  required(Array.isArray(args) && args.length===1 && ['--rehearse','--authorized-text-only'].includes(args[0]),
    '未执行。演练请指定 --rehearse。一次系统文字写入与手动粘贴需另行授权。');
  return args[0]==='--authorized-text-only';
}
function run(args) {
  const real=mode(args);
  required(process.platform==='darwin' && process.arch==='arm64','仅限 macOS arm64');
  const runtime=checkedRuntime(),stage=makeStage();
  console.log('文字核对目录',stage);
  const {bundle,meta}=verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app=assemble(stage,bundle),dir=path.join(app,'tests');
  const ctx=isolate(stage),profile=ctx.startProfile({isPackaged:true});
  const source=file=>path.resolve(__dirname,'../tests',file);
  const include=path.resolve(process.execPath,'../../include/node');
  regular(path.join(include,'node_api.h'));
  function compile(from,to,flags) {
    regular(source(from));
    execFileSync('/usr/bin/clang',['-arch','arm64','-fno-modules','-fobjc-arc','-Wall','-Wextra','-Werror',
      '-framework','AppKit','-I',include,...flags,source(from),'-o',path.join(dir,to)],
      {cwd:stage,env:{...ctx.env,PATH:'/usr/bin:/bin'},timeout:20000,stdio:'pipe'});
  }
  compile('text-receiver.m','text-receiver',['-DTEXT_SYSTEM='+Number(real)]);
  compile(real?'write-sequence.m':'private-board.m',real?'local-sequence.node':'local-private.node',
    ['-bundle','-undefined','dynamic_lookup']);
  function copy(from,to) {
    regular(from);
    fs.copyFileSync(from,path.join(dir,to));
  }
  copy(path.join(bundle,'Contents/Resources/app/main/system-actions.js'),'writer-adapter.js');
  copy(source('electron-write-pair.js'),'electron-write-pair.js');
  copy(source('text-receipt.js'),'adapters-check.js');
  if(!real) copy(source('private-board.js'),'private-board.js');
  const env=real?{TODO_NOW_WRITE_TRIAL:'authorized-text-check'}:
    {TODO_NOW_WRITE_TRIAL:'named-text-check',TODO_NOW_PRIVATE_BOARD:'isolated',TODO_NOW_FOCUS_TEST:'yes'};
  const child=spawnSync(runtime,hiddenArgs(app,profile),{cwd:ctx.home,env:{...ctx.env,...env},
    timeout:80000,killSignal:'SIGKILL',encoding:'utf8',maxBuffer:16384,stdio:['ignore','pipe','pipe']});
  const states=(child.stdout||'').split('\n').filter(x=>/^trial (written|matched|aborted|changed|unsupported|mismatch|cancelled|unavailable|invalid|denied|bad-guard|timeout|failed|interrupted)$/.test(x));
  console.log('固定状态',states.join(' → ')||'未取得回执');
  if (!real && child.status!==0) console.error((child.stderr||'').slice(0,850));
  required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'残留锁或管道');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发资源发生变化');
  required(!child.error && !child.signal && child.status===0 && states.join('/')==='trial written/trial matched',
    real?'未确认文本匹配。可能已覆盖系统剪贴板，绝不补写或重试。':'独立演练未通过');
  console.log(real?'PASS 系统写入一次，用户触发的独立 AppKit 纯文本粘贴匹配':
    'PASS 具名板演练，独立 AppKit 纯文本导入匹配，未装入通用板模块');
}
if(require.main===module) {
  try {run(process.argv.slice(2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
module.exports={mode};
