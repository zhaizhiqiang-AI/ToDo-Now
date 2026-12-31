'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkPresets } = require('../scripts/check-shortcut-presets');
const args = ['--temporary-presets'];
const first = 'CommandOrControl+Shift+V', second = 'CommandOrControl+Alt+Shift+V';

function fixture() {
  const log = [], keys = new Map([['other', () => {}]]), callbacks = [];
  const registry = {
    isRegistered(key) { log.push(['check', key]); return keys.has(key); },
    register(key, callback) {
      log.push(['add', key]);
      keys.set(key, callback);
      callbacks.push(callback);
      return true;
    },
    unregister(key) { log.push(['remove', key]); keys.delete(key); }
  };
  return { log, keys, callbacks, registry, check: (now = () => 0) => checkPresets(args, registry, 50, now) };
}

test('只接受唯一显式参数，缺少截止时间或已超时也不能检查登记', () => {
  const { registry, log } = fixture();
  for (const invalid of [undefined, null, args[0], [], ['--temporary-f19'], [...args, 'extra'], [...args, ...args]]) {
    assert.throws(() => checkPresets(invalid, registry, 50, () => 0));
  }
  assert.throws(() => checkPresets(args, registry));
  assert.throws(() => checkPresets(args, registry, 50, () => 50));
  assert.deepEqual(log, []);
});

test('两个固定组合在同一同步回合各登记一次，立即停用核对后才检查下一项，回调无副作用', () => {
  const { log, keys, callbacks, check } = fixture();
  assert.deepEqual(check(), ['released', 'released']);
  const expected = [first, second].flatMap(key => [
    ['check', key], ['add', key], ['check', key], ['remove', key], ['check', key]
  ]);
  assert.deepEqual(log, expected);
  assert.deepEqual([...keys.keys()], ['other']);
  assert.equal(callbacks.length, 2);
  for (const callback of callbacks) assert.equal(callback(), undefined);
  assert.deepEqual(log, expected);
});

test('已存在的登记保持不变，系统拒绝任一组合也不换键重试', () => {
  for (const blocked of [first, second]) {
    const expected = blocked === first ? ['conflict', 'released'] : ['released', 'conflict'];
    const existing = fixture(), owned = () => {};
    existing.keys.set(blocked, owned);
    assert.deepEqual(existing.check(), expected);
    assert.equal(existing.keys.get(blocked), owned);
    assert.deepEqual(existing.log.filter(([, key]) => key === blocked), [['check', blocked]]);
    const refused = fixture();
    const add = refused.registry.register;
    refused.registry.register = (key, callback) => {
      if (key !== blocked) return add(key, callback);
      refused.log.push(['add', key]);
      return false;
    };
    assert.deepEqual(refused.check(), expected);
    assert.deepEqual(refused.log.filter(([op]) => op === 'add'), [['add', first], ['add', second]]);
    assert.equal(refused.log.some(([op, key]) => op === 'remove' && key === blocked), false);
    assert.deepEqual([...refused.keys.keys()], ['other']);
  }
});

test('登记中途抛错、异常回执或登记后核对失败均清理本次登记并终止', () => {
  for (const failure of ['throw', 'invalid', 'false-held', 'verify', 'missing']) {
    const { registry, log, keys, check } = fixture();
    const add = registry.register, inspect = registry.isRegistered;
    registry.register = (key, fn) => {
      add(key, fn);
      if (failure === 'throw') throw Error('synthetic');
      if (failure === 'invalid') return undefined;
      return failure !== 'false-held';
    };
    registry.isRegistered = key => {
      if (keys.has(key) && failure === 'verify') throw Error('synthetic');
      if (keys.has(key) && failure === 'missing') return false;
      return inspect(key);
    };
    assert.throws(() => check());
    assert.deepEqual([...keys.keys()], ['other']);
    assert.deepEqual(log.filter(([op]) => op === 'add'), [['add', first]]);
  }
});

test('释放抛错或登记仍在时仅再清理本次登记，不继续尝试第二预设', () => {
  for (const throws of [true, false]) {
    const { registry, log, keys, check } = fixture();
    const remove = registry.unregister;
    let calls = 0;
    registry.unregister = key => {
      if (++calls === 1) {
        if (throws) throw Error('synthetic');
        return;
      }
      remove(key);
    };
    assert.throws(() => check());
    assert.equal(calls, 2);
    assert.deepEqual(log.filter(([op]) => op === 'add'), [['add', first]]);
    assert.deepEqual([...keys.keys()], ['other']);
  }
});

test('同步登记超过截止时先释放再终止，不依赖事件循环触发定时器', () => {
  const { registry, keys, log, check } = fixture();
  let time = 0;
  const add = registry.register;
  registry.register = (...input) => { time = 51; return add(...input); };
  assert.throws(() => check(() => time), /超时/);
  assert.deepEqual([...keys.keys()], ['other']);
  assert.deepEqual(log.filter(([op]) => op === 'add'), [['add', first]]);
});
