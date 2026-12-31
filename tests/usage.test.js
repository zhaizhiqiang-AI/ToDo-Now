'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readUsage, snapshot } = require('../main/usage');
const { localTools, tightest, createHistory } = require('../renderer/model.mjs');
const now = 1880000000000;
const period = { used_percent: 83.5, resets_at: now + 60000, window_minutes: 300 };
const data = { updatedAt: now, codex: { context: 0, primary: period, secondary: period } };
test('Codex 查询独占本次额度，错误和超时不取旧快照，关闭后可再使用快照',()=>{
  fs.mkdirSync(path.resolve('.runtime'),{recursive:true,mode:0o700});
  const dir=fs.mkdtempSync(path.resolve('.runtime/check-'));
  fs.writeFileSync(path.join(dir,'usage.json'),JSON.stringify(data));
  const account={state:'ready',updatedAt:now,expiresAt:now+30,data:{updatedAt:now,codex:{secondary:period}}};
  const check=(status,time=now)=>readUsage(dir,time,{}, {codex:true},status);
  assert.deepEqual(check(account).data.codex,{secondary:period});
  assert.equal(check(account).sources.codex.kind,'account');
  for(const state of ['pending','failed','expired']){
    const view=check({state});
    assert.equal(view.data,undefined);
  }
  assert.equal(check(account,now+30).data,undefined);
  assert.equal(check({state:'off'}).sources.codex.kind,'combined');
});
test('隐藏 Codex 后不向界面提供其文件或上报值，不参与有效期和提醒', () => {
  const {liveSample,quotaAlerts}=require('../renderer/model.mjs');
  fs.mkdirSync(path.resolve('.runtime'),{recursive:true,mode:0o700});
  const dir=fs.mkdtempSync(path.resolve('.runtime/check-'));
  const prefs={codex:false,balance:'island'};
  fs.writeFileSync(path.join(dir,'usage.json'),JSON.stringify(data));
  fs.writeFileSync(path.join(dir,'usage-codex.json'),JSON.stringify(data));
  const feeds={codex:{enabled:true,state:'ready',data}};
  const hidden=readUsage(dir,now,feeds,prefs);
  assert.deepEqual(hidden,{state:'missing',sources:{},feeds:{}});
  const sample=liveSample({...readUsage(dir,now,feeds),display:prefs},now);
  assert.deepEqual(sample.tools,[]);
  assert.deepEqual(sample.sources,{});
  assert.deepEqual(sample.feedStates,{});
  assert.equal(sample.withQuota,0);
  assert.equal(sample.nextChange,Infinity);
  assert.deepEqual(quotaAlerts()(sample.tools,now),[]);
});
test('刘海美元向下截取，区分欠一美分、零值、超大余额、过期和无效数据', () => {
  const {compactBalance,accountText}=require('../renderer/model.mjs');
  const ear=quota=>compactBalance({state:'ready',quota});
  for(const [amount,label] of [[0,'$0.00'],[1,'<$0.01'],[4999,'<$0.01'],[5000,'$0.01'],
      [499999,'$0.99'],[6250000,'$12.50'],[499999999,'$999.99'],[500000000,'$1K'],
      [1234000000000,'$2.4M'],[Number.MAX_SAFE_INTEGER,'$18B'],[-1,'—'],[null,'—']])
    assert.equal(ear(amount),label);
  const generic={state:'ready',provider:'provider',usdMicros:12499999};
  assert.equal(compactBalance(generic),'$12.49');
  assert.equal(accountText(generic),'$12.499999');
  assert.equal(compactBalance({state:'expired',quota:10}),'—');
});

test('数值快照区分零值、缺失和周期到期', () => {
  const tools = localTools(snapshot(data, now).data, now);
  assert.equal(tools[0].context, 0);
  const [missing] = localTools(null, now);
  assert.equal(missing.context, null);
  assert.equal(tightest(tools[0], now), 16.5);
  assert.equal(tightest(missing, now), null);
  assert.equal(tightest(tools[0], now + 60000), null);
  assert.equal(snapshot(data, now + 900000).state, 'expired');
});
test('拒绝额外字段、字符串、越界值、未来时间和空提供方', () => {
  for (const input of [{ ...data, other: 1 }, { ...data, updatedAt: now + 1 },
    { ...data, codex: {} }, { ...data, codex: { primary: period, context: 101 } },
    ...[{ used_percent: '32' }, { used_percent: -1 }, { resets_at: 0 }, { window_minutes: 2.2 },
      { extra: 'fixture' }].map(change => ({ ...data, codex: { primary: { ...period, ...change } } }))])
    assert.throws(() => snapshot(input, now));
});
test('隔离读取拒绝链接、截断和超长快照', () => {
  const root = path.resolve('.runtime');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  assert.ok(fs.lstatSync(root).isDirectory());
  function profile() { return fs.mkdtempSync(path.join(root, 'check-')); }
  const dir = profile();
  const file = path.join(dir, 'usage.json');
  assert.equal(readUsage(dir).state, 'missing');
  fs.writeFileSync(file, '{');
  assert.equal(readUsage(dir).state, 'invalid');
  fs.writeFileSync(file, JSON.stringify(data) + ' '.repeat(4096));
  assert.equal(readUsage(dir, now).state, 'invalid');
  fs.writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(readUsage(dir, now).data, data);
  const other = profile();
  fs.symlinkSync(file, path.join(other, 'usage.json'));
  assert.equal(readUsage(other, now).state, 'invalid');
  fs.linkSync(file, path.join(dir, 'alias'));
  assert.equal(readUsage(dir, now).state, 'invalid');
});
test('手动文本搜索、收藏继承、拒绝空白和超长输入', () => {
  const h = createHistory();
  for (const value of [' ', 'x'.repeat(4097), null]) assert.equal(h.add(value), null);
  h.star(h.add('Example 文本'));
  h.add('Example 文本');
  h.add('Other');
  assert.equal(h.list(true, 'example').length, 1);
  assert.equal(h.list(false, '文本')[0].starred, true);
  assert.equal(h.list().length, 2);
});
