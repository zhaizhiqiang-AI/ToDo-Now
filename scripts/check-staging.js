'use strict';

// 对全新 HOME 执行普通零参数启动。只观察进程就绪、锁和退出，不自动点击或发送任何业务指令。
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { makeStage, name, staging, stagingUsage, stagingDir, verifyBundle } = require('./mac-preview');
const { required, hash } = require('./preview-files');
const { verify } = require('./check-preview');
const { isolate, probe } = require('./check-usage');
const { helperDiagnostics } = require('./helper-diagnostics');

function boot(exe, context, version, onReady = stop => stop(), accountWindow = false) {
  const {home,env} = context;
  return new Promise((resolve,reject) => {
    const proc = spawn(exe,accountWindow ? ['--aihubmix'] : [],{cwd:home,env,stdio:['ignore','pipe','pipe']});
    let output = '',diagnostics = '',ready = false,timedOut = false;
    let force;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGTERM');
      force = setTimeout(() => proc.kill('SIGKILL'),3000);
      force.unref();
    },18000);
    proc.stdout.on('data',buf => {
      output += buf;
      if (!ready && output.includes('ToDo Now staging ready ' + version + ' arm64') &&
          (!accountWindow || output.includes('ToDo Now account window ready'))) {
        ready = true;
        onReady(() => proc.kill('SIGTERM'));
      }
    });
    proc.stderr.on('data',buf => {diagnostics+=buf;});
    proc.on('error',error => { clearTimeout(timer); reject(error); });
    proc.on('close',(status,signal) => {
      clearTimeout(timer);
      clearTimeout(force);
      if (timedOut || !ready || status !== 0 || signal || /渲染进程异常退出|uncaught exception/i.test(diagnostics)) {
        reject(Error('启动或退出失败 '+JSON.stringify({timedOut,ready,status,signal})+' '+diagnostics.slice(0,1200)));
      } else resolve({ready,status,signal,warnings:(diagnostics.match(/sandbox_extension_issue_file/g)||[]).length,
        helperDiagnostics:helperDiagnostics(diagnostics,exe)});
    });
  });
}

function cleared(ctx) {
  ctx.privateProfile(ctx.preview);
  const contents = fs.readdirSync(ctx.preview);
  required(!contents.some(f => /^Singleton|\.fifo$|^usage.*\.json$|^transport-/.test(f)), '残留锁、管道、快照或编译目录');
  required(fs.readdirSync(ctx.support).join() === staging.id,'额外的应用数据根目录');
}

async function concurrentBoot(exe,stage,version) {
  const contexts = [isolate(stage),isolate(stage)];
  const stops = [];
  const ready = stop => {
    stops.push(stop);
    if (stops.length === 2) for (const finish of stops) finish();
  };
  const runs = await Promise.allSettled(contexts.map(ctx => boot(exe,ctx,version,ready)));
  for (const run of runs) if (run.status === 'rejected') throw run.reason;
  for (const ctx of contexts) cleared(ctx);
  const dirs = contexts.map(ctx => fs.lstatSync(ctx.preview).ino);
  required(stops.length === 2 && dirs[0] !== dirs[1], '隔离用户目录或实例发生冲突');
  console.log('PASS 两个隔离主目录下并发启动，两个窗口均就绪，各自退出并释放实例锁，Helper 警告',
    runs.map(run => run.value.warnings).join('/'));
  return runs.map(run => run.value);
}

function refused(exe,ctx,args) {
  const result = spawnSync(exe,args,{ cwd:ctx.home,env:ctx.env,encoding:'utf8',timeout:12000,stdio:['ignore','pipe','pipe'] });
  required(result.status === 2 && !result.signal && result.stderr.includes('预发包') &&
    !result.stdout.includes('staging ready'),'应在启动前拒绝 '+args[0]);
}

async function verifyUsage(stage,bundle,meta,ctx,exe) {
  probe(stage,bundle,meta.usageCLI);
  // 验收进程需要 Node 来驱动断言。被测命令单独执行，PATH 始终为空。
  const run = spawnSync(process.execPath,[path.join(__dirname,'../tests/packaged-usage.js'),bundle],
    {env:ctx.env,cwd:ctx.home,encoding:'utf8',timeout:60000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});
  required(!run.error && run.status === 0 && !run.signal && !run.stderr,
    '用量命令专项未通过 '+(run.error?.code || run.stderr || run.status));
  const counters = JSON.parse(run.stdout);
  required(counters.frames===31 && counters.snapshots===3 && counters.rejected===23 &&
    counters.unread===8 && counters.timeout===true,'用量验证计数不一致');
  console.log('PASS Codex 单管道合成样本',counters.frames,'条，Codex 和两种余额快照',counters.snapshots,'份');
  const samples = () => ['codex','aihubmix','provider'].map(id =>
    hash(fs.readFileSync(path.join(ctx.preview,'usage-'+id+'.json')))).join('/');
  const before = samples();
  const restart = await boot(exe,ctx,meta.version);
  ctx.privateProfile(ctx.preview);
  required(before === samples() && !fs.readdirSync(ctx.preview).some(f=>/^Singleton|\.fifo$|^\.usage-|^transport-/.test(f)),
    '带样本重启后文件变化或有残留');
  console.log('PASS 预发窗口带',counters.snapshots,'份合成快照重启，文件不变、无残留管道或锁，Helper 警告',restart.warnings);
  return {counters,restart};
}

async function verifyLaunch(stage,bundle,meta,plan=staging) {
  const exe = path.join(bundle,'Contents/MacOS',name);
  const invalid = isolate(stage);
  for (const arg of ['--smoke','--window-check','--adapters-check','--capture-check','--check-handoff',
    '--aihubmix=synthetic','--codex-once=synthetic','--codex-live=synthetic',
    '--user-data-dir='+path.join(invalid.home,'forbidden')]) {
    refused(exe,invalid,[arg]);
    required(!fs.existsSync(invalid.root) && !fs.existsSync(path.join(invalid.home,'forbidden')),
      '拒绝启动时仍创建了数据目录');
  }
  console.log('PASS 自检、转交和外部目录参数在建立数据目录前被拒绝');
  fs.mkdirSync(invalid.root,{mode:0o700});
  const marker = path.join(invalid.root,'layout.json');
  const future = '{"id":"local.todonow.staging","format":9}\n';
  fs.writeFileSync(marker,future,{flag:'wx',mode:0o600});
  refused(exe,invalid,[]);
  required(!fs.existsSync(invalid.preview) && fs.readFileSync(marker,'utf8') === future,'不兼容版本被改写');
  console.log('PASS 高版本数据原样保留，未初始化或降级');

  const ctx = isolate(stage);
  const results = [];
  let ino;
  for (const pass of ['首次','再次']) {
    const status = await boot(exe,ctx,meta.version);
    ctx.privateProfile(ctx.preview);
    const current = fs.lstatSync(ctx.preview).ino;
    if (ino !== undefined) required(current === ino,'第二次启动没有复用目录');
    ino = current;
    cleared(ctx);
    required(!fs.existsSync(path.join(path.dirname(bundle),'.todo-now')), '预发包使用了便携目录');
    results.push(status);
    console.log('PASS',pass,'无参数启动和正常退出，独立私有目录，无残留锁和管道，Helper 警告',status.warnings);
  }
  const concurrent = await concurrentBoot(exe,stage,meta.version);
  if (plan.cli) {
    const blank = isolate(stage);
    await boot(exe,blank,meta.version,undefined,true);
    cleared(blank);
    console.log('PASS 独立启动只显示空白账户窗口，未输入或提交凭据，退出无残留管道与快照');
  }
  const usage = plan.cli ? await verifyUsage(stage,bundle,meta,ctx,exe) : undefined;
  required(verifyBundle(stage,bundle,plan) === meta.appTree,'运行改写了程序或签名');
  fs.writeFileSync(path.join(stage,'staging-check.json'),JSON.stringify({
    appTree:meta.appTree, home:path.basename(ctx.home), results, concurrent, usage
  },null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('PASS 重新启动后签名和资源完整，程序目录无需写入');
}

async function main(args) {
  const mode = args.shift();
  const plan = args[0] === '--usage' ? stagingUsage : staging;
  if (plan.cli) args.shift();
  required(process.platform === 'darwin' && process.arch === 'arm64' &&
    ['--verify','--run'].includes(mode) && args.length <= 1,'用法 node scripts/check-staging.js --verify 或 --run [--usage] [staging-arm64-短标签]');
  required(mode === '--verify' || process.env.CODEX_SANDBOX !== 'seatbelt','受限环境只允许静态验证，未启动 GUI。');
  const dir = stagingDir(args[0] ?? plan.label);
  const stage = makeStage();
  console.log('预发核查目录',stage);
  const {bundle,meta} = verify(stage,dir,plan,{run:mode==='--run'});
  if (mode === '--run') await verifyLaunch(stage,bundle,meta,plan);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error('预发检查停止',error.message);
    process.exitCode=1;
  });
}
module.exports={isolate,verifyLaunch,boot};
