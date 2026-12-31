'use strict';

// 运行已签名的包内入口。只创建临时 HOME，不使用上游配置或宿主的搜索路径。
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { realDirectory, required } = require('./preview-files');
const { stagingLayout } = require('../main/staging-profile');

function isolate(stage) {
  realDirectory(stage);
  const home = fs.mkdtempSync(path.join(stage,'home-'));
  const support = path.join(home,'Library/Application Support');
  fs.mkdirSync(support,{recursive:true,mode:0o700});
  const env = {HOME:home, PATH:'', TMPDIR:path.join(stage,'tmp')+'/'};
  return {home,support,env,...stagingLayout(home)};
}

function invoke(file,ctx,args,input,env={}) {
  const r = spawnSync(file,args,{env:{...ctx.env,...env},cwd:ctx.home,encoding:'utf8',
    input:typeof input === 'string' ? input : JSON.stringify(input),timeout:5000,maxBuffer:8192});
  required(!r.error && !r.signal && r.status !== null,'用量入口运行超时或异常退出');
  return r;
}

function probe(stage,bundle,cli) {
  const file = path.join(bundle,'Contents/MacOS',cli);
  const ctx = isolate(stage);
  const disabled = invoke(file,ctx,['hook','codex'],'{}');
  required(disabled.status === 0 && !disabled.stderr && !disabled.stdout &&
    !fs.existsSync(ctx.root),'命令模式不可用或在未启用时创建了数据目录');
  for (const mode of ['snapshot','hook']) for (const retired of ['claude','claude-auto','claude-api']) {
    const rejected=invoke(file,ctx,[mode,retired],'{}');
    required(rejected.status===2 && !rejected.stdout && !fs.existsSync(ctx.root),'未拒绝弃用的用量命令');
  }
  ctx.startProfile({isPackaged:true});
  const updatedAt = Date.now();
  const result = invoke(file,ctx,['snapshot','codex'],{updatedAt,context_tokens:2,context_window:8},
    {NODE_OPTIONS:'--unsupported-synthetic-option', ELECTRON_RUN_AS_NODE:'0'});
  required(result.status === 0 && !result.stdout && !result.stderr,'独立快照命令返回异常');
  const sample = require('../main/usage').readUsage(ctx.preview);
  required(sample.data?.codex.context === 25 && sample.data.updatedAt === updatedAt,'独立快照内容不符');
  console.log('PASS 空 PATH 下未启用接收时不建目录，拒绝旧命令，隔离快照写入合成 Codex 计数');
}

module.exports = {isolate,probe,invoke};
