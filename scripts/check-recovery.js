'use strict';

// 只中断由本脚本刚刚派生、已核对就绪状态的隔离窗口，不按名称查找或操作进程。
const fs = require('node:fs');
const path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {setTimeout:sleep} = require('node:timers/promises');
const {makeStage,stagingUsage,stagingDir,name,verifyBundle} = require('./mac-preview');
const {required,hash,regular} = require('./preview-files');
const {verify} = require('./check-preview');
const {assemble,checkedRuntime,hiddenArgs} = require('./check-staging-ui');
const {isolate,invoke} = require('./check-usage');
const {boot} = require('./check-staging');
const {helperDiagnostics} = require('./helper-diagnostics');

function evidence(ctx) {
  ctx.privateProfile(ctx.preview);
  const files=fs.readdirSync(ctx.preview);
  const locks=files.filter(f=>f.startsWith('Singleton')).length;
  const endpoints=files.filter(f=>f.endsWith('.fifo')).sort();
  for(const file of endpoints) {
    const stat=fs.lstatSync(path.join(ctx.preview,file));
    required(file==='todo-now-codex.fifo' && stat.isFIFO() && stat.nlink===1 &&
      stat.uid===process.getuid() && (stat.mode&0o777)===0o600,'端点类型或权限不符');
  }
  const snapshot=path.join(ctx.preview,'usage-codex.json');
  required(regular(snapshot).size<=4096,'合成快照异常');
  return {locks,pipes:endpoints.length,snapshot:hash(fs.readFileSync(snapshot))};
}

async function main(args) {
  required(args.length<=1 && process.platform==='darwin' && process.arch==='arm64','仅支持 macOS arm64 和可选的预发包标签');
  const runtime=checkedRuntime();
  const dir=stagingDir(args[0] ?? stagingUsage.label);
  const stage=makeStage();
  console.log('异常恢复检查目录',stage);
  const {bundle,meta}=verify(stage,dir,stagingUsage,{run:true});
  const app=assemble(stage,bundle,{recovery:true});
  const ctx=isolate(stage);
  const profile=ctx.startProfile({isPackaged:true});
  const cli=path.join(bundle,'Contents/MacOS',stagingUsage.cli);
  const input=invoke(cli,ctx,['snapshot','codex'],{updatedAt:Date.now(),context:11});
  required(input.status===0 && !input.stderr,'合成快照准备失败');
  const initial=evidence(ctx);
  required(!initial.locks && !initial.pipes,'检查目录未隔离');
  const argumentsList=hiddenArgs(app,profile);
  const launch=phase=>({env:{...ctx.env,TODO_NOW_RECOVERY_TEST:phase},cwd:ctx.home,stdio:['ignore','pipe','pipe']});
  const result={appTree:meta.appTree};
  const secondary=phase=>{
    const p=spawnSync(runtime,argumentsList,{...launch(phase),encoding:'utf8',timeout:18000});
    required(!p.error && !p.signal && p.status===0 && !/渲染进程异常退出|uncaught exception/i.test(p.stderr) &&
      (phase==='restart'?p.stdout.includes('RECOVERY_RESTARTED'):!p.stdout.includes('RECOVERY_')),
      phase+' 未通过 '+String(p.stderr||p.error||p.signal||p.status).slice(0,800));
    return {status:p.status,warnings:(p.stderr.match(/sandbox_extension_issue_file/g)||[]).length,
      helperDiagnostics:helperDiagnostics(p.stderr,runtime)};
  };
  const child=spawn(runtime,argumentsList,launch('prepare'));
  let stdout='',stderr='',ended=false;
  child.stdout.on('data',buf=>{stdout+=buf;});
  child.stderr.on('data',buf=>{stderr+=buf;});
  const close=new Promise(resolve=>{
    child.once('error',err=>{stderr+=err.message;ended=true;});
    child.once('close',(status,signal)=>{ended=true;resolve({status,signal});});
  });
  async function waitFor(marker) {
    const until=Date.now()+18000;
    while(!ended && !stdout.includes(marker) && Date.now()<until) await sleep(30);
    required(!ended && stdout.includes(marker),'未收到 '+marker+' '+stderr.slice(0,900));
  }
  try {
    await waitFor('RECOVERY_READY');
    result.contender=secondary('contender');
    await waitFor('RECOVERY_HANDOFF');
    result.live=evidence(ctx);
    required(result.live.pipes===1 && result.live.snapshot===initial.snapshot,'中断前状态不符');
    required(child.kill('SIGKILL'),'无法中断本次隐藏测试进程');
    result.interruption=await close;
    required(result.interruption.signal==='SIGKILL' && result.interruption.status===null,'未发生预期中断');
  } finally {
    if(!ended) child.kill('SIGTERM');
  }
  result.hiddenWarnings=(stderr.match(/sandbox_extension_issue_file/g)||[]).length;
  result.hiddenDiagnostics=helperDiagnostics(stderr,runtime);
  result.abandoned=evidence(ctx);
  required(result.abandoned.pipes===1,'缺少无读端 FIFO');
  const inactive=invoke(cli,ctx,['hook','codex'],{type:'event_msg',timestamp:Date.now(),payload:{type:'token_count',
    info:{last_token_usage:{total_tokens:15},model_context_window:100}}});
  required(inactive.status===0 && !inactive.stderr && !inactive.stdout,'无读端时命令未静默退出');
  console.log('PASS 同一目录只允许一个主窗口，转交后中断隐藏替身进程，遗留锁和管道数量',
    result.abandoned.locks,result.abandoned.pipes);
  // 交付包正常启动，不点击或激活外部功能。只读取本次自己写入的合成快照。
  result.packaged=await boot(path.join(bundle,'Contents/MacOS',name),ctx,meta.version);
  result.afterBoot=evidence(ctx);
  required(result.afterBoot.locks===0 && result.afterBoot.pipes===1,'交付包未释放锁或擅自处理了停用端点');
  result.restarted=secondary('restart');
  result.final=evidence(ctx);
  required(!result.final.pipes && !result.final.locks && [result.abandoned,result.afterBoot,result.final]
    .every(x=>x.snapshot===initial.snapshot),'快照改写或残留锁及端点');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'程序或签名有变动');
  fs.writeFileSync(path.join(stage,'recovery.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('PASS 成品恢复启动，隐藏窗口确认会话状态清空、Codex 端点手动重开、快照未变、无残留');
  console.log('Helper 警告',result.hiddenWarnings,result.contender.warnings,result.packaged.warnings,result.restarted.warnings);
}
if(require.main===module) main(process.argv.slice(2)).catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={evidence};
