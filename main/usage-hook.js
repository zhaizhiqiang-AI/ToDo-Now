'use strict';

// 可选的单事件入口。不会注册到任何命令行工具，不访问工具目录。
// 只有用户单独配置上游并在窗口启用接收后，才消费本次标准输入。
const { preview } = require('./private-profile');
const { project } = require('./usage-input');
const { providers } = require('./usage');
const { openWriter } = require('./usage-pipe');
const LIMIT = 64 * 1024;
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('shape');
  return value;
}
function stamp(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return Date.parse(value);
  throw Error('time');
}

// App Server 的实时通知没有必填采样时间。只接受由上游单独转交的更新，
// 不把请求、通用 RPC 响应、其他额度桶或整个会话流当成 Codex 额度。
function codexUpdate(event, now) {
  if (event.method !== 'account/rateLimits/updated' ||
      ['id','result','error','type','payload'].some(key => Object.hasOwn(event,key)) ||
      (Object.hasOwn(event,'jsonrpc') && event.jsonrpc !== '2.0')) throw Error('notification');
  const bucket = record(record(event.params).rateLimits);
  if (bucket.limitId !== 'codex') throw Error('bucket');
  const updatedAt = Object.hasOwn(event, 'timestamp') ? stamp(event.timestamp) : now;
  const rate_limits = {};
  for (const key of ['primary','secondary']) {
    if (bucket[key] == null) continue;
    const {usedPercent, resetsAt, windowDurationMins} = record(bucket[key]);
    if (!Number.isSafeInteger(resetsAt) || resetsAt < 1e9 || resetsAt >= 1e10 ||
        !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) throw Error('quota');
    if (resetsAt * 1000 <= now) continue;
    const period = { used_percent: usedPercent, resets_at: resetsAt };
    if (windowDurationMins != null) period.window_minutes = windowDurationMins;
    rate_limits[key] = period;
  }
  return project('codex', {updatedAt,rate_limits}, now);
}

function mapEvent(id, event, now) {
  if (id !== 'codex') throw Error('provider');
  record(event);
  if (Object.hasOwn(event,'method')) return codexUpdate(event, now);
  if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') throw Error('event');
  const sample = {};
  sample.updatedAt = stamp(event.timestamp);
  const payload = record(event.payload);
  const info = payload.info == null ? {} : record(payload.info);
  const last = info.last_token_usage == null ? {} : record(info.last_token_usage);
  let count = last.total_tokens;
  if (count == null && last.input_tokens != null && last.output_tokens != null) {
    if (![last.input_tokens, last.output_tokens].every(x => Number.isSafeInteger(x) && x >= 0)) throw Error('count');
    count = last.input_tokens + last.output_tokens;
  }
  if (count != null && info.model_context_window != null) {
    sample.context_tokens = count;
    sample.context_window = info.model_context_window;
    sample.estimated = 1;
  }
  const limits = payload.rate_limits;
  if (limits?.limit_id != null && limits.limit_id !== 'codex') throw Error('bucket');
  if (limits != null) {
    record(limits);
    sample.rate_limits = {};
    for (const name of ['primary', 'secondary']) {
      if (limits[name] == null) continue;
      const row = record(limits[name]);
      const window = { used_percent: row.used_percent, resets_at: row.resets_at };
      if (row.window_minutes != null) window.window_minutes = row.window_minutes;
      sample.rate_limits[name] = window;
    }
  }
  // project 只输出校验过的百分比、周期及时间。上游额外字段不进入管道、日志或返回值。
  return project(id, sample, now);
}

async function parseInput(stream, timeout) {
  let timer;
  const read = async () => {
    let size = 0;
    const chunks = [];
    for await (const part of stream) {
      const bytes = Buffer.from(part);
      size += bytes.length;
      if (size > LIMIT) throw Error('size');
      chunks.push(bytes);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  try {
    return await Promise.race([read(), new Promise((_, reject) => {
      timer = setTimeout(() => { reject(Error('timeout')); stream.destroy?.(); }, timeout);
    })]);
  } finally { clearTimeout(timer); }
}

async function deliver(profile, id, stream, { remote = false, now = Date.now, timeout = 1000 } = {}) {
  if (!providers.includes(id) || remote || stream.isTTY) return 'inactive';
  let writer;
  try { writer = openWriter(profile, id); }
  catch (error) { return ['ENOENT', 'ENXIO'].includes(error.code) ? 'inactive' : 'unavailable'; }
  try {
    const event = await parseInput(stream, timeout);
    const projected = mapEvent(id, event, now());
    try { writer.send(projected); }
    catch { return 'unavailable'; }
    return 'delivered';
  } catch { return 'invalid'; }
  finally { writer.close(); }
}

if (require.main === module) {
  const id = process.argv[2];
  if (process.argv.length !== 3 || !providers.includes(id)) {
    console.error('仅支持 codex 的单条用量事件。');
    process.exitCode = 2;
  } else {
    deliver(preview, id, process.stdin).catch(() => 'unavailable').then(result => {
      if (result !== 'delivered' && result !== 'inactive') process.exitCode = 1;
    });
  }
}
module.exports = { deliver, mapEvent };
