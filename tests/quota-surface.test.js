'use strict';

const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {bundleInputs,stagingUsage,portable}=require('../scripts/mac-preview');
const {localTools,demoTools,SCENARIOS}=require('../renderer/model.mjs');
const source=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

test('额度页和预加载不再提供旧卡片、向导、状态栏或恢复入口',()=>{
  for (const file of ['main.js','preload-island.js','renderer/island.html','renderer/island.js',
    'renderer/preview.css','renderer/adapter-views.mjs','renderer/model.mjs','renderer/agent-usage.mjs']) {
    assert.doesNotMatch(source(file),/claude|恢复接收|statusLine|todo-now:cancel-link|todo-now:link-result/i,file);
  }
  const markup=source('renderer/island.html');
  assert.deepEqual(Array.from(markup.matchAll(/data-feed="([^"]+)"/g),row=>row[1]),['codex']);
  assert.match(markup,/<button id="ear-balance"[^>]* hidden>/);
  const ear=markup.match(/<button id="ear-codex"[\s\S]*?<\/button>/)[0];
  assert.match(ear,/#glyph-codex/);
  assert.match(ear,/class="ear-value"/);
  assert.doesNotMatch(ear,/<time\b/);
});

test('所有固定页面选择器都对应有效元素，余额返回按钮保留',()=>{
  const markup=source('renderer/island.html');
  const ids=Array.from(markup.matchAll(/\bid="([^"]+)"/g),row=>row[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const [,id] of source('renderer/island.js').matchAll(/\$\('#([\w-]+)'\)/g))
    assert.ok(ids.includes(id),id+' 没有对应元素');
  assert.ok(ids.includes('balance-back'));
});

test('本地与全部模拟场景只返回 Codex，新包不携带旧状态栏模块',()=>{
  const now=Date.now();
  const inputs=[localTools(null,now), ...SCENARIOS.map((_,i)=>demoTools(i,now))];
  for(const tools of inputs) assert.deepEqual(tools.map(x=>x.id),['codex']);
  for (const plan of [portable,stagingUsage]) {
    const entries=bundleInputs(plan);
    assert.ok(entries.some(([file])=>file==='main/codex-account.js'));
    assert.ok(entries.some(([file])=>file==='main/account-query.js'));
    assert.ok(entries.every(([file,target])=>!/claude/i.test(file+target)));
  }
});
