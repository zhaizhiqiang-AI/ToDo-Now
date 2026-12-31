'use strict';

const combos = new Map([
  ['shift', 'CommandOrControl+Shift+V'],
  ['option', 'CommandOrControl+Alt+Shift+V']
]);

// 仅两个预置组合。系统只回调本应用成功注册的组合，不监听其他键，也不模拟粘贴。
function createClipShortcut({ registry, reveal, send, now=()=>performance.now(), later=setTimeout, clear=clearTimeout }) {
  let held = null, disposed = false, handoff = null;
  function cancelReturn() {
    if (!handoff) return;
    clear(handoff.timer);
    handoff=null;
  }
  function settleReturn() {
    const current=handoff;
    if (!current) return;
    cancelReturn();
    // 主线程长时间阻塞后不再替用户切换应用。
    if (current.pending && now()-current.start<=300) current.pending();
  }
  function beginReturn() {
    cancelReturn();
    if (!held?.active || disposed) return;
    // app.hide/show 的可见性通知可能晚于下一次按键。先处理原来的隐私遮盖，
    // 再执行最新一次显式唤起。系统未产生通知时仅短暂等待，不轮询。
    const current=handoff={start:now()};
    current.timer=later(()=>{ if(handoff===current) settleReturn(); },150);
  }
  function report(result) {
    if (disposed) return;
    try { send({ result, key: held?.id || null }); }
    catch { dispose(); }
  }
  function release() {
    cancelReturn();
    if (!held) return true;
    held.active = false;
    try {
      registry.unregister(held.combo);
      if (registry.isRegistered(held.combo)) return false;
      held = null;
      return true;
    } catch { return false; }
  }
  function stop(reason = 'disabled') {
    if (held) report(release() ? reason : 'release-failed');
  }
  function select(id) {
    if (disposed) return;
    if (id === 'off') return stop();
    if (held || !combos.has(id)) return report('blocked');
    const combo = combos.get(id);
    const binding = { id, combo, active: false, received: false };
    try {
      if (registry.isRegistered(combo)) return report('conflict');
      // 原生登记可能已经生效，但返回前抛错。只为刚刚确认空闲的组合留出回滚路径。
      held = binding;
      const open = () => {
        if (disposed || !binding.active || held !== binding) return;
        // macOS 可以向多个进程授予同一个组合。只在本进程实际收到回调后报告响应。
        try {
          if (reveal('clip') === false || !binding.active || held !== binding || binding.received) return;
          binding.received = true;
          report('received');
        }
        catch { stop('failed'); }
      };
      const ok = registry.register(combo, () => {
        if (disposed || !binding.active || held !== binding) return;
        if (handoff) handoff.pending=open;
        else open();
      });
      if (!ok) {
        held = null;
        return report('conflict');
      }
      if (!registry.isRegistered(combo)) return stop('conflict');
      binding.active = true;
      report('registered');
    } catch {
      if (held) stop('failed');
      else report('failed');
    }
  }
  function dispose() {
    disposed = true;
    release();
  }
  return { select, stop, dispose, beginReturn, settleReturn, cancelReturn };
}

// macOS 的 BrowserWindow.blur() 可以让窗口失焦，却把前台应用留在本进程。
// 成功复制或从外部快捷键进入后按 Esc 最终取消时，由系统选择前一个应用。
// 不查询应用列表或代发粘贴。普通收起、过期写回和已切换窗口的用户不受影响。
function createCopyFocus({ app, win, singleWindow, platform=process.platform, now=()=>performance.now(), beforeReturn=()=>{} }) {
  let revision=0, until=0, fromShortcut=false;
  function cancel() { revision++; until=0; fromShortcut=false; }
  function shortcut() {
    cancel();
    fromShortcut=true;
  }
  function begin() {
    // 发起新写回使旧回执失效。若此次失败，仍允许用户随后主动按 Esc 取消。
    revision++;
    until=0;
    const current=revision;
    return ok => {
      if (ok===true && current===revision) until=now()+1500;
    };
  }
  function release(copied,escaped=false) {
    const eligible=copied===true ? until>now() : escaped===true && fromShortcut;
    cancel();
    if (win.isDestroyed() || !win.isFocused()) return;
    if (eligible && platform==='darwin' && win.isVisible() && !win.isMinimized() &&
        app.isActive() && !app.isHidden() && singleWindow()) {
      // 在同一轮事件中交还前台并非激活显示刘海，不对系统中断或隐藏事件做豁免。
      beforeReturn();
      app.hide();
      app.show();
    } else win.blur();
  }
  return {begin,cancel,release,shortcut};
}

module.exports = { createClipShortcut, createCopyFocus };
