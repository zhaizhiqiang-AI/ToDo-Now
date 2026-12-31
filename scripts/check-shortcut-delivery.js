'use strict';
// 单独的、有时间限制的快捷键送达检查。只有显式实测模式才装配一个真实组合。
const path=require('node:path');
const fs=require('node:fs');
const {execFileSync,spawnSync}=require('node:child_process');
const {assemble,checkedRuntime,hiddenArgs}=require('./check-staging-ui');
const {makeStage,stagingUsage,stagingDir,verifyBundle}=require('./mac-preview');
const {verify}=require('./check-preview');
const {isolate}=require('./check-usage');
const {required,regular}=require('./preview-files');

function mode(args) {
  required(args.length===1 && ['--rehearse','--press-option-once'].includes(args[0]),
    '未执行。请指定 --rehearse 演练。真实短时注册须经本人同意。');
  return args[0]==='--press-option-once'?'physical':'rehearse';
}

function main(args) {
  const trial=mode(args);
  required(process.platform==='darwin' && process.arch==='arm64','仅支持 macOS arm64');
  const runtime=checkedRuntime(),stage=makeStage();
  const {bundle,meta}=verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app=assemble(stage,bundle), dir=path.join(app,'tests');
  const ctx=isolate(stage),profile=ctx.startProfile({isPackaged:true});
  for(const name of ['system-actions','codex-transport','music-native']) {
    required(!fs.existsSync(path.join(app,'main',name+'.js')),'不允许加载系统适配器');
  }
  const source=path.resolve(__dirname,'../tests/shortcut-peer.m');
  const script=path.resolve(__dirname,'../tests/shortcut-delivery.js');
  regular(source);
  regular(script);
  execFileSync('/usr/bin/clang',['-arch','arm64','-fobjc-arc','-fno-modules','-Wall','-Wextra','-Werror',
    '-framework','AppKit',source,'-o',path.join(dir,'shortcut-peer')],{
    cwd:stage,env:{...ctx.env,PATH:'/usr/bin:/bin'},timeout:25000});
  fs.copyFileSync(script,path.join(dir,'adapters-check.js'));
  console.log('独立试按目录',stage);
  const run=spawnSync(runtime,hiddenArgs(app,profile),{
    cwd:ctx.home,env:{...ctx.env,TODO_NOW_DELIVERY:trial},timeout:86000,killSignal:'SIGKILL',
    stdio:['ignore','pipe','pipe'],encoding:'utf8',maxBuffer:32000});
  const expected=trial==='physical'?'PASS physical':'PASS rehearse';
  const output=(run.stdout||'').split('\n');
  const phases=output.filter(line=>/^step (focus|confirmed|register|armed|delivered|focused|search|return|released|release-failed|callback|early|focus-lost|late|timeout|interrupted)$/.test(line));
  console.log('检查阶段',phases.map(item=>item.slice(5)).join(' → '));
  if (run.status!==0) console.log('结束原因',run.error?.code==='ETIMEDOUT'?'外层超时':
    run.signal?'信号退出':run.error?'启动失败':'检查未通过');
  required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'残留锁或管道');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发包有变化');
  if (run.status!==0 && trial==='rehearse') console.error((run.stderr||'').slice(0,950));
  required(!run.error && !run.signal && run.status===0 && output.includes(expected),
    '未完整通过，未重试。最后阶段 '+(phases.at(-1)||'启动'));
  console.log(trial==='physical'?'PASS 系统送达 ⌘⌥⇧V，已释放，测试刘海展开后 Esc 交还焦点':
    'PASS 仅快捷键替身，测试刘海展开后 Esc 交还焦点');
  console.log('PASS 两个隔离进程已退出，资源与签名未变，无遗留锁或管道');
}
if(require.main===module) {
  try { main(process.argv.slice(2)); }
  catch(error) { console.error(error.message);process.exitCode=1; }
}
module.exports={mode};
