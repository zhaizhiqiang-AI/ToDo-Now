'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createMusicControl } = require('../main/music-control');
const { createNativeTransport } = require('../main/music-native');
const { available, compile } = require('../native/build-music-helper');
const { imageIssue } = require('../main/music-helper');

function rig(extras = {}) {
  const events = [], sent = [], timers = new Set();
  const clock = { at: 0 };
  let checks = 0;
  const driver = { prepare: async () => { checks++; return 'ready'; }, send: async (player, command) => {
    sent.push([player,command]); return 'acknowledged';
  }, ...extras };
  const service = createMusicControl({
    driver, report: event => events.push(event), now: () => clock.at,
    schedule: (f, ms) => {
      const entry = { ms, f() { timers.delete(entry); f(); } };
      timers.add(entry);
      return entry;
    },
    cancel: entry => timers.delete(entry)
  });
  return { service, events, sent, timers, clock, checks: () => checks, last: () => events.at(-1) };
}

test('外部控制默认关闭、仅允许两个固定目标和三个动作，启用不查播放器也不派发指令', async () => {
  const { service, checks, last, sent, timers, clock } = rig();
  await service.run('apple','next');
  for (const id of ['auto','qq','../apple','__proto__',null,{}]) await service.enable(id);
  assert.equal(checks(), 0);
  assert.equal(timers.size, 0);
  await service.enable('apple');
  await service.enable('spotify');
  assert.equal(checks(), 1);
  assert.deepEqual(last(), { player: 'apple', busy: false, result: 'ready' });
  for (const action of ['launch','volume','status','track','next; echo',null,{}]) await service.run('apple',action);
  await service.run('spotify','next');
  assert.deepEqual(sent, []);
  for (const action of ['previous','toggle','next']) await service.run('apple',action);
  assert.deepEqual(sent, [['apple','previous'], ['apple','toggle'], ['apple','next']]);
  assert.deepEqual(last(), { player:'apple', busy:false, result:'acknowledged' });
  assert.equal(timers.size, 1);
  assert.equal([...timers][0].ms, 120000);
  clock.at = 120000;
  [...timers][0].f();
  assert.equal(last().result, 'idle');
  await service.run('apple','toggle');
  assert.equal(sent.length, 3);
  assert.equal(timers.size, 0);
});
test('权限不足、未运行、目标改变、字典不符、超时及未知错误均停止，不自动重发或泄露错误', async () => {
  for (const result of ['not-running','denied','timeout','unsupported','ambiguous','changed','details',null,'throw']) {
    let count = 0;
    const { service, last, timers } = rig({ send() {
      count++;
      if (result === 'throw') throw Error('SYNTHETIC-DISCARD-ME');
      return result;
    } });
    await service.enable('spotify');
    await service.run('spotify','toggle');
    assert.deepEqual(last(), { player:null, busy:false, result: ['details',null,'throw'].includes(result) ? 'failed' : result });
    await service.run('spotify','next');
    assert.equal(count, 1);
    assert.equal(timers.size, 0);
  }
});
test('助手校验错误阻止投递，投递前再次校验的错误也会停用，不回显内部异常', async () => {
  for (const result of ['helper-missing','helper-version','helper-arch','helper-platform',
    'helper-unsafe','helper-invalid','helper-changed','unknown']) {
    const { service, last, sent } = rig({ prepare: () => result });
    await service.enable('apple');
    assert.deepEqual(last(),{ player:null, busy:false, result:result === 'unknown' ? 'helper-invalid' : result });
    await service.run('apple','next');
    assert.deepEqual(sent,[]);
    const next = rig({ send: () => result });
    await next.service.enable('apple');
    await next.service.run('apple','next');
    assert.deepEqual(next.last(),{ player:null, busy:false, result:result === 'unknown' ? 'failed' : result });
  }
});

test('助手校验超时会停用，迟到的通过结果不生效', async () => {
  let finish;
  const { service, last, sent, timers, clock } = rig({ prepare: () => new Promise(done => { finish = done; }) });
  const active = service.enable('apple');
  assert.equal(last().result,'preparing');
  const [timer] = timers;
  assert.equal(timer.ms,3000);
  clock.at = 3000;
  timer.f();
  finish('ready');
  await active;
  assert.equal(last().result,'helper-timeout');
  await service.run('apple','toggle');
  assert.deepEqual(sent,[]);
});

test('助手校验中止后禁止投递，退出后不能重新启用', async () => {
  let resolve, signal;
  const { service, events, sent, timers } = rig({ prepare(s) {
    signal = s;
    return new Promise(done => { resolve = done; });
  } });
  const promise = service.enable('apple');
  await service.run('apple','toggle');
  assert.equal(signal.aborted,false);
  service.dispose();
  assert.ok(signal.aborted);
  resolve('ready');
  await promise;
  await service.enable('apple');
  assert.equal(timers.size,0);
  assert.equal(events.length,1);
  assert.deepEqual(sent,[]);
});

test('忙时拒绝重复动作，切页、停用、锁屏或超时中止在途指令，旧结果不会重启或覆盖新选择', async () => {
  for (const reason of ['off','interrupted','timeout']) {
    let release, count = 0, signal;
    const { service, last, timers, clock } = rig({ send(_player, _command, s) {
      count++;
      signal = s;
      return new Promise(done => { release = done; });
    } });
    await service.enable('apple');
    const pending = service.run('apple','toggle');
    assert.ok(last().busy);
    await service.run('apple','toggle');
    assert.equal(count,1);
    if (reason === 'timeout') { clock.at = 4000; [...timers][0].f(); }
    else service.stop(reason);
    assert.equal(last().result, reason);
    assert.equal(last().unconfirmed, reason === 'timeout' ? undefined : true);
    assert.equal(signal.aborted,true);
    await service.enable('spotify');
    release('acknowledged');
    await pending;
    assert.deepEqual(last(),{ player:'spotify',busy:false,result:'ready' });
    service.dispose();
    assert.equal(timers.size,0);
  }
});

test('未到定时器回调时已过绝对截止，拒绝迟到的同步校验及异步应答', async () => {
  for (const stage of ['prepare','command']) {
    for (const deferred of [false,true]) {
      let finish, signal;
      const late = s => {
        signal = s;
        const result = stage === 'prepare' ? 'ready' : 'acknowledged';
        if (deferred) return new Promise(resolve => { finish = () => resolve(result); });
        clock.at = stage === 'prepare' ? 3000 : 4000;
        return result;
      };
      const { service, clock, last, events, timers } = rig(stage === 'prepare'
        ? { prepare: late } : { send: (_id, _key, s) => late(s) });
      let operation = service.enable('apple');
      if (stage === 'command') {
        await operation;
        operation = service.run('apple', 'next');
      }
      if (deferred) {
        clock.at = stage === 'prepare' ? 3001 : 4001;
        finish();
      }
      await operation;
      assert.equal(last().result, stage === 'prepare' ? 'helper-timeout' : 'timeout');
      assert.equal(signal.aborted, true);
      assert.equal(timers.size, 0);
      assert.equal(events.some(e => e.result === 'acknowledged'), false);
      if (stage === 'prepare') assert.equal(events.some(e => e.result === 'ready'), false);
    }
  }
});

test('未运行闲置回调也不能在两分钟边界派发，时钟回拨或失效即停用', async () => {
  for (const at of [120000, 120001, -1, NaN]) {
    const { service, sent, last, timers, clock } = rig();
    await service.enable('spotify');
    clock.at = at;
    await service.run('spotify', 'previous');
    assert.deepEqual(sent, []);
    assert.deepEqual(last(), { player: null, busy: false, result: 'idle' });
    assert.equal(timers.size, 0);
  }
});

test('同次启用中早到的计时器按剩余时间重排，过期旧回调不能关闭后续指令', async () => {
  let finish;
  const { service, clock, last, timers } = rig({ send() {
    return new Promise(resolve => { finish = resolve; });
  } });
  const opening = service.enable('apple');
  const [prepare] = timers;
  await opening;
  const [first] = timers;
  clock.at = 3000;
  prepare.f();
  assert.equal(last().result, 'ready');
  clock.at = 119999;
  first.f();
  const [idle] = timers;
  assert.equal(idle.ms, 1);
  const running = service.run('apple', 'next');
  const [command] = timers;
  clock.at = 120000;
  idle.f();
  assert.equal(last().result, 'sending');
  finish('acknowledged');
  await running;
  clock.at = 123999;
  command.f();
  assert.equal(last().result, 'acknowledged');
  assert.equal(timers.size, 1);
  clock.at = 240000;
  [...timers][0].f();
  assert.equal(last().result, 'idle');
  assert.equal(timers.size, 0);
});

test('派发前已超时不调用驱动，普通停用不混入在途未确认提示', async () => {
  let at = 0;
  const reports = [];
  const service = createMusicControl({
    now: () => at,
    driver: { prepare: () => 'ready', send: () => assert.fail('超时后不可投递') },
    report(event) {
      reports.push(event);
      if (event.result === 'sending') at += 3000;
    }
  });
  await service.enable('apple');
  await service.run('apple','next');
  assert.equal(reports.at(-1).result, 'helper-timeout');
  await service.enable('spotify');
  service.stop();
  assert.deepEqual(reports.at(-1), { player: null, busy: false, result: 'off' });
});

test('在途停用提示结果未知，空闲停用和正常应答保持原状态', async () => {
  const nodes = new Map();
  function querySelector(key) {
    if (!nodes.has(key)) nodes.set(key, { textContent: '', dataset: {}, querySelectorAll: () => [] });
    return nodes.get(key);
  }
  const original = globalThis.document;
  globalThis.document = { querySelector };
  try {
    const { updateRemote } = await import('../renderer/adapter-views.mjs');
    const status = querySelector('#remote-result');
    for (const result of ['off', 'interrupted']) {
      updateRemote({ result, unconfirmed: true });
      assert.match(status.textContent, /已停用。上一条指令结果未知，未重发/);
      assert.equal(status.dataset.error, 'true');
      assert.equal(querySelector('#remote-actions').hidden, true);
    }
    updateRemote({ result: 'off' });
    assert.equal(status.textContent, '已停用。再次操作前需手动启用。');
    assert.equal(status.dataset.error, 'false');
    updateRemote({ player: 'apple', result: 'acknowledged' });
    assert.equal(status.textContent, '播放器已应答 · 未读取播放状态');
    assert.equal(querySelector('#remote-actions').hidden, false);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});

test('macOS 正式助手只编译，独立替身构建才运行，验证权限、PID、指令字典和禁止弹框标志',
  { skip: !available(), timeout: 40000 }, async () => {
    const root = path.resolve(__dirname, '../.runtime');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    assert.equal(fs.realpathSync(root),root);
    const profile = fs.mkdtempSync(path.join(root,'check-'));
    const actual = await compile(profile);
    assert.ok(fs.statSync(actual).size > 0);
    const fixture = await compile(profile,undefined,true);
    assert.notEqual(actual,fixture);
    assert.equal(path.basename(fixture),'fake-send');
    // 先检查两个 Mach-O 文件的接口引用，再运行替身，避免误执行带有真实发送路径的构建。
    const production = fs.readFileSync(actual), fake = fs.readFileSync(fixture);
    assert.equal(imageIssue(production),null);
    assert.equal(imageIssue(fake),'helper-version');
    for (const symbol of ['_AESendMessage','_AEDeterminePermissionToAutomateTarget','runningApplicationsWithBundleIdentifier:']) {
      assert.equal(production.includes(symbol),true,symbol);
      assert.equal(fake.includes(symbol),false,symbol);
    }
    const result = spawnSync(fixture, [], { cwd: profile, timeout: 3500, encoding:'utf8',
      env:{ PATH:'/usr/bin:/bin', HOME:profile, TMPDIR:profile + '/' } });
    assert.equal(result.status,0);
    assert.equal(result.stdout.trim(),'PASS synthetic transport');
    // 仅校验正式路径，子进程的可执行文件固定为上方已检查的替身。
    const launchFixture = promisify(execFile);
    const calls = [], events = [];
    const driver = createNativeTransport(profile, {}, async (file, args, options) => {
      assert.equal(file,path.resolve(__dirname,'../native/prebuilt/darwin-arm64/music-send'));
      assert.equal(options.cwd,profile);
      calls.push(args);
      return launchFixture(fixture,args,options);
    });
    const control = createMusicControl({ driver, report: event => events.push(event) });
    try {
      await control.enable('apple');
      assert.equal(events.at(-1).result,'ready');
      assert.equal(calls.length,0);
      await control.run('apple','toggle');
      assert.deepEqual(events.at(-1),{player:'apple',busy:false,result:'acknowledged'});
      control.stop();
      await control.enable('spotify');
      assert.equal(calls.length,1);
      await control.run('spotify','next');
      assert.deepEqual(events.at(-1),{player:null,busy:false,result:'denied'});
      await control.run('spotify','next');
      assert.deepEqual(calls,[['apple','toggle'],['spotify','next']]);
    } finally { control.dispose(); }
    console.log('PASS 跨进程原生替身应答、拒绝后停用及禁止重发');
    const source = fs.readFileSync(path.join(__dirname,'../native/music-transport.m'),'utf8');
    assert.doesNotMatch(source,/openApplication|launchApplication|activateWithOptions|keyCode|currentTrack|playerState|CGEventPost/);
    assert.match(source,/AESendMessage\(message\.aeDesc, &reply, mode,/);
    assert.match(source,/AEDeterminePermissionToAutomateTarget\(target\.aeDesc, suite, verb, prompt\)/);
    console.log('本次原生编译与替身检查目录', path.basename(profile));
  });
