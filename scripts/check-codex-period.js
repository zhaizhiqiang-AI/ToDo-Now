'use strict';

// 只装配项目内已核对的预发资源。延长临时自检上限，保留生产查询计时器和页面时钟。
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {assemble,checkedRuntime,hiddenArgs} = require('./check-staging-ui');
const {makeStage,stagingUsage,stagingDir,verifyBundle} = require('./mac-preview');
const {verify} = require('./check-preview');
const {isolate} = require('./check-usage');
const {required,regular} = require('./preview-files');

function main(args) {
  const extended=args.length===1 && args[0]==='--cross-reset';
  required(!args.length || extended,'仅支持无参数或 --cross-reset');
  const minutes=extended ? 21 : 5;
  required(process.platform==='darwin' && process.arch==='arm64','仅支持 macOS arm64');
  const runtime=checkedRuntime(), stage=makeStage();
  console.log('Codex 周期隔离检查目录',stage);
  const {bundle,meta}=verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app=assemble(stage,bundle,{minutes});
  const source=path.resolve(__dirname,'../tests/codex-period-ui.js');
  const target=path.join(app,'tests/adapters-check.js');
  regular(source);
  regular(target);
  fs.copyFileSync(source,target);
  required(fs.readFileSync(source).equals(fs.readFileSync(target)),'临时检查入口不一致');
  for(const file of ['codex-transport','system-actions','music-native','music-helper']) {
    required(!fs.existsSync(path.join(app,'main',file+'.js')),'隔离检查不得包含系统适配器');
  }
  const ctx=isolate(stage), profile=ctx.startProfile({isPackaged:true});
  console.log(extended?'合成额度跨重置、自动恢复及停用后跨过下一次计划，约需二十分钟':
    '仅使用合成额度，等待一次自然刷新，约需五分钟');
  const run=spawnSync(runtime,hiddenArgs(app,profile),{
    cwd:ctx.home,env:ctx.env,timeout:minutes*60000+75000,encoding:'utf8',stdio:['ignore','pipe','pipe']
  });
  const log=run.stdout || '';
  fs.writeFileSync(path.join(stage,'codex-period.log'),log+(run.stderr || ''),{flag:'wx',mode:0o600});
  const lines=log.split('\n').filter(line=>line.startsWith('PASS '));
  for (const line of lines) console.log(line);
  if (run.status!==0) console.error((run.stderr || '').slice(0,1200));
  required(!fs.readdirSync(profile).some(name=>/^Singleton|\.fifo$/.test(name)),'遗留实例锁或管道');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发资源或签名发生变化');
  required(!run.error && !run.signal && run.status===0 &&
    (!extended || lines.includes('PASS 收起状态跨重置恢复，锁屏后跨过下一次刷新未发出请求')) &&
    lines.includes('PASS Codex 双周期到期、自然刷新与锁屏停用'),'Codex 周期检查失败');
  console.log('PASS 预发资源与签名未变，无残留实例锁或管道');
}

if (require.main===module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
