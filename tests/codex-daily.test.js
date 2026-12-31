'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCodexAccount } = require('../main/codex-account');
const { bindInputLifecycle } = require('../main/clipboard-capture');

// 只推进内存时钟，手动交付合成应答。无需 CLI、系统电源事件或真实等待。
const start = 1800000000000;
const minute = 60000, day = 1440 * minute;
const interval = 5 * minute, latency = 2000, cadence = interval + latency;

function simulation() {
  let time = start;
  const timers = new Set(), pending = new Set();
  const stats = { calls: 0, changes: 0, maxRequests: 0, maxTimers: 0 };
  const account = createCodexAccount({
    now: () => time,
    later(fn, delay) {
      const timer = { at: time + delay, fn };
      timers.add(timer);
      stats.maxTimers = Math.max(stats.maxTimers, timers.size);
      return timer;
    },
    clear: timer => timers.delete(timer),
    changed() { stats.changes++; },
    read: signal => new Promise(resolve => {
      const remove = () => pending.delete(request);
      const request = { at: time, signal, reply(rateLimits) {
        signal.removeEventListener('abort', remove);
        remove();
        resolve({ result: { rateLimits } });
      } };
      signal.addEventListener('abort', remove, { once: true });
      pending.add(request);
      stats.calls++;
      stats.maxRequests = Math.max(stats.maxRequests, pending.size);
    })
  });
  function advance(to) {
    assert.ok(to >= time);
    while (timers.size) {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      assert.ok(timer.at > time);
      if (timer.at > to) break;
      timers.delete(timer);
      time = timer.at;
      timer.fn();
    }
    time = to;
  }
  return { account, advance, timers, pending, stats };
}

// 为在四天内多次经过两个周期，合成 5 小时和 24 小时窗口，不假定真实套餐周期。
// 第 287 次请求发出 1 秒后两个周期同时重置，另 1 秒后才收到旧周期的应答。
const jointReset = start + 286 * cadence + 1000;
function limitsAt(at) {
  function row(minutes, usedPercent) {
    const length = minutes * minute;
    const reset = jointReset + (Math.floor((at - jointReset) / length) + 1) * length;
    return { windowDurationMins: minutes, usedPercent, resetsAt: reset / 1000 };
  }
  return { limitId: 'codex', primary: row(300, 92), secondary: row(1440, 33) };
}

test('合成四天连续刷新，双周期独立撤下，跨过共同重置点不补发也不回填', async t => {
  const { account, advance, timers, pending, stats } = simulation();
  const end = start + 4 * day;
  const resets = { primary: 0, secondary: 0 };
  let late = 0, calls = 0;
  function cross(reset) {
    advance(reset - 1);
    const before = account.sample();
    assert.equal(before.state, 'ready');
    const changes = stats.changes;
    advance(reset);
    // 先确认定时器主动通知，防止 sample() 自身的时效检查掩盖漏触发。
    assert.equal(stats.changes, changes + 1);
    const after = account.sample();
    for (const [key, row] of Object.entries(before.data.codex)) {
      if (row.resets_at === reset) {
        resets[key]++;
        assert.equal(after.data?.codex[key], undefined);
      } else {
        assert.deepEqual(after.data.codex[key], row);
        assert.equal(after.updatedAt, before.updatedAt);
      }
    }
    if (reset === jointReset) assert.deepEqual(after, { state: 'pending' });
  }

  assert.equal(account.start(true), true);
  for (let at = start; at < end; at += cadence) {
    if (at !== start) {
      advance(at - 1);
      assert.equal(stats.calls, calls);
    }
    advance(at);
    assert.equal(stats.calls, ++calls);
    const [request] = pending;
    assert.equal(request.at, at);
    const rows = limitsAt(at);
    const due = new Set([rows.primary.resetsAt * 1000, rows.secondary.resetsAt * 1000]);
    const received = at + latency;
    const next = received + interval;
    for (const reset of due) if (reset <= received) cross(reset);
    advance(received);
    request.reply(rows);
    await Promise.resolve();
    const sample = account.sample();
    if (at < jointReset && received >= jointReset) {
      late++;
      assert.deepEqual(sample, { state: 'expired', next });
    } else {
      assert.equal(sample.state, 'ready');
      assert.equal(sample.updatedAt, received);
      assert.equal(sample.next, next);
      for (const key of ['primary', 'secondary']) {
        const row = rows[key];
        assert.deepEqual(sample.data.codex[key], {
          used_percent: row.usedPercent, window_minutes: row.windowDurationMins, resets_at: row.resetsAt * 1000
        });
      }
    }
    for (const reset of due) if (reset > received && reset < next && reset <= end) cross(reset);
  }
  advance(end);
  assert.equal(stats.calls, 1145);
  assert.deepEqual(resets, { primary: 19, secondary: 4 });
  assert.equal(late, 1);
  assert.equal(stats.maxRequests, 1);
  assert.equal(stats.maxTimers, 1);
  const [old] = timers;
  account.stop();
  old.fn();
  advance(end + day);
  assert.deepEqual(account.sample(), { state: 'off' });
  assert.equal(stats.calls, calls);
  assert.equal(timers.size + pending.size, 0);
  t.diagnostic(`模拟 96 小时，${calls} 次请求，主/次周期重置 ${resets.primary}/${resets.secondary} 次，跨重置迟到 ${late} 次。停用后再推进 24 小时无任务。`);
});

test('合成锁屏取消在途请求，解锁后等用户重开；旧回包与退出前的定时器均失效', async () => {
  const { account, advance, timers, pending, stats } = simulation();
  const app = new EventEmitter(), power = new EventEmitter();
  const win = new EventEmitter(), wc = new EventEmitter();
  const lifecycle = bindInputLifecycle([account], { app, power, win, wc });
  assert.equal(account.start(true), true);
  advance(start + latency);
  [...pending][0].reply(limitsAt(start));
  await Promise.resolve();
  advance(start + cadence);
  const [old] = pending, [deadline] = timers;
  power.emit('lock-screen');
  assert.equal(lifecycle.available, false);
  assert.equal(old.signal.aborted, true);
  assert.equal(timers.size + pending.size, 0);
  assert.deepEqual(account.sample(), { state: 'off' });
  advance(start + day / 2);
  power.emit('unlock-screen');
  assert.equal(lifecycle.available, true);
  advance(start + day);
  assert.equal(stats.calls, 2);
  assert.deepEqual(account.sample(), { state: 'off' });
  assert.equal(account.start(true), true);
  const [fresh] = pending;
  deadline.fn();
  old.reply(limitsAt(old.at));
  await Promise.resolve();
  assert.deepEqual(account.sample(), { state: 'pending' });
  advance(start + day + latency);
  fresh.reply(limitsAt(fresh.at));
  await Promise.resolve();
  assert.equal(account.sample().next, start + day + cadence);
  const [queued] = timers;
  app.emit('before-quit');
  queued.fn();
  advance(start + 2 * day);
  assert.equal(account.start(true), false);
  assert.deepEqual(account.sample(), { state: 'off' });
  assert.equal(stats.calls, 3);
  assert.equal(stats.maxRequests, 1);
  assert.equal(timers.size + pending.size, 0);
  for (const target of [app, power, win, wc]) assert.deepEqual(target.eventNames(), []);
});
