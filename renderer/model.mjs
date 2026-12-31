import './clipboard-store.js';
import { normalizeQuotaWindow, parseCodexSession } from './agent-usage.mjs';

export const SCENARIOS = ['正常', '将用尽', '已用尽', '待更新'];
const { trimHistory, reconcileFavorites } = globalThis.NotchClipboardStore;

// 仅用本地样例演示 Codex。切回正常时开始新的演示周期。
export function demoTools(stage, start) {
  const short = start + 75 * 60000;
  const week = start + 2 * 86400000;
  const sample = { type: 'event_msg', payload: {
    type: 'token_count',
    info: { last_token_usage: { total_tokens: 84000 }, model_context_window: 400000 },
    rate_limits: {
      primary: { used_percent: [36, 93, 100, 100][stage], window_minutes: 300,
        resets_at: (stage === 3 ? start - 100 : short) / 1000 },
      secondary: { used_percent: 24, window_minutes: 10080, resets_at: week / 1000 },
    }
  }};
  const codex = parseCodexSession(JSON.stringify(sample), { nowMs: start });
  return [{ id: 'codex', name: 'Codex', quota: codex.quota, context: codex.contextPercent }];
}

export function localTools(data, now) {
  const source = data?.codex;
  const task = ['', '运行中', '等待确认', '已完成', '失败'][source?.taskState] || '';
  return [{ id:'codex', name:'Codex', task, context: source?.context ?? null, estimated: source?.estimated === 1,
    quota: source?.primary || source?.secondary ? {
      primary: normalizeQuotaWindow(source.primary, now),
      secondary: normalizeQuotaWindow(source.secondary, now)
    } : null }];
}

// 轮询间隔内也可能越过有效期或周期重置点。仅重算现有数值，不推测恢复。
export function liveSample(result, now) {
  if (result.display?.codex === false)
    return { sources:{}, tools:[], state:'missing', withQuota:0, nextChange:Infinity, feedStates:{} };
  let source = result.sources?.codex;
  let data;
  let nextChange = Infinity;
  if (result.data?.codex && source?.state === 'ready') {
    if (source.updatedAt > now || !Number.isFinite(source.expiresAt) || source.expiresAt <= now) {
      source = { state: source.updatedAt > now ? 'invalid' : 'expired' };
    } else {
      data = result.data;
      nextChange = source.expiresAt;
      for (const key of ['primary', 'secondary']) {
        const reset = data.codex[key]?.resets_at;
        if (reset > now) nextChange = Math.min(nextChange, reset);
      }
    }
  }
  const sources = source ? {codex:source} : {};
  const tools = localTools(data, now);
  const state = data ? 'ready' : source?.state === 'expired' ? 'expired'
    : source?.state === 'invalid' || result.state === 'invalid' ? 'invalid' : 'missing';
  const withQuota = limitingPeriod(tools[0],now) ? 1 : 0;
  const feed = result.feeds?.codex;
  const feedStates = {codex:feedStatus(feed, source, tools[0], now)};
  if (feed?.enabled && feed.expiresAt > now) nextChange = Math.min(nextChange, feed.expiresAt);
  return { sources, tools, state, withQuota, nextChange, feedStates };
}

export function remaining(window, now) {
  if (!window || window.stale || window.resetsAt <= now) return null;
  return 100 - window.usedPercent;
}

export function remainingText(value) {
  if (value === null) return '—';
  if (value > 0 && value < 1) return '<1%';
  return Math.floor(value) + '%';
}

export function tightest(tool, now) {
  const values = ['primary', 'secondary'].map(key => remaining(tool.quota?.[key], now));
  if (values.includes(0)) return 0;
  return values.includes(null) ? null : Math.min(...values);
}
// 官方读取可能只返回一个周期。仅有一条有效数据时，标明它是单周期读数。
export function accountRemainder(tool,now) {
  const values=[tool.quota?.primary,tool.quota?.secondary].map(row=>remaining(row,now)).filter(n=>n!==null);
  return {left:values.length?Math.min(...values):null,single:values.length===1};
}

// 倒计时跟随刘海显示的那个周期。余量相同时优先展示先重置的一项。
export function limitingPeriod(tool,now) {
  const valid=[tool.quota?.primary,tool.quota?.secondary].filter(row=>remaining(row,now)!==null);
  return valid.sort((a,b)=>b.usedPercent-a.usedPercent || a.resetsAt-b.resetsAt)[0] ?? null;
}

// 用真实截止时间重算，休眠或页面计时器延迟不会积累偏差。
export function resetCountdown(at,now) {
  if (!Number.isFinite(at) || !Number.isFinite(now) || at<=now) return null;
  const seconds=Math.ceil((at-now)/1000);
  if (seconds<3600) {
    const text=(seconds>=60?Math.floor(seconds/60)+'分':'')+(seconds%60)+'秒';
    return text+'后重置';
  }
  const minutes=Math.ceil(seconds/60);
  const d=Math.floor(minutes/1440), h=Math.floor(minutes/60)%24, m=minutes%60;
  const hours=(d?d+'天':'')+(h?h+'时':'');
  const text=hours+(m?m+'分':'');
  return text+'后重置';
}

function detailState(tool) {
  return tool.context != null ? 'context' : tool.task ? 'task' : 'invalid';
}

// 输入本身仍在有效期内，可能只含上下文、任务状态，或所有额度周期均已重置。
export function localQuotaGap(sample) {
  if (sample.state !== 'ready' || sample.withQuota || sample.sources.codex?.kind === 'account') return null;
  const [tool] = sample.tools;
  const state = tool.quota ? 'reset' : detailState(tool);
  const text = {
    reset: sample.sources.codex?.kind === 'feed' ? '周期已重置 · 等待新上报' : '周期已重置 · 等待新快照',
    context: tool.task ? '上下文和任务状态 · 查看来源' : '仅收到上下文 · 查看来源',
    task: '仅收到任务状态 · 查看来源',
    invalid: '数据无效 · 查看来源'
  }[state];
  return { state, text };
}

// 开启接收、收到上报和额度可用是三件事。文件更新时也要说明采用了哪份数据。
export function feedStatus(feed, source, tool, now) {
  const state = feed?.state || 'off';
  if (!feed?.enabled) return ['failed','interrupted'].includes(state) ? state : 'off';
  if (state !== 'ready') return state;
  if (!(feed.expiresAt > now)) return 'expired';
  if (source?.state !== 'ready') return source?.state === 'expired' ? 'expired' : 'invalid';
  if (source.kind !== 'feed') return 'file';
  if (!tool.quota) return detailState(tool);
  const periods = [tool.quota.primary, tool.quota.secondary];
  return periods.some(period => remaining(period, now) !== null) ? 'ready' : 'reset';
}

export function periodLabel(minutes) {
  if (!minutes) return '周期未知';
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天';
  return minutes % 60 === 0 ? minutes / 60 + ' 小时' : minutes + ' 分钟';
}

function alertBand(left, preference = 20) {
  if (left === null || preference === -1) return null;
  if (left === 0) return 0;
  if (preference === 'both') return left <= 5 ? 5 : left <= 20 ? 20 : null;
  return left <= preference ? preference : null;
}

// 同一长度和重置点的两项一旦同时出现，就保留各自的位置和档位到本轮结束。
// 在此之前，单个周期可以换位置。排队消息共享这条位置记录，避免换位后认错周期。
export function quotaAlerts() {
  const seen = new Map();
  return (tools, now, preferences = {}) => {
    for (const [key, alert] of seen) {
      if (alert.reset <= now) seen.delete(key);
    }
    const events = [];
    for (const tool of tools) {
      if (tool.id!=='codex') continue;
      for (const key of ['primary', 'secondary']) {
        const period = tool.quota?.[key];
        const left = remaining(period, now);
        if (left === null) continue;
        const minutes = period.windowMinutes ?? null;
        const id = [tool.id, minutes, period.resetsAt].join('/');
        const group = seen.get(id) || { reset: period.resetsAt, split: !minutes };
        const opposite = key === 'primary' ? 'secondary' : 'primary';
        const other = tool.quota[opposite];
        if (other && other.windowMinutes === minutes && other.resetsAt === group.reset) group.split = true;
        if (!group.split && group[opposite]) {
          group[key] = group[opposite];
          delete group[opposite];
        }
        seen.set(id, group);
        const entry = group[key] ??= { position: { minutes, key } };
        entry.position.key = key;
        const band = alertBand(left, preferences[tool.id]);
        if (band === null || (entry.band !== undefined && entry.band <= band)) continue;
        entry.band = band;
        const cycle = group.split ? key : minutes;
        const level = left === 0 ? 'empty' : 'low';
        events.push({ id: tool.id, provider: tool.name, cycle, position: entry.position, reset: group.reset, band,
          period: periodLabel(period.windowMinutes), left, level });
      }
    }
    return events;
  };
}

export function balanceText(quota, generic=false) {
  if (!Number.isSafeInteger(quota) || quota < 0) return '—';
  // AIHubMix 每单位为 2 微美元，通用快照每单位为 1 微美元。
  const unitsPerDollar=generic ? 1000000 : 500000;
  const cents = String((quota % unitsPerDollar)*(generic?1:2)).padStart(6,'0').replace(/0+$/,'').padEnd(2,'0');
  return '$' + Math.floor(quota/unitsPerDollar).toLocaleString('en-US') + '.' + cents;
}
export function accountText(value) {
  return value.provider==='provider' ? balanceText(value.usdMicros,true) : balanceText(value.quota);
}
// 刘海空间有限，金额朝下截取，详情保留服务商给出的全部精度。
export function compactBalance(value) {
  if (value?.state!=='ready' || accountText(value)==='—') return '—';
  const generic=value.provider==='provider';
  const units=generic ? value.usdMicros : value.quota;
  const perDollar=generic ? 1000000 : 500000;
  const cents=Math.floor(units/(perDollar/100));
  if (units>0 && !cents) return '<$0.01';
  if (cents<100000) return '$'+Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0');
  const [size,suffix]=cents>=1e11 ? [1e11,'B'] : cents>=1e8 ? [1e8,'M'] : [1e5,'K'];
  const tenths=Math.floor(cents/(size/10));
  return '$'+(tenths/10)+suffix;
}
export function balanceAt(value,now) {
  if (!value || value.state === 'off') return {state:'off'};
  const source=value.online ? {online:true} : value.provider==='provider' ? {provider:'provider'} : {};
  if (value.updatedAt > now || value.checkedAt > now) return {...source,state:'invalid'};
  if (value.expiresAt <= now) return {...source,state:'expired',updatedAt:value.updatedAt,checkedAt:value.checkedAt};
  if (value.state==='ready' && (!(value.expiresAt>now) || accountText(value)==='—')) return {...source,state:'invalid'};
  return value;
}
export function balanceBand(value,now,preference) {
  const sample=balanceAt(value,now);
  if (sample.state!=='ready' || preference===-1) return null;
  const generic=sample.provider==='provider';
  const unitsPerDollar=generic ? 1000000 : 500000;
  const units=generic ? sample.usdMicros : sample.quota;
  if (units===0) return 0;
  if (units<unitsPerDollar) return 1;
  if (units<5*unitsPerDollar && preference==='both') return 5;
  return null;
}
export function balanceAlerts() {
  let last=null,provider;
  return (value,now,preference)=>{
    const sample=balanceAt(value,now);
    const id=sample.provider==='provider' ? 'provider' : 'aihubmix';
    if (sample.state==='off' || provider!==id) last=null;
    provider=id;
    if (sample.state!=='ready') return [];
    const band=balanceBand(sample,now,preference);
    const notify=band!==null && (last===null || band<last);
    last=band;
    return notify ? [{id,band}] : [];
  };
}

// 只按提供方合并文案，不平均不同服务的百分比。等待期间只保留仍有效的档位。
export function currentNotices(events, tools, now, preferences, balance) {
  const current = new Map();
  for (const event of events) {
    if (event.id === 'aihubmix' || event.id==='provider') {
      if ((balance?.provider || 'aihubmix')===event.id &&
          balanceBand(balance,now,preferences[event.id])===event.band) current.set(event.id,event);
      continue;
    }
    if (event.id!=='codex') continue;
    const tool = tools.find(item => item.id === event.id);
    if (!tool?.quota) continue;
    for (const key of ['primary', 'secondary']) {
      const period = tool.quota[key];
      if (period?.resetsAt !== event.reset) continue;
      if (event.position) {
        if (event.position.key !== key || event.position.minutes !== (period.windowMinutes ?? null)) continue;
      } else if (typeof event.cycle === 'number' ? period.windowMinutes !== event.cycle : key !== event.cycle) continue;
      const left = remaining(period, now);
      if (alertBand(left, preferences[event.id]) === null) continue;
      if ((left === 0) !== (event.level === 'empty')) continue;
      current.set([event.id, key, event.reset].join('/'), { ...event, left });
    }
  }
  return [...current.values()].sort((a, b) => (a.left ?? Infinity) - (b.left ?? Infinity));
}

export function quotaMessage(events) {
  const groups = new Map();
  for (const item of events) {
    if (!['codex','aihubmix','provider'].includes(item.id)) continue;
    if (!groups.has(item.id)) groups.set(item.id, []);
    groups.get(item.id).push(item);
  }
  return [...groups.values()].map(group => {
    if (['aihubmix','provider'].includes(group[0].id)) {
      const title=group[0].id==='aihubmix'?'AIHubMix':'服务商';
      return title+(group[0].band===0 ? ' 余额为零' : ' 余额低于 $'+group[0].band);
    }
    const worst = group.reduce((a, b) => a.left <= b.left ? a : b);
    const label = groups.size === 1 ? ' ' + worst.period : '';
    const suffix = group.length > 1 ? ' 等 ' + group.length + ' 项' : '';
    return worst.provider + label + (worst.left ? ' 仅剩 ' + remainingText(worst.left) : ' 已用尽') + suffix;
  }).join('  ·  ');
}

// 沿用 NotchTodo 的去重和收藏保留规则。文本和图片都只保留在当前窗口内存中。
export function clipKind(row) {
  if (row.png) return 'image';
  if (/^https?:\/\/[^\s]+$/i.test(row.text.trim())) {
    try { new URL(row.text.trim()); return 'link'; } catch { /* 作为普通文本保存 */ }
  }
  return 'text';
}

export function createHistory(limit = 100, imageBudget = 12 * 1024 * 1024) {
  let rows = [], stars = [], nextId = 1;
  function trim() {
    rows = trimHistory(rows, stars, limit).kept;
    stars = reconcileFavorites(rows, stars);
  }
  function bytesUsed() {
    return rows.reduce((sum, row) => sum + (row.png?.length || 0), 0);
  }
  function same(row, other) {
    if (!row.png) return !other.png && row.text === other.text;
    return row.png.length === other.png?.length && row.png.every((byte, i) => byte === other.png[i]);
  }
  function put(value, keepId = false) {
    const old = rows.find(row => same(row, value));
    if (!old && value.png && bytesUsed() + value.png.length > imageBudget) return null;
    const row = { id: keepId && old ? old.id : nextId++, ...value };
    if (old) {
      rows = rows.filter(item => item.id !== old.id);
      stars = stars.map(id => id === old.id ? row.id : id);
    }
    rows.unshift(row);
    trim();
    return row.id;
  }
  return {
    add(text, keepId = false) {
      if (typeof text !== 'string' || !text.trim() || text.length > 4096 || text.includes('\0')) return null;
      return put({ text }, keepId);
    },
    addImage({ png, thumbnail, width, height }, keepId = false) {
      if (!(png instanceof Uint8Array) || !png.length || png.length > 2 * 1024 * 1024 ||
          ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 2048) ||
          typeof thumbnail !== 'string' || !thumbnail.startsWith('data:image/png;base64,')) return null;
      return put({ png, thumbnail, text: '图片 · ' + width + ' × ' + height }, keepId);
    },
    list(onlyStarred = false, query = '', kind = 'all') {
      const match = query.trim().toLowerCase();
      return rows.map(row => ({ ...row, starred: stars.includes(row.id) }))
        .filter(row => (!onlyStarred || row.starred) && row.text.toLowerCase().includes(match) &&
          (kind === 'all' || clipKind(row) === kind));
    },
    moveFirst(id) {
      const index = rows.findIndex(row => row.id === id);
      if (index > 0) rows.unshift(...rows.splice(index, 1));
    },
    star(id) {
      stars = stars.includes(id) ? stars.filter(item => item !== id) : [...stars, id];
      trim();
    },
    clearUnstarred() {
      rows = rows.filter(row => stars.includes(row.id));
    },
    clearStarred() {
      rows = rows.filter(row => !stars.includes(row.id));
      stars = [];
    },
    remove(id) {
      const index = rows.findIndex(row => row.id === id);
      if (index < 0) return null;
      const starred = stars.includes(id);
      const [removed] = rows.splice(index, 1);
      trim();
      return () => {
        if (rows.some(row => same(row, removed)) || bytesUsed() + (removed.png?.length || 0) > imageBudget) return false;
        if (!starred && rows.length - stars.length >= limit) return false;
        rows.splice(index, 0, removed);
        if (starred) stars.push(id);
        return true;
      };
    }
  };
}

// 由结束时间推算剩余时长。休眠或渲染延迟不会使倒计时逐秒漂移。
export class FocusTimer {
  constructor(seconds = 1500) { this.reset(seconds); }
  reset(seconds = this.duration) {
    if (!Number.isInteger(seconds) || seconds <= 0) throw Error('无效时长');
    this.duration = seconds;
    this.left = seconds * 1000;
    this.end = null;
  }
  get running() { return this.end !== null; }
  get seconds() { return Math.ceil(this.left / 1000); }
  tick(now) {
    if (!this.running) return false;
    this.left = Math.max(0, Math.min(this.duration * 1000, this.end - now));
    if (this.left > 0) return false;
    this.end = null;
    return true;
  }
  toggle(now) {
    if (this.running) {
      const finished = this.tick(now);
      this.end = null;
      return finished;
    }
    if (!this.left) this.reset();
    this.end = now + this.left;
    return false;
  }
}


// 从原截止时间起算休息。若休眠跨过整个休息段，只结束一次，不补跑专注轮次。
export function restAfter(rounds, deadline, now) {
  const duration = rounds % 4 === 0 ? 900 : 300;
  const remainingMs = Math.max(0, Math.min(duration * 1000, deadline + duration * 1000 - now));
  return { duration, remainingMs };
}

export function customDuration(value) {
  if (typeof value !== 'string') return null;
  const parts = /^([0-9]{1,2})(?:[:：]([0-5][0-9]))?$/.exec(value);
  if (!parts) return null;
  const seconds = Number(parts[1]) * 60 + Number(parts[2] || 0);
  return seconds >= 1 && seconds <= 3600 ? seconds : null;
}
