'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { createUsageFeed } = require('../main/usage-feed');
const { mapEvent, deliver } = require('../main/usage-hook');
const { privateProfile } = require('../main/private-profile');
const { openReader, openWriter, MAX_FRAME } = require('../main/usage-pipe');
const { readUsage } = require('../main/usage');
const { publish } = require('../main/usage-input');
const { liveSample, quotaAlerts } = require('../renderer/model.mjs');
const { EventEmitter } = require('node:events');
const { createCodexAccount } = require('../main/codex-account');
const { bindInputLifecycle } = require('../main/clipboard-capture');
const base = 1880000000000;
const darwin = { skip: process.platform !== 'darwin' };
const fakeText = 'SYNTHETIC-DISCARD-ME';
const codex = (at = base) => ({
  timestamp: new Date(at).toISOString(), type: 'event_msg',
  payload: { type: 'token_count',
    info: { last_token_usage: { total_tokens: 320 }, model_context_window: 1000 },
    rate_limits: { primary: { used_percent: 100, resets_at: base + 20000, window_minutes: 10080 } }
  }
});
function dir() {
  const root = path.resolve(__dirname, '../.runtime');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  assert.equal(fs.realpathSync(root), root);
  return fs.mkdtempSync(path.join(root, 'check-'));
}
function rig(t, options = {}) {
  const profile = dir();
  let at = base, changes = 0;
  const polls = new Set();
  const feed = createUsageFeed({ profile, changed: () => changes++, now: () => at,
    schedule: fn => { polls.add(fn); return fn; }, cancel: fn => polls.delete(fn), ...options });
  t.after(() => feed.dispose());
  return { profile, feed, polls, changes: () => changes, time: time => { at = time; },
    poll: () => [...polls].forEach(fn => fn()),
    sample: () => readUsage(profile, at, feed.samples()),
    send: (id, input) => deliver(profile, id, Readable.from([JSON.stringify(input)]), { now: () => at }) };
}

test('Codex 旧计数入口要求带采样时刻的单个 token_count，区分估算上下文、真实额度和完成通知', () => {
  const event = codex();
  const sample = mapEvent('codex', event, base);
  assert.equal(sample.codex.context, 32);
  assert.equal(sample.codex.estimated, 1);
  assert.equal(sample.codex.primary.window_minutes, 10080);
  assert.equal(sample.codex.primary.used_percent, 100);
  const last = event.payload.info.last_token_usage = { input_tokens: 42, output_tokens: 8 };
  delete event.payload.rate_limits;
  assert.deepEqual(mapEvent('codex', event, base).codex, { context: 5, estimated: 1 });
  last.input_tokens = -1;
  assert.throws(() => mapEvent('codex', event, base));
  for (const bad of [codex(base + 1), codex(base - 900000), { ...codex(), timestamp: 'yesterday' },
    { ...codex(), type: 'turn_context' }, { ...codex(), payload: { type: 'task_complete' } },
    { ...codex(), timestamp: undefined }, { ...codex(), payload: { type: 'token_count', info: {} } }]) {
    assert.throws(() => mapEvent('codex', bad, base));
  }
});

const update = () => ({
  method:'account/rateLimits/updated',
  params:{rateLimits:{
    limitId:'codex',limitName:fakeText,planType:fakeText,credits:{balance:fakeText},
    primary:{usedPercent:0,windowDurationMins:300,resetsAt:base/1000+30},
    secondary:{usedPercent:95.5,windowDurationMins:10080,resetsAt:base/1000+90}
  }}
});

test('App Server 更新只投影 Codex 数值，秒转毫秒，保留零、缺项和真实截止时间',()=>{
  const frame=update();
  const projected=mapEvent('codex',frame,base);
  assert.deepEqual(projected,{updatedAt:base,codex:{
    primary:{used_percent:0,window_minutes:300,resets_at:base+30000},
    secondary:{used_percent:95.5,window_minutes:10080,resets_at:base+90000}
  }});
  assert.ok(JSON.stringify(projected).length<MAX_FRAME);
  assert.equal(JSON.stringify(projected).includes(fakeText),false);
  const bucket=frame.params.rateLimits;
  bucket.primary=null;
  bucket.secondary.windowDurationMins=null;
  frame.timestamp=base-200;
  assert.deepEqual(mapEvent('codex',frame,base),{updatedAt:base-200,codex:{
    secondary:{used_percent:95.5,resets_at:base+90000}
  }});
  bucket.primary={usedPercent:100,windowDurationMins:5,resetsAt:base/1000};
  assert.equal(mapEvent('codex',frame,base).codex.primary,undefined);
  bucket.secondary=null;
  assert.throws(()=>mapEvent('codex',frame,base));
});

test('拒绝其他额度桶、原始 RPC 响应、错误单位、未来和过期采样，不能由其他工具冒用',()=>{
  const frame=update();
  for(const edits of [{method:'account/rateLimits/read'},{result:frame.params},{id:4},{error:{}},
    {timestamp:base+1},{timestamp:base-900000},{jsonrpc:'1.0'},{params:{}}]) {
    assert.throws(()=>mapEvent('codex',{...frame,...edits},base));
  }
  assert.throws(()=>mapEvent('claude',frame,base));
  for(const limitId of [null,'codex_other',undefined]) {
    const sample=update();
    sample.params.rateLimits.limitId=limitId;
    assert.throws(()=>mapEvent('codex',sample,base));
  }
  const other=codex();
  other.payload.rate_limits.limit_id='codex_other';
  assert.throws(()=>mapEvent('codex',other,base));
  for(const values of [{usedPercent:101},{usedPercent:'5'},{resetsAt:base},{resetsAt:null},{windowDurationMins:-1}]) {
    const sample=update();
    Object.assign(sample.params.rateLimits.primary,values);
    assert.throws(()=>mapEvent('codex',sample,base));
  }
});

test('命名管道收取 App Server 合成通知，其他额度桶不覆盖，停用撤下且不回填',darwin,async t=>{
  const r=rig(t);
  const event=update();
  assert.equal(await r.send('codex',event),'inactive');
  r.feed.select('codex',true);
  assert.equal(await r.send('codex',event),'delivered');
  r.poll();
  const before=r.sample();
  assert.equal(before.data.codex.primary.used_percent,0);
  assert.equal(before.sources.codex.kind,'feed');
  event.params.rateLimits.limitId='codex_other';
  r.time(base+10);
  assert.equal(await r.send('codex',event),'invalid');
  r.poll();
  assert.deepEqual(r.sample().data,before.data);
  r.feed.stop();
  assert.equal(r.sample().state,'missing');
  r.feed.select('codex',true);
  assert.equal(r.sample().feeds.codex.state,'waiting');
});

test('启动、禁用时及远程会话标记下不消费标准输入，停用后不回填', darwin, async t => {
  const { feed, profile, polls, send, poll, sample } = rig(t);
  let reads = 0;
  const source = { async *[Symbol.asyncIterator]() { reads++; yield JSON.stringify(codex()); } };
  assert.equal(await deliver(profile, 'codex', source), 'inactive');
  assert.equal(polls.size, 0);
  assert.deepEqual(fs.readdirSync(profile), []);
  feed.select('codex', true);
  assert.equal(await deliver(profile, 'codex', source, { remote: true }), 'inactive');
  assert.equal(await deliver(profile, 'other', source), 'inactive');
  assert.equal(reads, 0);
  assert.equal(await send('codex', codex()), 'delivered');
  const stale = [...polls][0];
  feed.select('codex', false);
  assert.deepEqual(fs.readdirSync(profile), []);
  assert.equal(await deliver(profile, 'codex', source), 'inactive');
  feed.select('codex', true);
  stale(); poll();
  assert.equal(reads, 0);
  assert.equal(sample().state, 'missing');
  assert.equal(sample().feeds.codex.state, 'waiting');
  feed.stop('interrupted');
  assert.equal(polls.size, 0);
  assert.equal(sample().feeds.codex.state, 'interrupted');
  feed.dispose();
  feed.select('codex', true);
  assert.deepEqual(fs.readdirSync(profile), []);
});

test('在线 Codex 优先于本地管道，失焦保留、五分钟刷新、失败不回填、隐藏窗口共同中断', darwin, async t => {
  const {feed,profile,send,poll,time,polls} = rig(t);
  const win=new EventEmitter(), app=new EventEmitter();
  const timers=new Set(), requests=[];
  let at=base;
  const account=createCodexAccount({
    read:signal=>new Promise(resolve=>requests.push({signal,resolve})),
    now:()=>at,changed:()=>{},
    later(fn,delay) {
      const timer={fn,delay};
      timers.add(timer);
      return timer;
    },
    clear:timer=>timers.delete(timer)
  });
  bindInputLifecycle([feed,account],{app,win,power:new EventEmitter(),wc:new EventEmitter()});
  t.after(()=>app.emit('before-quit'));
  function sample() {
    return liveSample(readUsage(profile,at,feed.samples(at),{codex:true},account.sample()),at);
  }
  const settle=async reply=>{
    requests.at(-1).resolve(reply);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const week={result:{rateLimits:{limitId:'codex',primary:{
    usedPercent:40,windowDurationMins:10080,resetsAt:base/1000+604800
  }}}};
  function refresh() {
    assert.equal(timers.size,1);
    const [timer]=timers;
    assert.equal(timer.delay,300000);
    at+=timer.delay;
    time(at);
    timer.fn();
  }
  feed.select('codex',true);
  assert.equal(await send('codex',codex()),'delivered');
  poll();
  account.start(true);
  await settle(week);
  win.emit('blur');
  assert.equal(sample().sources.codex.kind,'account');
  assert.deepEqual(Object.keys(sample().sources),['codex']);
  refresh();
  assert.equal(requests.length,2);
  assert.equal(sample().sources.codex.updatedAt,base);
  await settle(week);
  assert.equal(sample().sources.codex.updatedAt,base+300000);
  assert.equal(feed.samples().codex.data.updatedAt,base);
  refresh();
  await settle({error:'network'});
  assert.equal(account.sample().state,'failed');
  assert.equal(timers.size,0);
  assert.equal(sample().tools.find(t=>t.id==='codex').quota,null);
  assert.notEqual(sample().sources.codex?.kind,'feed');
  account.stop();
  assert.equal(sample().sources.codex.kind,'feed');
  account.start(true);
  win.emit('hide');
  assert.equal(requests.at(-1).signal.aborted,true);
  await settle(week);
  win.emit('show');
  assert.equal(account.sample().state,'off');
  assert.equal(feed.samples().codex.state,'interrupted');
  assert.equal(timers.size+polls.size,0);
  assert.deepEqual(fs.readdirSync(profile),[]);
});

test('单一 Codex 隔离管道接收合成输入，跨进程只发送数值，来源与到期准确', darwin, async t => {
  const { feed, profile, polls, send, poll, sample, time } = rig(t);
  feed.select('codex',true);
  feed.select('codex',true);
  assert.equal(polls.size, 1);
  assert.deepEqual(fs.readdirSync(profile),['todo-now-codex.fifo']);
  for (const file of fs.readdirSync(profile)) {
    const stat = fs.lstatSync(path.join(profile, file));
    assert.ok(stat.isFIFO());
    assert.equal(stat.mode & 0o777, 0o600);
  }
  const proc = spawnSync(process.execPath, ['-e',
    "require('./main/usage-hook').deliver(process.argv[1],'codex',process.stdin,{now:()=>1880000000000}).then(console.log)",
    profile], { input: JSON.stringify({...codex(),secret:fakeText}), env: { HOME: profile, TMPDIR: profile }, encoding: 'utf8', timeout: 3000 });
  assert.equal(proc.status, 0);
  assert.equal(proc.stderr, '');
  assert.equal(proc.stdout.trim(), 'delivered');
  poll();
  assert.equal(sample().sources.codex.kind, 'feed');
  assert.equal(JSON.stringify(sample()).includes(fakeText), false);
  const events = quotaAlerts();
  const tools = liveSample(sample(), base).tools;
  const notices = events(tools, base);
  assert.equal(notices.filter(n => n.level === 'empty').length, 1);
  assert.deepEqual(events(tools, base), []);
  time(base + 1000);
  publish(profile, 'codex', { updatedAt: base + 500, context: 17 }, base + 1000);
  assert.equal(sample().sources.codex.kind, 'single');
  assert.equal(sample().data.codex.primary, undefined);
  assert.equal(await send('codex', codex(base + 900)), 'delivered');
  assert.equal(await send('codex', codex(base + 100)), 'delivered');
  poll();
  assert.equal(sample().sources.codex.updatedAt, base + 900);
  time(base + 900000);
  assert.equal(sample().feeds.codex.state, 'ready');
  feed.stop();
  assert.equal(sample().data.codex.context, 17);
  assert.equal(sample().feeds.codex.enabled, false);
  time(base + 900901);
  assert.equal(sample().state, 'expired');
});

test('错误格式、长输入、等待超时、在途关闭或重启均不发布旧值', darwin, async t => {
  const { feed, profile, poll, sample } = rig(t);
  feed.select('codex',true);
  for (const bad of ['{', JSON.stringify(codex()) + '\n{}', 'x'.repeat(65537)]) {
    assert.equal(await deliver(profile,'codex',Readable.from([bad]), { now: () => base }), 'invalid');
  }
  const stuck = new PassThrough();
  assert.equal(await deliver(profile,'codex',stuck,{ timeout: 20 }), 'invalid');
  assert.equal(stuck.destroyed, true);
  const late = new PassThrough();
  const pending = deliver(profile,'codex',late,{ now: () => base });
  feed.select('codex',false);
  feed.select('codex',true);
  late.end(JSON.stringify(codex()));
  assert.equal(await pending,'unavailable');
  poll();
  assert.equal(sample().state, 'missing');
});

test('拒绝非私有目录、普通文件、链接、占用端点和同名掉包，关闭不删除替换项', darwin, t => {
  const { feed, profile, poll, sample } = rig(t);
  assert.throws(() => privateProfile(path.dirname(profile)));
  const lstat = fs.lstatSync;
  const fakeMode = t.mock.method(fs,'lstatSync',name => {
    const stat = lstat(name);
    if (name === profile) stat.mode |= 0o055;
    return stat;
  });
  try { assert.throws(() => privateProfile(profile)); }
  finally { fakeMode.mock.restore(); }
  assert.throws(() => openReader(profile, '../codex'));
  const file = path.join(profile,'todo-now-codex.fifo');
  const other = path.join(profile,'ordinary');
  fs.writeFileSync(other, fakeText);
  fs.symlinkSync(other, file);
  assert.throws(() => openWriter(profile,'codex'));
  feed.select('codex',true);
  assert.equal(sample().feeds.codex.state,'failed');
  fs.renameSync(file, file + '.link');
  feed.select('codex',true);
  assert.throws(() => openReader(profile,'codex'));
  fs.renameSync(file, file + '.old');
  fs.writeFileSync(file,fakeText);
  poll();
  assert.equal(sample().feeds.codex.enabled,false);
  assert.equal(fs.readFileSync(file,'utf8'),fakeText);
  assert.throws(() => openWriter(profile,'codex'));
  assert.equal(fs.readFileSync(other,'utf8'),fakeText);
  fs.unlinkSync(file + '.old');
});

test('异常退出遗留的无读端 FIFO 拒绝输入，重新开启后无旧值，重复投递与错误后重开均可恢复', darwin, async t => {
  const { feed, profile, poll, changes, sample, send, time } = rig(t);
  const file = path.join(profile, 'todo-now-codex.fifo');
  const result = spawnSync('/usr/bin/mkfifo', ['-m','600',file], { env:{ PATH:'/usr/bin:/bin' } });
  assert.equal(result.status,0);
  assert.equal(await send('codex',codex()),'inactive');
  feed.select('codex',true);
  poll();
  assert.equal(sample().state,'missing');
  const writer = openWriter(profile,'codex');
  const first = mapEvent('codex',codex(),base);
  writer.send(first);
  poll();
  const count = changes();
  for (let i = 0; i < 8; i++) writer.send(first);
  poll();
  assert.equal(changes(),count);
  assert.throws(() => writer.send({ oversized: 'X'.repeat(MAX_FRAME) }));
  writer.send({ updatedAt:base,codex:{ context:57,unapproved:fakeText } });
  poll();
  writer.close();
  assert.deepEqual(sample().feeds.codex,{enabled:false,state:'failed'});
  assert.deepEqual(fs.readdirSync(profile),[]);
  time(base + 2000);
  feed.select('codex',true);
  assert.equal(await send('codex',codex(base + 2000)),'delivered');
  poll();
  assert.equal(sample().sources.codex.updatedAt,base + 2000);
  feed.dispose();
  assert.deepEqual(fs.readdirSync(profile),[]);
});

test('分帧重组通过，截断、超长、额外字段、混合来源或传输异常停用并清值', t => {
  const frame = JSON.stringify(mapEvent('codex',codex(),base));
  let next, closed = 0;
  const { feed, polls, poll, sample } = rig(t, { open: () => ({
    read() { if (next === null) throw Error(fakeText); return next; }, close() { closed++; }
  }) });
  const inputs = [frame, 'x'.repeat(512), '{}\n', frame.slice(0,-1) + ',"claude":{"context":3}}\n',
    frame.slice(0,-1) + ',"extra":0}\n', null];
  for (const bad of inputs) {
    feed.select('codex',true);
    next = frame.slice(0, 32); poll();
    next = frame.slice(32) + '\n'; poll();
    assert.equal(sample().state,'ready');
    next = bad; poll();
    next = ''; poll(); poll();
    assert.deepEqual(sample().feeds.codex,{ enabled: false, state: 'failed' });
    assert.equal(sample().state,'missing');
    assert.equal(polls.size,0);
  }
  assert.equal(closed,inputs.length);
});
