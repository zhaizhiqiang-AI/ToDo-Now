'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createActions } = require('../main/actions');
const { parseLaunch, targetTab } = require('../main/routes');
const { getIslandLayout, createScreenDwell, contains } = require('../main/layout');
const { project } = require('../main/usage-input');
const { snapshot } = require('../main/usage');
const { localTools, liveSample, tightest, quotaAlerts, quotaMessage, currentNotices, createHistory, clipKind, customDuration } = require('../renderer/model.mjs');

const now = 1880000000000;
const meter = (used_percent, window_minutes = 300, resets_at = now + 5000) => ({
  used_percent, window_minutes, resets_at
});

test('只提供任务状态或上下文时，额度仍未知且不通知', () => {
  const raw = project('codex', { updatedAt: now, context: 100, estimated: 1, taskState: 3 }, now);
  const tools = localTools(raw, now);
  assert.equal(tools[0].estimated, true);
  assert.equal(tools[0].task, '已完成');
  assert.equal(tools[0].context, 100);
  assert.equal(tools[0].quota, null);
  assert.equal(tightest(tools[0], now), null);
  assert.deepEqual(quotaAlerts()(tools, now), []);
  const onlyTask = snapshot({ updatedAt: now, codex: { taskState: 2 } }, now);
  assert.equal(localTools(onlyTask.data, now)[0].task, '等待确认');
  for (const invalid of [{}, {estimated: 1}, {taskState: 0}, {taskState: 'done'}, {context: 20, estimated: 3},
    {context: 32, title: 'fixture'}, {context: 10, rate_limits: null}]) {
    assert.throws(() => project('codex', { updatedAt: now, ...invalid }, now));
  }
});

test('上下文计数仅投影为百分比，零值有效、缺项和混用均拒绝', () => {
  const input = { updatedAt: now, context_tokens: 0, context_window: 400000, estimated: 1 };
  assert.deepEqual(project('codex', input, now).codex, { context: 0, estimated: 1 });
  const sample = project('codex', { ...input, context_tokens: 128000 }, now);
  assert.deepEqual(sample.codex, { context: 32, estimated: 1 });
  assert.deepEqual(quotaAlerts()(localTools(sample, now), now), []);
  for (const change of [{ context: 20 }, { context_tokens: 400001 }, { context_tokens: 0.5 },
    { context_window: 0 }, { context_window: undefined }, { context_tokens: '0' }, { context_tokens: undefined }]) {
    assert.throws(() => project('codex', { ...input, ...change }, now));
  }
});

test('轮询之间按最近的重置时间和来源有效期撤下旧值，保留仍有效的周期', () => {
  const sample = {
    sources: {
      codex: { updatedAt: now, expiresAt: now + 2500, state: 'ready' }
    },
    data: {
      codex: { context: 33, taskState: 2, primary: meter(100, 300, now + 100), secondary: meter(16, 10080) }
    }
  };
  const initial = liveSample(sample, now);
  assert.equal(initial.withQuota, 1);
  assert.equal(initial.nextChange, now + 100);
  const notices = quotaAlerts()(initial.tools, now);
  assert.equal(notices.length, 1);
  const reset = liveSample(sample, now + 100);
  assert.equal(reset.withQuota, 1);
  assert.equal(reset.nextChange, now + 2500);
  assert.equal(reset.tools[0].context, 33);
  assert.equal(reset.tools[0].quota.secondary.usedPercent,16);
  assert.equal(tightest(reset.tools[0], now + 100), null);
  assert.equal(currentNotices(notices, reset.tools, now + 100, {}).length, 0);
  const expired = liveSample(sample, now + 2500);
  assert.equal(expired.sources.codex.state, 'expired');
  assert.equal(expired.tools[0].task, '');
  assert.equal(expired.tools[0].context, null);
  assert.equal(expired.nextChange, Infinity);
  assert.equal(expired.tools[0].quota, null);
  assert.equal(liveSample(sample, now + 7000).state, 'expired');
  assert.equal(liveSample(sample, now + 7000).nextChange, Infinity);
  assert.equal(liveSample(sample, now - 1).state, 'invalid');
  assert.equal(liveSample({ state: 'invalid' }, now).state, 'invalid');
  assert.equal(liveSample({ state: 'missing' }, now).state, 'missing');
  assert.equal(sample.sources.codex.state, 'ready');
});

test('周期位置变化不重报，缺少周期长度时不擅自填时长', () => {
  const notify = quotaAlerts();
  const [first] = localTools({ codex: { primary: meter(98), secondary: meter(10, 10080) } }, now);
  const [next] = localTools({ codex: { secondary: meter(98), primary: meter(10, 10080) } }, now);
  assert.equal(notify([first], now).length, 1);
  assert.equal(notify([next], now).length, 0);
  const raw = project('codex', { updatedAt: now, rate_limits: {
    primary: { resets_at: now + 33333, used_percent: 99.999 }
  } }, now);
  const [alert] = notify(localTools(raw, now), now);
  assert.equal(alert.level, 'low');
  assert.equal(alert.period, '周期未知');
  assert.ok(alert.left > 0);
});

test('Codex 限制到余 5%、仅耗尽或全静音，耗尽不会降级重报', () => {
  const notify = quotaAlerts();
  const values = used => localTools({ codex: { primary: meter(used) } }, now);
  const prefs = { codex: 5 };
  assert.equal(notify(values(94.99), now, prefs).length, 0);
  assert.deepEqual(notify(values(95), now, prefs).map(a => a.id), ['codex']);
  assert.deepEqual(notify(values(100), now, prefs).map(a => a.level), ['empty']);
  assert.equal(notify(values(95), now, prefs).length, 0);
  const emptyOnly=quotaAlerts();
  assert.deepEqual(emptyOnly(values(99.99), now, {codex:0}),[]);
  assert.deepEqual(emptyOnly(values(100), now, {codex:0}).map(a=>a.level),['empty']);
  assert.equal(quotaAlerts()(values(100), now, { codex: -1 }).length, 0);
  assert.equal(notify(values(100), now + 5000, prefs).length, 0);
});

test('双档在余 20%、余 5% 和真实耗尽时各一次，跨档不补发、重置后独立计次', () => {
  const prefs = { codex: 'both' };
  const notify = quotaAlerts();
  const state = (used, reset) => localTools({ codex: { primary: meter(used, 300, reset) } }, now);
  const status = (used, reset) => notify(state(used, reset), now, prefs).map(e => e.band);
  assert.deepEqual(status(79.99), []);
  assert.deepEqual(status(80), [20]);
  assert.deepEqual(status(94.999), []);
  assert.deepEqual(status(95), [5]);
  assert.deepEqual(status(99.999), []);
  assert.deepEqual(status(100), [0]);
  assert.deepEqual(status(85), []);
  assert.deepEqual(status(98, now + 9000), [5]);
  assert.deepEqual(status(83, now + 9000), []);
  assert.deepEqual(status(100, now + 9000), [0]);
  const early = quotaAlerts()(state(82), now, prefs);
  assert.equal(currentNotices(early, state(55), now, prefs).length, 0);
  assert.equal(currentNotices(early, state(82), now, { codex: 5 }).length, 0);
  assert.equal(currentNotices(early, state(100), now, prefs).length, 0);
});

test('链接只分类不访问，单条撤销恢复顺序与收藏，拒绝重复恢复', () => {
  const h = createHistory();
  const id = h.add('https://example.invalid/example');
  h.star(id);
  h.add('普通文本');
  assert.deepEqual(h.list().map(clipKind), ['text', 'link']);
  assert.equal(h.list(false, 'EXAMPLE', 'link').length, 1);
  for (const text of ['file:///tmp/test', 'javascript:void(0)', '含 https://example.invalid', 'https://']) {
    assert.equal(clipKind({text}), 'text');
  }
  const restore = h.remove(id);
  assert.ok(restore());
  assert.equal(restore(), false);
  assert.equal(h.list()[1].starred, true);
  const second = h.remove(id);
  h.add('https://example.invalid/example');
  assert.equal(second(), false);
});

test('图片按字节去重，收藏继承，有总量上限，清除不牵连收藏', () => {
  const h = createHistory(100, 6);
  const image = n => ({ png: Uint8Array.of(1, 2, n), thumbnail: 'data:image/png;base64,AA==', width: 2, height: 2 });
  const id = h.addImage(image(1));
  h.star(id);
  h.addImage(image(2));
  assert.equal(h.addImage(image(3)), null);
  h.addImage(image(1));
  assert.equal(h.list()[0].starred, true);
  assert.equal(h.list(false, '', 'image').length, 2);
  assert.equal(h.addImage({ ...image(3), width: 3000 }), null);
  h.clearUnstarred();
  assert.equal(h.list().length, 1);
  assert.ok(h.addImage(image(3)));
});

test('剪贴板输出仅允许受限纯文本或 PNG，长度和格式异常时不调用替身', async () => {
  const values = [];
  const actions = createActions({
    ClipboardItem: class Item { constructor(data) { this.data = data; } },
    write: async items => values.push(items[0].data)
  });
  for (const value of [null, ' ', 42, 'x'.repeat(4097), '{}\0', '/'.repeat(5000), new Uint8Array(50)]) {
    assert.equal(await actions.copy(value), false);
  }
  assert.equal(values.length, 0);
  assert.equal(await actions.copy('A\nB'), true);
  assert.deepEqual(values, [{ 'text/plain': 'A\nB' }]);
});

test('播放器只接受固定 ID，失败有反馈，不能注入路径或并发重复唤起', async () => {
  const requests = [];
  let done;
  const actions = createActions({
    appExists: file => file === '/System/Applications/Music.app',
    openPath(file) { requests.push(file); return new Promise(resolve => { done = resolve; }); }
  });
  for (const id of ['file:///tmp', '/Applications/Example.app', 'apple;run', '__proto__', 42, null]) {
    assert.equal(await actions.openPlayer(id), 'invalid');
  }
  assert.equal(await actions.openPlayer('spotify'), 'missing');
  const first = actions.openPlayer('apple');
  assert.equal(await actions.openPlayer('apple'), 'busy');
  done('error');
  assert.equal(await first, 'failed');
  assert.deepEqual(requests, ['/System/Applications/Music.app']);
  const second = actions.openPlayer('apple');
  done('');
  assert.equal(await second, 'requested');
});

test('播放器仅检查点选的固定候选位置，包括酷我、酷狗别名和系统 Music', async () => {
  const queried = [], requests = [];
  const actions = createActions({
    appExists(file) { queried.push(file); return ['/Applications/酷我.app', '/Applications/Kugou.app'].includes(file); },
    openPath(file) { requests.push(file); return ''; }
  });
  assert.deepEqual(queried, []);
  assert.equal(await actions.openPlayer('apple'), 'missing');
  assert.deepEqual(queried, ['/System/Applications/Music.app']);
  assert.equal(await actions.openPlayer('kuwo'), 'requested');
  assert.equal(await actions.openPlayer('kugou'), 'requested');
  assert.deepEqual(requests, ['/Applications/酷我.app', '/Applications/Kugou.app']);
  assert.ok(queried.every(file => /^(\/System)?\/Applications\/(Music|KuwoMusic|Kuwo|酷我音乐|酷我|KugouMusic|酷狗音乐|Kugou)\.app$/.test(file)));
});

test('工具启动路由不能混用校验模式或任意参数', () => {
  for (const tab of ['clip', 'quota', 'music', 'focus']) {
    assert.deepEqual(parseLaunch(['--' + tab]), { checking: false, tab });
    assert.equal(targetTab(tab), tab);
  }
  assert.equal(parseLaunch(['--smoke']).checking, true);
  assert.equal(targetTab('bad'), null);
  for (const args of [['--clip', '--smoke'], ['--clip=other'], ['--user-data-dir=tmp']]) {
    assert.throws(() => parseLaunch(args));
  }
});

test('跨屏仅在收起且停留到另一屏的有效热区时生效', () => {
  const screen = { id: 2, bounds: { x: -1440, y: -900, width: 1440, height: 900 }, workArea: { y: -867 } };
  const rect = getIslandLayout(screen, 'live').hotRect;
  const point = { x: -720, y: -890 };
  const dwell = createScreenDwell(120);
  assert.equal(contains(rect, point), true);
  assert.equal(contains(rect, { x: rect.x + rect.width, y: point.y }), false);
  assert.equal(dwell('peek', 1, screen, point, 0), false);
  assert.equal(dwell('live', 1, screen, point, 100), false);
  assert.equal(dwell('live', 1, screen, point, 210), false);
  assert.equal(dwell('alert', 1, screen, point, 300), false);
  assert.equal(dwell('live', 1, screen, point, 400), false);
  assert.equal(dwell('live', 1, screen, point, 520), true);
  assert.equal(dwell('live', 2, screen, point, 700), false);
});

test('番茄钟兼容原有的 1–60 整分钟输入', () => {
  for (const bad of ['', '0', '61', '1.5', '-2', '3e1', '001', null]) assert.equal(customDuration(bad), null);
  assert.equal(customDuration('01'), 60);
  assert.equal(customDuration('60'), 3600);
});

test('专注时长支持中文与英文分秒分隔符，拒绝零、溢出、截断和含糊的秒数', () => {
  assert.equal(customDuration('0:01'), 1);
  assert.equal(customDuration('00:10'), 10);
  assert.equal(customDuration('03：07'), 187);
  assert.equal(customDuration('59:59'), 3599);
  assert.equal(customDuration('60:00'), 3600);
  for (const bad of ['0:00','60:01','60:60','1:3','-1:01',':01','00:60','1:00:00','2:','1.02','a:12']) {
    assert.equal(customDuration(bad),null,bad);
  }
});

test('页面和通用入口不直接读取系统剪贴板或注册全局键，无网络、账户或脚本自动化入口', () => {
  const code = ['launch.js', 'main.js', 'preload-island.js', 'main/actions.js', 'main/routes.js',
    'main/usage.js', 'main/usage-input.js', 'renderer/clip-view.mjs', 'renderer/island.js',
    'renderer/local-player.mjs','main/clipboard-capture.js','main/clip-shortcut.js'].map(file => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(code, /clipboard\.(?:read|has|clear)|globalShortcut|\.listen\(|openExternal|\.homedir\(|\.codex\/|\.claude\/|fetch\(|WebSocket\(|osascript|System Events|nativeImage\.createFromPath/);
  assert.match(code, /sandbox: true/);
  assert.match(code, /contextIsolation: true/);
  const adapter = readFileSync('main/system-actions.js', 'utf8');
  assert.match(adapter, /read: \(\) => electron\.clipboard\.read\(\)/);
  assert.doesNotMatch(adapter, /unregisterAll|\.register\(|\.readText|\.clear\(|openExternal|\.listen\(|fetch\(|osascript/);
});

test('Codex 两个周期分别低额度和耗尽时合并提醒，排队时按最新值重新验证', () => {
  const tools = localTools({ codex: { primary: meter(100),secondary: meter(83,10080) } }, now);
  const events = quotaAlerts()(tools, now);
  assert.deepEqual(events.map(item => item.cycle), [300,10080]);
  assert.equal(quotaMessage(events),'Codex 5 小时 已用尽 等 2 项');
  tools[0].quota.primary.usedPercent = 10;
  tools[0].quota.secondary.usedPercent = 96;
  const current = currentNotices([...events, ...events], tools, now + 20, { codex: 5 });
  assert.equal(current.length, 1);
  assert.equal(quotaMessage(current), 'Codex 7 天 仅剩 4%');
  assert.equal(currentNotices(events, tools, now + 5000, {}).length, 0);
  tools[0].quota = null;
  assert.equal(currentNotices(events, tools, now + 1000, {}).length, 0);
});
