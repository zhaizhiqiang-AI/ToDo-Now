'use strict';

// 一次只允许一个目标。激活只是准备本机助手，不探测播放器。每次命令仍需单独的用户操作。
const ids = new Set(['apple', 'spotify']);
const commands = new Set(['previous', 'toggle', 'next']);
const outcomes = new Set(['acknowledged', 'not-running', 'denied', 'timeout', 'ambiguous',
  'changed', 'unsupported', 'failed']);
const helperErrors = new Set(['helper-timeout', 'helper-missing', 'helper-platform', 'helper-arch', 'helper-version',
  'helper-unsafe', 'helper-invalid', 'helper-changed']);

const COMMAND_MS = 4000, PREPARE_MS = 3000;
// 定时器只负责唤醒。校验、派发和回执共用单调时钟，二次校验不另加一轮时间。
function createMusicDeadline(ms = COMMAND_MS, prepareMs = PREPARE_MS, now = () => performance.now()) {
  let last = now();
  const end = last + ms, checkBy = last + Math.min(ms, prepareMs);
  function time() {
    const at = now();
    last = Number.isFinite(at) && at >= last ? at : Infinity;
    return last;
  }
  return { time, end, checkBy };
}

function createMusicControl({ driver, report, schedule = setTimeout, cancel = clearTimeout,
  idleMs = 120000, commandMs = COMMAND_MS, prepareMs = PREPARE_MS, now }) {
  let session = null, timer, disposed = false;
  function send(result, unconfirmed = false) {
    if (disposed) return;
    try { report({ player: session?.id || null, busy: !!session?.pending, result,
      ...(unconfirmed && { unconfirmed: true }) }); }
    catch { dispose(); }
  }
  function disarm() {
    const old = timer;
    timer = undefined;
    if (old) cancel(old.handle);
  }
  function stop(reason = 'off') {
    if (!session) return;
    const old = session;
    session = null;
    disarm();
    old.pending?.abort();
    send(reason, old.sending && (reason === 'off' || reason === 'interrupted'));
  }
  function wait(owner, ms, reason) {
    disarm();
    const limit = owner.limit = createMusicDeadline(ms, prepareMs, now);
    function arm() {
      const left = limit.end - limit.time();
      if (!(left > 0)) return stop(reason);
      // 同一会话的校验、发送、闲置也必须各自作废上一次排队的回调。
      const ticket = timer = {};
      ticket.handle = schedule(() => {
        if (session !== owner || timer !== ticket) return;
        arm();
      }, Math.ceil(left));
    }
    arm();
    return limit;
  }
  async function perform(owner, command) {
    const preparing = command === null;
    const pending = owner.pending = new AbortController();
    const timeout = preparing ? 'helper-timeout' : 'timeout';
    const limit = wait(owner, preparing ? prepareMs : commandMs, timeout);
    if (session !== owner) return;
    send(preparing ? 'preparing' : 'sending');
    if (session !== owner) return;
    if (limit.time() >= limit.checkBy) return stop('helper-timeout');
    let result;
    try {
      owner.sending = !preparing;
      result = preparing ? await driver.prepare(pending.signal, limit)
        : await driver.send(owner.id, command, pending.signal, limit);
    } catch { result = 'failed'; }
    if (session !== owner || pending.signal.aborted) return;
    if (limit.time() >= limit.end && result !== 'helper-timeout') return stop(timeout);
    owner.pending = null;
    owner.sending = false;
    if (helperErrors.has(result)) return stop(result);
    if (preparing && result !== 'ready') return stop('helper-invalid');
    if (!preparing && result !== 'acknowledged') return stop(outcomes.has(result) ? result : 'failed');
    wait(owner, idleMs, 'idle');
    if (session === owner) send(result);
  }
  function enable(id) {
    if (disposed || session || !ids.has(id)) return;
    session = { id, pending: null };
    return perform(session, null);
  }
  function run(id, command) {
    if (disposed || !session || session.id !== id || session.pending || !commands.has(command)) return;
    if (session.limit.time() >= session.limit.end) return stop('idle');
    return perform(session, command);
  }
  function dispose() {
    disposed = true;
    stop();
  }
  return { enable, run, stop, dispose };
}
module.exports = { createMusicControl, createMusicDeadline };
