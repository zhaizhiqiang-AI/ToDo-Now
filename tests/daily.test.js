'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {localUsageCommands} = require('../main/usage');
const {liveSample, tightest, quotaAlerts} = require('../renderer/model.mjs');

function fixture() {
  const parent=path.resolve(__dirname,'../.runtime');
  if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700});
  assert.equal(fs.realpathSync(parent),parent);
  const base=fs.mkdtempSync(path.join(parent,'daily-'));
  const contents=path.join(base,"合成 '引号' $变量 (空格).app/Contents");
  const root=path.join(contents,'Resources/app');
  const script=path.join(root,'main/usage-hook.js');
  const binary=path.join(contents,'MacOS/todo-now-usage');
  for(const file of [script,binary]) fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(script,'synthetic',{flag:'wx',mode:0o600});
  return {root,script,binary};
}
test('接入说明只给出本机固定命令，安全引用空格及单引号，不读取或执行命令内容',()=>{
  const {root,script,binary}=fixture();
  const expected=file=>"'"+file.split("'").join("'\\''")+"'";
  const node=localUsageCommands(root,{});
  assert.deepEqual(node,{codex:'node '+expected(script)+' codex'});
  fs.writeFileSync(binary,'synthetic',{flag:'wx',mode:0o700});
  const cli=localUsageCommands(root,{usageCLI:'todo-now-usage'});
  assert.deepEqual(cli,{codex:expected(binary)+' hook codex'});
  assert.deepEqual(fs.readdirSync(path.dirname(binary)),['todo-now-usage']);
});

test('缺少独立命令、非可执行、链接和非法清单均不降级展示另一个入口',()=>{
  const {root,binary,script}=fixture(),meta={usageCLI:'todo-now-usage'};
  assert.equal(localUsageCommands(root,meta),null);
  assert.equal(localUsageCommands(root,{usageCLI:'other'}),null);
  fs.writeFileSync(binary,'synthetic',{flag:'wx',mode:0o600});
  assert.equal(localUsageCommands(root,meta),null);
  fs.renameSync(binary,binary+'.test');
  fs.symlinkSync(script,binary);
  assert.equal(localUsageCommands(root,meta),null);
  for(const alias of ['相对路径',root+'/..',root+'\n',root+'\u202e']) assert.equal(localUsageCommands(alias,{}),null);
});

const now=1800000000000;
function sample(tool,kind='feed') {
  return {state:'ready',data:{codex:tool},sources:{codex:{kind,state:'ready',updatedAt:now-10,expiresAt:now+15000}},
    feeds:{codex:{enabled:true,state:'ready',expiresAt:now+15000}}};
}
test('上报状态区分等待、仅上下文、周期重置和额度耗尽',()=>{
  const data=sample({context:100});
  const context=liveSample(data,now);
  assert.equal(context.feedStates.codex,'context');
  assert.equal(context.withQuota,0);
  assert.equal(tightest(context.tools[0],now),null);
  assert.deepEqual(quotaAlerts()(context.tools,now),[]);
  const usage=sample({primary:{used_percent:100,resets_at:now+500}});
  const current=liveSample(usage,now);
  assert.equal(current.feedStates.codex,'ready');
  assert.equal(tightest(current.tools[0],now),0);
  assert.equal(liveSample(usage,now+500).feedStates.codex,'reset');
  assert.equal(liveSample(usage,now+15000).feedStates.codex,'expired');
  for(const state of ['waiting','off','failed','interrupted','expired','invalid']) {
    const enabled=['waiting','expired','invalid'].includes(state);
    const model=liveSample({state:'missing',feeds:{codex:{enabled,state}}},now);
    assert.equal(model.feedStates.codex,state);
    assert.deepEqual(Object.keys(model.feedStates),['codex']);
  }
});

test('使用较新文件时仍会准时撤下旧上报状态，保留文件数据及其有效期',()=>{
  const input=sample({context:24},'single');
  input.feeds.codex.expiresAt=now+100;
  const first=liveSample(input,now);
  assert.equal(first.feedStates.codex,'file');
  assert.equal(first.nextChange,now+100);
  const next=liveSample(input,now+100);
  assert.equal(next.feedStates.codex,'expired');
  assert.equal(next.state,'ready');
  assert.equal(next.tools[0].context,24);
  assert.equal(next.nextChange,now+15000);
  assert.equal(next.sources.codex.kind,'single');
});
