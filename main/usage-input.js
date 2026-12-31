'use strict';

// 只接收上游已挑选的数值投影。不接受原始事件、消息、路径或账号字段。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { privateProfile, preview } = require('./private-profile');
const { readFile, snapshot, balanceSnapshot, fields, providers, MAX_BYTES } = require('./usage');

// 本机调用方先筛出账户接口的 success、data.quota 和原采样时间。
// 明确的查询失败会撤下旧值。请求正文、身份信息、Key 额度和凭据均不属于输入协议。
function projectBalance(input, now) {
  fields(input, input?.success === true ? ['updatedAt','success','data'] : ['updatedAt','success']);
  if (typeof input.success !== 'boolean') throw Error('result');
  if (input.success) fields(input.data, ['quota']);
  const aihubmix = input.success ? {quota:input.data.quota} : {failed:true};
  const result = balanceSnapshot({updatedAt:input.updatedAt,aihubmix},now);
  if (!result.data) throw Error('expired');
  return result.data;
}

function project(id, input, now) {
  if (id === 'aihubmix') return projectBalance(input, now);
  if (id === 'provider') {
    fields(input,input?.success===true ? ['updatedAt','success','usdMicros'] : ['updatedAt','success']);
    if (typeof input.success!=='boolean') throw Error('result');
    const provider=input.success ? {usdMicros:input.usdMicros} : {failed:true};
    const result=balanceSnapshot({updatedAt:input.updatedAt,provider},now,id);
    if (!result.data) throw Error('expired');
    return result.data;
  }
  if (!providers.includes(id)) throw Error('provider');
  fields(input, ['updatedAt', 'context', 'context_tokens', 'context_window', 'estimated', 'taskState', 'rate_limits']);
  const names = ['primary','secondary'];
  const limits = Object.hasOwn(input, 'rate_limits') ? input.rate_limits : {};
  fields(limits, names);
  const tool = {};
  for (const key of ['context', 'estimated', 'taskState']) {
    if (Object.hasOwn(input, key)) tool[key] = input[key];
  }
  // 上游可只提交上下文计数与窗口大小。落盘仅保留百分比，不能推算服务额度。
  if ('context_tokens' in input || 'context_window' in input) {
    const { context_tokens: tokens, context_window: capacity } = input;
    if ('context' in input || !Number.isSafeInteger(tokens) || !Number.isSafeInteger(capacity)
        || capacity < 1 || tokens < 0 || tokens > capacity) throw Error('context');
    tool.context = tokens / capacity * 100;
  }
  names.forEach(key => {
    if (!Object.hasOwn(limits, key)) return;
    const value = limits[key];
    fields(value, ['used_percent', 'resets_at', 'window_minutes']);
    const time = value.resets_at;
    if (!Number.isSafeInteger(time) || time < 1e9 || (time >= 1e10 && time < 1e12)) throw Error('reset');
    const period = { used_percent: value.used_percent, resets_at: time < 1e10 ? time * 1000 : time };
    if ('window_minutes' in value) period.window_minutes = value.window_minutes;
    tool[key] = period;
  });
  const result = snapshot({ updatedAt: input.updatedAt, [id]: tool }, now);
  if (result.state !== 'ready') throw Error('expired');
  return result.data;
}

function publish(profile, id, input, now = Date.now()) {
  const data = project(id, input, now);
  privateProfile(profile);
  const file = path.join(profile, 'usage-' + id + '.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES)) throw Error('target');
  if (stat) {
    const previous = readFile(profile, path.basename(file), now);
    if (previous.state === 'invalid' || previous.data?.updatedAt > data.updatedAt ||
        (previous.data && !previous.data[id])) throw Error('target');
    if (['aihubmix','provider'].includes(id) && previous.data?.updatedAt===data.updatedAt &&
        JSON.stringify(previous.data[id])!==JSON.stringify(data[id])) throw Error('conflict');
  }
  const tmp = path.join(profile, '.usage-' + randomUUID());
  fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function ingest(profile, id, stream) {
  if (!providers.includes(id) && !['aihubmix','provider'].includes(id)) throw Error('provider');
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Error('size');
    chunks.push(chunk);
  }
  publish(profile, id, JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

if (require.main === module) {
  const id = process.argv[2];
  if (process.argv.length !== 3 || (!providers.includes(id) && !['aihubmix','provider'].includes(id)) || process.stdin.isTTY) {
    console.error('请先启动预览，再通过标准输入提供单份数值 JSON，参数为 codex、aihubmix 或 provider。');
    process.exitCode = 2;
  } else {
    ingest(preview, id, process.stdin)
      .catch(() => { console.error('额度写入失败，请检查隔离目录、采样时间与数值格式。'); process.exitCode = 1; });
  }
}
module.exports = { ingest, project, publish };
