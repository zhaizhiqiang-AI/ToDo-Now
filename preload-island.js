'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, handler) {
  const listener = (_event, value) => handler(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function canUse(tool) {
  return navigator.userActivation.isActive &&
    document.querySelector('#island[data-mode="peek"].is-open.show-peek #' + tool + ':not([hidden])') !== null;
}

// 页面刚获得激活并不代表用户要求覆盖剪贴板。只消费当前复制动作一次。
let copyEvent = null;
function armCopy(event) {
  if (!event.isTrusted || event.altKey || event.ctrlKey || event.shiftKey ||
      !canUse('clip') || !document.getElementById('capture-guide')?.hidden ||
      !document.getElementById('shortcut-guide')?.hidden) return;
  const preview = !document.getElementById('clip-preview')?.hidden;
  const button = event.target.closest(preview ? '#copy-preview' : '#rows .copy');
  if (event.type === 'click') {
    if (!button || button.disabled || event.detail > 1 || event.metaKey) return;
  } else {
    if (event.key !== 'Enter' || event.isComposing || event.repeat ||
        document.activeElement !== event.target || button?.disabled) return;
    // 返回、开关等控件上按 ⌘↵ 不能借用同一页的预览内容写入系统。
    if (!button && !(event.metaKey && event.target.id === (preview ? 'clip-content' : 'entry'))) return;
  }
  copyEvent = event;
}
for (const type of ['click', 'keydown']) {
  document.addEventListener(type, armCopy, true);
  document.addEventListener(type, event => { if (copyEvent === event) copyEvent = null; });
}
function copy(value) {
  const event = copyEvent;
  copyEvent = null;
  if (!event || event.eventPhase === 0 || !canUse('clip')) return Promise.resolve(false);
  return ipcRenderer.invoke('todo-now:copy', value);
}

// 收起动画可能耗时 320ms。只给当前剪贴板页的真实 Esc 留一次短时回焦机会。
let escapeUntil=0;
document.addEventListener('keydown',event=>{
  escapeUntil=event.isTrusted && event.key==='Escape' && !event.repeat && !event.isComposing &&
    !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && document.hasFocus() &&
    document.querySelector('#island[data-mode="peek"].is-open.show-peek #clip:not([hidden])')
      ? performance.now()+1000 : 0;
},true);
function syncMode(mode,copied,escaped) {
  const cancel=mode==='live' && copied!==true && escaped===true && escapeUntil>performance.now();
  escapeUntil=0;
  return ipcRenderer.invoke('todo-now:mode',mode,copied===true,cancel);
}

// 开启和发送均只走可信输入事件。页面只能订阅结果或停用，不能指定路径、参数或原生脚本。
function remotePanel() {
  return canUse('music') && document.querySelector('#remote-panel:not([hidden])');
}
function sendCommand(command) {
  const actions = document.querySelector('#remote-actions:not([hidden])');
  if (actions && actions.dataset.busy === 'false' && ['previous', 'toggle', 'next'].includes(command)) {
    ipcRenderer.send('todo-now:control-command', actions.dataset.target, command);
  }
}
document.addEventListener('click', event => {
  if (!event.isTrusted || event.detail > 1) return;
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (canUse('quota') && !button.hidden && button.closest('#codex-guide:not([hidden])') &&
      document.querySelector('#scenarios')?.hidden && ['once','live','stop'].includes(button.dataset.codexQuery)) {
    ipcRenderer.send('todo-now:codex-account',button.dataset.codexQuery);
    return;
  }
  if (canUse('quota') && button.closest('#alert-settings:not([hidden])') &&
      document.querySelector('#scenarios')?.hidden && !button.hidden && button.dataset.display) {
    const {display,choice}=button.dataset;
    if (display==='codex' && ['true','false'].includes(choice))
      ipcRenderer.send('todo-now:display',display,choice==='true');
    if (display==='balance' && ['island','card','off'].includes(choice))
      ipcRenderer.send('todo-now:display',display,choice);
    return;
  }
  if (canUse('quota') && button.id === 'balance-online' && !button.hidden &&
      button.closest('#balance-guide:not([hidden])') && document.querySelector('#scenarios')?.hidden) {
    ipcRenderer.send('todo-now:account-open');
    return;
  }
  if (canUse('quota') && button.id === 'balance-toggle' && button.closest('#balance-guide:not([hidden])')) {
    ipcRenderer.send('todo-now:balance-select',button.getAttribute('aria-pressed') !== 'true',button.dataset.source);
    return;
  }
  if (canUse('quota') && button.closest('#feed-guide:not([hidden])') &&
      button.dataset.feed==='codex') {
    ipcRenderer.send('todo-now:usage-select', button.dataset.feed, button.getAttribute('aria-pressed') !== 'true');
    return;
  }
  if (!remotePanel()) return;
  if (button.closest('#remote-options:not([hidden])') && ['apple', 'spotify'].includes(button.dataset.remote)) {
    ipcRenderer.send('todo-now:control-enable', button.dataset.remote);
  } else if (button.closest('#remote-actions:not([hidden])')) sendCommand(button.dataset.command);
}, true);
document.addEventListener('keydown', event => {
  if (!event.isTrusted || event.isComposing || event.repeat || !remotePanel()) return;
  if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey) {
    const command = { j: 'previous', k: 'toggle', l: 'next' }[event.key.toLowerCase()];
    if (command) { event.preventDefault(); sendCommand(command); }
  }
}, true);

// 只接受确认页上的用户点按或键盘激活。页面脚本不能直接开启采集，也没有读取方法。
document.addEventListener('click', event => {
  if (!event.isTrusted || !canUse('clip')) return;
  if (event.target.id === 'capture-confirm' && document.getElementById('capture-guide')?.hidden === false) {
    ipcRenderer.send('todo-now:capture-start');
  }
  const combo = event.target.dataset?.combo;
  if (['shift', 'option', 'off'].includes(combo) && document.getElementById('shortcut-guide')?.hidden === false) {
    ipcRenderer.send('todo-now:clip-shortcut', combo);
  }
}, true);

// 仅同步收起态两侧是否可见，不向布局通道传递额度、余额或窗口坐标。
let lastLeft, lastRight;
function syncEars() {
  const left = document.getElementById('ear-codex')?.hidden === false;
  const right = document.getElementById('ear-balance')?.hidden === false;
  if (left === lastLeft && right === lastRight) return;
  lastLeft = left;
  lastRight = right;
  ipcRenderer.send('todo-now:ears', left, right);
}
contextBridge.exposeInMainWorld('islandAPI', Object.freeze({
  syncEars,
  onLayout: cb => subscribe('todo-now:layout', cb),
  onHover: cb => subscribe('todo-now:hover', cb),
  onShowTool: cb => subscribe('todo-now:show-tool', cb),
  onWake: cb => subscribe('todo-now:wake', cb),
  onConcealClips: cb => subscribe('todo-now:conceal-clips', cb),
  onUsageChanged: cb => subscribe('todo-now:usage-changed', cb),
  onBalanceReceipt: cb => subscribe('todo-now:balance-receipt', cb),
  onControlState: cb => subscribe('todo-now:control-state', cb),
  stopUsageFeeds: () => ipcRenderer.send('todo-now:usage-stop'),
  stopControl: () => ipcRenderer.send('todo-now:control-stop'),
  onCapture: cb => subscribe('todo-now:capture', cb),
  onClipShortcut: cb => subscribe('todo-now:clip-shortcut-result', cb),
  stopCapture: () => ipcRenderer.send('todo-now:capture-stop'),
  discardCapture: id => {
    if (Number.isSafeInteger(id) && id > 0) ipcRenderer.send('todo-now:capture-discard', id);
  },
  copy,
  openPlayer: id => canUse('music') && document.getElementById('launchers')?.hidden === false
    ? ipcRenderer.invoke('todo-now:open-player', id) : Promise.resolve('blocked'),
  onBlur: cb => subscribe('todo-now:blur', cb),
  mode: syncMode,
  usage: () => ipcRenderer.invoke('todo-now:usage'),
  usageSetup: () => canUse('quota') && !!document.querySelector('#feed-guide:not([hidden])')
    ? ipcRenderer.invoke('todo-now:usage-setup') : Promise.resolve(null),
  quit: () => ipcRenderer.send('todo-now:quit'),
}));
