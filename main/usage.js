'use strict';

const fs = require('node:fs');
const path = require('node:path');
const MAX_BYTES = 4096;
const TTL = 15 * 60000;
const providers = Object.freeze(['codex']);
// 余额快照与 Codex 额度使用独立的输入和有效期。
const balanceFile = 'usage-aihubmix.json';
const providerFile = 'usage-provider.json';
const files = new Set([balanceFile, providerFile,'usage.json', ...providers.map(id => 'usage-' + id + '.json')]);

function fields(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
      Object.keys(obj).some(key => !keys.includes(key))) throw Error('invalid');
}

function snapshot(data, now) {
  fields(data, ['updatedAt', 'codex']);
  if (!Number.isSafeInteger(data.updatedAt) || data.updatedAt <= 0 || data.updatedAt > now) throw Error('invalid');
  const tool = data.codex;
  fields(tool, ['context', 'estimated', 'taskState', 'primary', 'secondary']);
  if ('estimated' in tool && (!('context' in tool) || ![0, 1].includes(tool.estimated))) throw Error('invalid');
  if ('taskState' in tool && ![1, 2, 3, 4].includes(tool.taskState)) throw Error('invalid');
  if ('context' in tool && !(Number.isFinite(tool.context) && tool.context >= 0 && tool.context <= 100))
    throw Error('invalid');
  if (!tool.primary && !tool.secondary && !('context' in tool) && !('taskState' in tool)) throw Error('invalid');
  for (const key of ['primary', 'secondary']) {
    if (!(key in tool)) continue;
    const period = tool[key];
    fields(period, ['used_percent', 'resets_at', 'window_minutes']);
    if (!Number.isFinite(period.used_percent) || period.used_percent < 0 || period.used_percent > 100 ||
        !Number.isSafeInteger(period.resets_at) || period.resets_at < 1e12 || period.resets_at > 8640000000000000 ||
        ('window_minutes' in period && (!Number.isInteger(period.window_minutes) ||
           period.window_minutes < 1 || period.window_minutes > 525600)))
      throw Error('invalid');
  }
  return now - data.updatedAt >= TTL ?
    { state: 'expired', expired: ['codex'] } : { state: 'ready', data };
}

function balanceSnapshot(data, now, id='aihubmix') {
  if (!['aihubmix','provider'].includes(id)) throw Error('provider');
  fields(data, ['updatedAt',id]);
  const updatedAt=data.updatedAt, account=data[id];
  const key=id==='provider' ? 'usdMicros' : 'quota';
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 1e12 || updatedAt > now) throw Error('time');
  if (account?.failed === true) fields(account, ['failed']);
  else {
    fields(account, [key]);
    if (!Number.isSafeInteger(account[key]) || account[key] < 0) throw Error('quota');
  }
  if (now - updatedAt >= TTL) return {state:'expired',updatedAt};
  return {state:'ready',data};
}

// 只打开启动器指定的独立目录中的固定文件。拒绝链接、设备、管道和超长输入。
function readFile(profile, name, now) {
  let fd;
  try {
    if (!files.has(name) || fs.realpathSync(profile) !== profile) return { state: 'invalid' };
    const file = path.join(profile, name);
    const before = fs.lstatSync(file);
    if (!before.isFile()) return { state: 'invalid' };
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES ||
        before.dev !== stat.dev || before.ino !== stat.ino) return { state: 'invalid' };
    const account=name===balanceFile || name===providerFile;
    if (account && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600))
      return {state:'invalid'};
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (count !== stat.size) return { state: 'invalid' };
    const data = JSON.parse(bytes.toString('utf8', 0, count));
    if (account) return balanceSnapshot(data,now,name===providerFile?'provider':'aihubmix');
    if (name==='usage.json') {
      // 仅兼容旧合并文件的外层键，不访问已停用来源的值。独立文件和实时输入仍严格校验。
      fields(data,['updatedAt','codex','claude']);
      if (!Object.hasOwn(data,'codex') && Object.hasOwn(data,'claude')) return {state:'missing'};
      return snapshot({updatedAt:data.updatedAt,codex:data.codex},now);
    }
    return snapshot(data,now);
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'missing' : 'invalid' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// 复用现有三秒刷新，无额外计时器。只在主进程确认开启后读这个文件。
function createBalanceSource(profile, changed, read = readFile) {
  let enabled = false, closed = false, previous = null;
  let id='aihubmix';
  function stop() {
    previous = null;
    if (enabled) { enabled = false; if (!closed) changed(); }
  }
  function sample(now) {
    if (!enabled) return {state:'off'};
    const generic=id==='provider';
    const result = read(profile, generic?providerFile:balanceFile, now);
    const info = {checkedAt:now,...(generic && {provider:'provider'})};
    if (result.state !== 'ready') return {...info,state:result.state,updatedAt:result.updatedAt};
    const {updatedAt} = result.data;
    const key=generic?'usdMicros':'quota';
    const account=result.data[id];
    if (previous && (updatedAt < previous.updatedAt ||
        (updatedAt === previous.updatedAt && account[key] !== previous[id][key]))) {
      return {...info,state:'invalid'};
    }
    previous = result.data;
    return {...info,updatedAt,expiresAt:updatedAt+TTL,
      ...(account.failed ? {state:'failed'} : {state:'ready',[key]:account[key]})};
  }
  return {
    start(source='aihubmix') {
      if (!closed && !enabled && ['aihubmix','provider'].includes(source)) { id=source; enabled=true; changed(); }
    },
    get enabled() { return enabled; },
    stop, sample, dispose() { closed=true; stop(); }
  };
}
function noData(states) {
  return { state: states.includes('invalid') ? 'invalid' : states.includes('expired') ? 'expired' : 'missing' };
}

// 隐藏时不访问快照。在线查询期间或失败后都不回填旧值，主动停止后才重新择新。
function readUsage(profile, now = Date.now(), feeds, display, codexAccount) {
  const output = {state:'missing',sources:{},...(feeds && {feeds:{}})};
  if (display?.codex===false) return output;
  if (codexAccount && codexAccount.state!=='off') {
    const {state,updatedAt,expiresAt}=codexAccount;
    if (state==='ready' && codexAccount.data?.codex && updatedAt<=now && expiresAt>now) {
      output.state='ready';
      output.data={updatedAt,codex:codexAccount.data.codex};
      output.sources.codex={state:'ready',kind:'account',updatedAt,expiresAt};
    } else {
      output.state=state==='expired' || state==='ready' ? 'expired' : 'missing';
      output.sources.codex={kind:'account',state:output.state};
    }
    return output;
  }
  const feed = feeds?.codex;
  if (feed) {
    output.feeds.codex = {enabled:feed.enabled,state:feed.state};
    if (feed.data) output.feeds.codex.expiresAt = feed.data.updatedAt + TTL;
  }
  const single = readFile(profile, 'usage-codex.json', now);
  const base = readFile(profile, 'usage.json', now);
  const best = [feed?.enabled && feed.data,single.data,base.data].filter(row=>row?.codex)
    .sort((a,b)=>b.updatedAt-a.updatedAt)[0];
  if (best) {
    output.state='ready';
    output.data={updatedAt:best.updatedAt,codex:best.codex};
    output.sources.codex={
      state:'ready',updatedAt:best.updatedAt,expiresAt:best.updatedAt+TTL,
      kind:best===feed?.data ? 'feed' : best===single.data ? 'single' : 'combined',
      alternateInvalid:[single,base,feed].some(source=>source?.state==='invalid')
    };
  } else {
    output.sources.codex=noData([single.state,base.state,feed?.state]);
    output.state=output.sources.codex.state;
  }
  return output;
}

// 只展示来自当前应用的固定入口，不查找上游配置或运行任何命令。
function localUsageCommands(root, manifest) {
  try {
    if (!path.isAbsolute(root) || path.resolve(root)!==root || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(root)) return null;
    const bundled=Object.hasOwn(manifest,'usageCLI');
    if (bundled && (manifest.usageCLI!=='todo-now-usage' || !root.endsWith('/Contents/Resources/app'))) return null;
    const file=bundled ? path.resolve(root,'../../MacOS/todo-now-usage') : path.join(root,'main/usage-hook.js');
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink!==1 || (stat.mode & 0o6022) || fs.realpathSync(file)!==file) return null;
    fs.accessSync(file,bundled ? fs.constants.X_OK : fs.constants.R_OK);
    const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
    const prefix=bundled ? quote(file)+' hook ' : 'node '+quote(file)+' ';
    return {codex:prefix+'codex'};
  } catch { return null; }
}

module.exports = { readFile, readUsage, snapshot, fields, providers, MAX_BYTES, localUsageCommands,
  balanceSnapshot,createBalanceSource };
