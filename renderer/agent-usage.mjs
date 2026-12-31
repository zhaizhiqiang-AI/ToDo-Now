// 从 Panel main/agent-usage.js 提取的纯解析层。省去路径、消息内容及所有文件扫描。
// 缺失或越过重置时刻的数据不得推算成「额度已恢复」。
function parseJsonLines(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    try {
      const row = JSON.parse(trimmed);
      if (row && typeof row === 'object') rows.push(row);
    } catch (error) {
      // 尾部截断读取时首行通常不完整，跳过即可。
    }
  }
  return rows;
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(100, Math.round(number * 10) / 10));
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}


export function normalizeQuotaWindow(value, nowMs) {
  if (!value || typeof value !== 'object') return null;
  const usedPercent = value.used_percent ?? value.usedPercent;
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) return null;
  const raw = value.resets_at ?? value.resetsAt;
  let resetsAt = 0;
  if (Number.isFinite(raw) && raw > 0) resetsAt = raw < 1e12 ? raw * 1000 : raw;
  else if (typeof raw === 'string' && raw.includes('T')) resetsAt = Date.parse(raw);
  const duration = value.window_minutes ?? value.windowDurationMins;
  const windowMinutes = Number.isSafeInteger(duration) && duration > 0 ? duration : null;
  if (!Number.isFinite(new Date(resetsAt).valueOf()) || !resetsAt) return null;
  return { usedPercent, resetsAt, windowMinutes, stale: resetsAt <= nowMs };
}

export function parseCodexSession(text, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const rows = parseJsonLines(text);
  const session = {
    tool: 'codex',
    state: 'idle',
    contextTokens: 0,
    contextWindow: 0,
    contextPercent: null,
    quota: null,
    turnId: '',
    completedTurnId: '',
    turnDurationMs: null,
  };
  for (const row of rows) {
    const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
    if (row.type !== 'event_msg') continue;
    if (payload.type === 'task_started') {
      session.state = 'running';
      session.turnId = String(payload.turn_id || '');
      session.contextWindow = positiveInt(payload.model_context_window) || session.contextWindow;
    } else if (payload.type === 'task_complete') {
      session.state = 'done';
      session.completedTurnId = String(payload.turn_id || '');
      session.turnDurationMs = Number.isFinite(Number(payload.duration_ms)) ? Number(payload.duration_ms) : null;
    } else if (payload.type === 'turn_aborted' || payload.type === 'error') {
      session.state = 'idle';
    } else if (payload.type === 'token_count') {
      const info = payload.info && typeof payload.info === 'object' ? payload.info : {};
      const last = info.last_token_usage && typeof info.last_token_usage === 'object'
        ? info.last_token_usage
        : {};
      session.contextTokens = positiveInt(last.total_tokens)
        || positiveInt(last.input_tokens) + positiveInt(last.output_tokens)
        || session.contextTokens;
      session.contextWindow = positiveInt(info.model_context_window) || session.contextWindow;
      const limits = payload.rate_limits && typeof payload.rate_limits === 'object'
        ? payload.rate_limits
        : null;
      if (limits) {
        session.quota = {
          primary: normalizeQuotaWindow(limits.primary, nowMs),
          secondary: normalizeQuotaWindow(limits.secondary, nowMs),
          plan: typeof limits.plan_type === 'string' ? limits.plan_type : '',
        };
      }
    }
  }
  if (session.contextWindow > 0 && session.contextTokens > 0) {
    session.contextPercent = clampPercent((session.contextTokens / session.contextWindow) * 100);
  }
  return session;
}
