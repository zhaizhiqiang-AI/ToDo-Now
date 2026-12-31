'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { LocalPlayer } = require('../renderer/local-player.mjs');
const { createHistory, restAfter } = require('../renderer/model.mjs');
const { readUsage } = require('../main/usage');
const { ingest, project, publish } = require('../main/usage-input');

function isolate() {
  const root = path.resolve(__dirname, '../.runtime');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  assert.equal(fs.realpathSync(root), root);
  return fs.mkdtempSync(path.join(root, 'check-'));
}
test('macOS 受限环境在创建运行目录与启动 GUI 之前停止', { skip: process.platform !== 'darwin' }, () => {
  const stage = isolate();
  const result = spawnSync(process.execPath, ['launch.js', '--smoke'], {
    env: { CODEX_SANDBOX: 'seatbelt', HOME:stage, TMPDIR:stage+'/' }, encoding: 'utf8'
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /启动 Electron 前停止/);
  assert.deepEqual(fs.readdirSync(stage),[]);
});

const now = 1880000000000;
const codex = { updatedAt: now, context: 21, rate_limits: {
  primary: { used_percent: 10, resets_at: now / 1000 + 120, window_minutes: 300 }
} };
test('数值入口保留两个周期的真实精度，重复读取不延长原始采样有效期', () => {
  const dir = isolate();
  publish(dir, 'codex', {...codex,rate_limits:{...codex.rate_limits,
    secondary:{used_percent:99.95,resets_at:now+86400000,window_minutes:10080}}}, now);
  const sample = readUsage(dir, now + 3000);
  assert.equal(sample.data.codex.primary.resets_at, now + 120000);
  assert.equal(sample.data.codex.secondary.window_minutes, 10080);
  assert.equal(sample.data.codex.secondary.used_percent, 99.95);
  assert.equal(sample.sources.codex.updatedAt, now);
  const later = readUsage(dir, now + 900000);
  assert.equal(later.data, undefined);
  assert.equal(later.sources.codex.state, 'expired');
  assert.equal(readUsage(dir, now + 902000).state, 'expired');
});
test('单独输入与整份快照按时间择新，禁止回写旧采样', () => {
  const dir = isolate();
  fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify(project('codex', codex, now)));
  const updated = { ...codex, context: 53, updatedAt: now + 1 };
  publish(dir, 'codex', updated, now + 5);
  assert.throws(() => publish(dir, 'codex', codex, now + 5));
  assert.equal(readUsage(dir, now + 5).data.codex.context, 53);
  assert.equal(readUsage(dir, now + 5).sources.codex.kind, 'single');
  fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify(project('codex', { ...codex, updatedAt: now + 4 }, now + 5)));
  assert.equal(readUsage(dir, now + 5).data.codex.context, 21);
  assert.equal(readUsage(dir, now + 5).sources.codex.kind, 'combined');
  fs.writeFileSync(path.join(dir, 'usage-codex.json'), '{');
  const fallback = readUsage(dir, now + 5);
  assert.equal(fallback.sources.codex.alternateInvalid, true);
  assert.equal(fallback.sources.codex.kind, 'combined');
  assert.equal(fallback.data.codex.context, 21);
});
test('限制输入字段、大小、目标目录、文件类型，不接受原始事件', async () => {
  const dir = isolate();
  for (const bad of [{ ...codex, message: 'test' }, { ...codex, context: null },
    { ...codex, rate_limits: { primary: { ...codex.rate_limits.primary, extra: 1 } } },
    { ...codex, updatedAt: now - 900000 }, { ...codex, updatedAt: now + 1 }]) {
    assert.throws(() => project('codex', bad, now));
  }
  assert.throws(() => publish(dir, '../example', codex, now));
  assert.throws(() => publish(path.dirname(dir), 'codex', codex, now));
  await assert.rejects(ingest(dir, 'codex', Readable.from([Buffer.alloc(4097)])));
  const file = path.join(dir, 'usage-codex.json');
  fs.symlinkSync('missing', file);
  assert.throws(() => publish(dir, 'codex', codex, now));
  assert.ok(fs.lstatSync(file).isSymbolicLink());
});
test('标准输入分块合并只写数值，输出文件仅限本用户读取', async () => {
  const dir = isolate();
  const json = Buffer.from(JSON.stringify({ ...codex, updatedAt: Date.now() }));
  await ingest(dir, 'codex', Readable.from([json.subarray(0, 5), json.subarray(5)]));
  assert.equal(readUsage(dir).data.codex.context, 21);
  assert.equal(fs.statSync(path.join(dir, 'usage-codex.json')).mode & 0o077, 0);
});
test('批量清除保留多行文本收藏', () => {
  const history = createHistory();
  history.star(history.add('A\nB'));
  history.add('C');
  history.clearUnstarred();
  assert.deepEqual(history.list().map(x => x.text), ['A\nB']);
});
test('自动休息从原截止时间校准，第四轮长休息，休眠期间不补跑', () => {
  assert.deepEqual(restAfter(1, now, now + 1250), { duration: 300, remainingMs: 298750 });
  assert.deepEqual(restAfter(4, now, now + 600000), { duration: 900, remainingMs: 300000 });
  assert.equal(restAfter(5, now, now + 600000).remainingMs, 0);
});

function setupPlayer() {
  const context = { currentTime: 0, resume: async () => {}, decodeAudioData: async () => ({ duration: 80 }),
    createBufferSource() { return { connect() {}, disconnect() {}, start(when, offset) { this.offset = offset; }, stop() {} }; } };
  const player = new LocalPlayer(() => context, () => {});
  const files = ['track1.wav', 'track2.wav'].map(name => ({ name, size: 10, arrayBuffer: async () => new ArrayBuffer(10) }));
  return { player, files, context };
}
test('无选择不播放，按音频时钟暂停、拖动、循环切歌、清空', async () => {
  const { player, files, context } = setupPlayer();
  await player.play();
  assert.equal(player.state, 'empty');
  assert.equal(player.select(files), true);
  await player.play();
  context.currentTime = 4.25;
  player.pause();
  context.currentTime = 55;
  assert.equal(player.position, 4.25);
  await player.play();
  assert.equal(player.node.offset, 4.25);
  await player.seek(.5);
  assert.equal(player.node.offset, 40);
  await player.move(-1);
  assert.equal(player.index, 1);
  player.node.onended();
  assert.equal(player.state, 'ended');
  player.clear();
  assert.equal(player.buffer, null);
  assert.equal(player.file, undefined);
});
test('快速切歌和清空使旧解码失效，不恢复旧曲或误报错误', async () => {
  const { player, files } = setupPlayer();
  let resolve;
  files[0].arrayBuffer = () => new Promise(done => { resolve = done; });
  player.select(files);
  const first = player.play();
  await Promise.resolve();
  await player.move(1);
  const node = player.node;
  resolve(new ArrayBuffer(1));
  await first;
  assert.equal(player.node, node);
  assert.equal(player.index, 1);
  const previous = player.move(-1);
  await Promise.resolve();
  player.clear();
  resolve(new ArrayBuffer(1));
  await previous;
  assert.equal(player.state, 'empty');
  assert.equal(player.node, null);
});
test('解码失败可换歌，拒绝空文件和过大队列', async () => {
  const { player, files, context } = setupPlayer();
  assert.equal(player.select([{ size: 0 }]), false);
  assert.equal(player.select(Array(33).fill(files[0])), false);
  assert.equal(player.select([{ size: 32 * 1024 * 1024 + 1 }]), false);
  context.decodeAudioData = async () => { throw Error('decode'); };
  player.select(files);
  await player.play();
  assert.equal(player.state, 'error');
  await player.move(1);
  assert.equal(player.state, 'ready');
});

test('未接入和过期分开显示，单独输入损坏时使用有效整份快照', () => {
  const dir = isolate();
  assert.equal(readUsage(dir,now).sources.codex.state,'missing');
  fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify(project('codex', codex, now)));
  const expired = readUsage(dir, now + 900000);
  assert.equal(expired.sources.codex.state, 'expired');
  fs.writeFileSync(path.join(dir, 'usage-codex.json'), '{');
  const partial = readUsage(dir, now);
  assert.equal(partial.sources.codex.alternateInvalid,true);
  assert.equal(partial.data.codex.context, 21);
});
