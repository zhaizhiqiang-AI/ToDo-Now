'use strict';

const { providers, snapshot } = require('./usage');
const { openReader, MAX_FRAME } = require('./usage-pipe');

// 每个来源分别持有端点和最近一次采样。所有生命周期事件共用显式停用路径。
function createUsageFeed({ profile, changed, now = Date.now, open = openReader,
  interval = 750, schedule = setInterval, cancel = clearInterval }) {
  const active = new Map();
  const reasons = { codex: 'off' };
  let disposed = false;

  function close(id, reason) {
    const slot = active.get(id);
    if (slot) {
      active.delete(id);
      cancel(slot.timer);
      slot.partial = '';
      slot.data = null;
      try { slot.pipe.close(); } catch { reason = 'failed'; }
    }
    reasons[id] = reason;
  }
  function publish() {
    if (disposed) return;
    try { changed(); } catch { dispose(); }
  }
  function poll(slot) {
    const { id } = slot;
    if (active.get(id) !== slot) return;
    try {
      const chunk = slot.pipe.read();
      if (!chunk) {
        if (slot.partial && ++slot.empty >= 2) throw Error('truncated');
        return;
      }
      slot.empty = 0;
      const lines = (slot.partial + chunk).split('\n');
      slot.partial = lines.pop();
      if (slot.partial.length >= MAX_FRAME) throw Error('overflow');
      let updated = false;
      for (const line of lines) {
        if (!line || line.length >= MAX_FRAME) throw Error('overflow');
        const raw = JSON.parse(line);
        const sample = snapshot(raw, now());
        if (!Object.hasOwn(raw, id) || Object.keys(raw).length !== 2 || 'taskState' in raw[id]) throw Error('shape');
        // 旧事件不覆盖新值，也不能把接收时间当作新的采样时间。
        if (raw.updatedAt <= slot.last) continue;
        slot.last = raw.updatedAt;
        slot.data = sample.data || null;
        reasons[id] = sample.state;
        updated = true;
      }
      if (updated) publish();
    } catch {
      close(id, 'failed');
      publish();
    }
  }
  function select(id, enable) {
    if (disposed || !providers.includes(id) || typeof enable !== 'boolean') return;
    if (!enable) close(id, 'off');
    else if (!active.has(id)) {
      try {
        const slot = { id, pipe: open(profile, id), last: 0, data: null, empty: 0, partial: '' };
        active.set(id, slot);
        reasons[id] = 'waiting';
        slot.timer = schedule(() => poll(slot), interval);
      } catch { close(id, 'failed'); }
    }
    publish();
  }
  function stop(reason = 'off') {
    if (!active.size) return;
    for (const id of active.keys()) close(id, reason === 'interrupted' ? 'interrupted' : 'off');
    publish();
  }
  function dispose() { disposed = true; stop(); }
  function samples(at = now()) {
    const result = {};
    for (const id of providers) {
      const slot = active.get(id);
      if (slot?.data) {
        try {
          const checked = snapshot(slot.data, at);
          if (checked.state === 'expired') {
            slot.data = null;
            reasons[id] = 'expired';
          }
        } catch {
          slot.data = null;
          reasons[id] = 'invalid';
        }
      }
      result[id] = { enabled: !!slot, state: reasons[id], data: slot?.data || undefined };
    }
    return result;
  }
  return { select, stop, dispose, samples };
}
module.exports = { createUsageFeed };
