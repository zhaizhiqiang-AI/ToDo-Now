'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { getIslandLayout } = require('../main/layout');
const { FocusTimer, quotaAlerts, demoTools, remainingText, remaining, tightest, periodLabel,
  createHistory } = require('../renderer/model.mjs');
const { normalizeQuotaWindow, parseCodexSession } = require('../renderer/agent-usage.mjs');
const t = 1880000000000;
const windowAt = (used, end = t + 1000) => normalizeQuotaWindow({ used_percent: used, resets_at: end }, t);

test('Panel 贴顶居中，耳朵热区小于画布，三个状态横坐标不变', () => {
  const display = { bounds: { x: -1512, y: 10, width: 1512, height: 982 }, workArea: { y: 47 } };
  const [live, peek, alert] = ['live', 'peek', 'alert'].map(mode => getIslandLayout(display, mode));
  assert.equal(live.bounds.height, 37);
  assert.equal(peek.bounds.height, 357);
  assert.equal(alert.bounds.height, 107);
  assert.equal(live.hotRect.width, 314);
  assert.deepEqual(peek.bounds, peek.hotRect);
  assert.equal(live.bounds.x, alert.bounds.x);
  assert.equal(peek.bounds.x, -988);
  assert.equal(peek.bounds.y, 10);
  assert.throws(() => getIslandLayout(display, 'unknown'));
});

test('无菜单栏信息时回退到 38，受限高度不超屏', () => {
  const display = { bounds: { x: 0, y: 0, width: 400, height: 290 }, workArea: { y: 0 } };
  assert.equal(getIslandLayout(display, 'live').bounds.height, 38);
  assert.equal(getIslandLayout(display, 'peek').bounds.height, 290);
});

test('额度按实际周期显示，兼容秒、毫秒、ISO 重置时间', () => {
  const iso = new Date(t + 1000).toISOString();
  for (const value of [(t + 1000) / 1000, t + 1000, iso]) {
    const quota = normalizeQuotaWindow({ usedPercent: 45, resetsAt: value, windowDurationMins: 120 }, t);
    assert.equal(remaining(quota, t), 55);
    assert.equal(periodLabel(quota.windowMinutes), '2 小时');
    assert.equal(remaining(quota, t + 1000), null);
  }
  assert.equal(periodLabel(null), '周期未知');
  assert.equal(periodLabel(10080), '7 天');
  assert.equal(periodLabel(45), '45 分钟');
});

test('损坏、过期、缺失数据均不得伪装成空闲或用尽', () => {
  for (const value of [null, false, 105, -1, '100', NaN, Infinity]) assert.equal(windowAt(value), null);
  assert.equal(normalizeQuotaWindow({ used_percent: 100 }, t), null);
  assert.equal(parseCodexSession('junk').quota, null);
  const stale = demoTools(3, t);
  assert.deepEqual(stale.map(tool => tightest(tool, t)), [null]);
  assert.deepEqual(quotaAlerts()(stale, t), []);
});

test('耳朵取最少剩余额度，和上下文分开', () => {
  const tools = demoTools(0, t);
  assert.deepEqual(tools.map(tool=>tool.id),['codex']);
  const [codex] = tools;
  assert.equal(codex.context, 21);
  assert.equal(tightest(codex, t), 64);
  codex.quota.secondary = windowAt(95);
  assert.equal(tightest(codex, t), 5);
});

test('99.99% 仍有余量，达到 100 才报用尽，同一周期只报一次', () => {
  const notify = quotaAlerts();
  const tools = demoTools(0, t);
  tools[0].quota.primary.usedPercent = 99.99;
  assert.equal(remainingText(tightest(tools[0], t)), '<1%');
  assert.equal(notify(tools, t)[0].level, 'low');
  assert.equal(notify(tools, t).length, 0);
  assert.equal(notify(demoTools(2, t), t)[0].level, 'empty');
  assert.equal(notify(demoTools(2, t), t).length, 0);
  assert.equal(notify(demoTools(2, t + 100), t + 100).length, 1);
});

test('Codex 短长周期独立提醒', () => {
  const tools = demoTools(0, t);
  tools[0].quota = { primary: windowAt(100), secondary: windowAt(80) };
  const alerts = quotaAlerts();
  assert.equal(alerts(tools, t).length, 2);
  assert.equal(alerts(tools, t).length, 0);
});

test('NotchTodo 文本去重、收藏迁移、普通历史上限、删除清理', () => {
  const history = createHistory(2);
  const first = history.add('保留');
  history.star(first);
  for (const value of ['一', '二', '三']) history.add(value);
  assert.deepEqual(history.list().map(item => item.text), ['三', '二', '保留']);
  const next = history.add('保留');
  assert.notEqual(first, next);
  assert.deepEqual(history.list(true), [{ id: next, text: '保留', starred: true }]);
  assert.equal(history.list().length, 3);
  history.remove(next);
  assert.equal(history.list(true).length, 0);
});

test('历史实例互不影响，普通记录默认上限 100', () => {
  const history = createHistory();
  for (let i = 0; i < 105; i++) history.add(String(i));
  assert.equal(history.list().length, 100);
  assert.equal(createHistory().list().length, 0);
});

test('计时暂停与继续保留毫秒，跨越休眠时一次性完成', () => {
  const timer = new FocusTimer(10);
  timer.toggle(t);
  timer.toggle(t + 1250);
  assert.equal(timer.left, 8750);
  timer.tick(t + 5000);
  assert.equal(timer.left, 8750);
  timer.toggle(t + 6000);
  assert.equal(timer.tick(t + 14749), false);
  assert.equal(timer.tick(t + 30000), true);
  assert.equal(timer.tick(t + 31000), false);
  assert.equal(timer.seconds, 0);
  timer.toggle(t + 34000);
  assert.equal(timer.seconds, 10);
  timer.reset(300);
  assert.equal(timer.running, false);
  assert.equal(timer.seconds, 300);
});

test('应用脚本不引入旧数据源或外部服务，直接使用剪贴板与全局快捷键的代码仅在系统适配器内', () => {
  const scripts = ['main.js', 'launch.js', 'preload-island.js'];
  for (const folder of ['main', 'renderer']) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile() && /\.m?js$/.test(entry.name)) scripts.push(folder + '/' + entry.name);
    }
  }
  assert.ok(scripts.includes('main/system-actions.js'));
  for (const file of scripts) {
    const code = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(code, /43821|safeStorage|\.listen\(|autoLaunch|setLoginItemSettings|\.homedir\(|workspace\.json|Dynamic Panel|notch-todo|\.codex\/|\.claude\/|readText\(|writeText\(|localStorage|fetch\(|WebSocket\(|navigator\.clipboard|clipboard\.clear\(/, file);
    if (file !== 'main/system-actions.js') {
      assert.doesNotMatch(code, /globalShortcut|clipboard\.(?:has|read|write)\(/, file);
    }
  }
  const pkg = require('../package.json');
  assert.equal(pkg.private, true);
  assert.equal(pkg.name, 'todo-now');
  assert.equal(pkg.productName, 'ToDo Now');
  assert.equal(pkg.build.productName, pkg.productName);
  assert.equal(pkg.build.appId, 'local.todonow.preview');
});
