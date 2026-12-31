import { SCENARIOS, localTools, liveSample, localQuotaGap, demoTools, remaining, remainingText, tightest, periodLabel,
  quotaAlerts, currentNotices, quotaMessage, balanceAt, balanceAlerts, accountText, compactBalance, balanceBand,
  FocusTimer, restAfter, customDuration, accountRemainder, limitingPeriod, resetCountdown } from './model.mjs';

import { setupClipboard } from './clip-view.mjs';
import { LocalPlayer } from './local-player.mjs';
import { updateFeeds, updateRemote } from './adapter-views.mjs';

const api = window.islandAPI;
const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const root = $('#island');
const shell = $('.island-shell');
const toast = $('#toast');
const HOVER_OPEN_MS = 140;
const HOVER_CLOSE_MS = 220;
const SHRINK_FALLBACK_MS = 320;
let openTimer, closeTimer, shrinkTimer, shrinkDone, noticeTimer, alertTimer;
let returningFocus = false, deferredFocusNotice = null;
let choosingAudio = false, waitingForHover = false, focusClips = false, editingField = null;
let clipKeyboard = false;
let mode = 'hidden', pointerInside = false, page = 'quota', motion = 0;

function px(value) {
  return `${Math.max(0, Number(value) || 0)}px`;
}


const resetTimeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const clockWithSeconds = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const resetDayFormat = new Intl.DateTimeFormat('zh-CN', { month:'numeric', day:'numeric' });

function formatReset(resetsAt) {
  if (!resetsAt) return '';
  const date = new Date(resetsAt);
  const sameDay = date.toDateString() === new Date().toDateString();
  return `${sameDay ? '' : `${resetDayFormat.format(date)} `}${resetTimeFormat.format(date)} 重置`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function glyph(tool, className) {
  const wrap = element('span', className);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#glyph-' + tool);
  svg.append(use);
  wrap.append(svg);
  return wrap;
}


function clearTimer(timer) {
  if (timer) clearTimeout(timer);
  return null;
}

// 先让形状一帧到位，再在下一帧恢复过渡，避免从上一种窗口尺寸的形状滑过来。
function snapShape(apply) {
  root.classList.add('no-anim');
  apply();
  void shell.offsetWidth;
  requestAnimationFrame(() => root.classList.remove('no-anim'));
}

function openShell(contentClass) {
  const generation = ++motion;
  root.classList.remove('show-peek', 'show-alert');
  root.classList.add(contentClass);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (generation !== motion) return;
      root.classList.add('is-open');
      if (mode === 'peek' && focusClips && page === 'clip') deferClipFocus();
    });
  });
}

// 收回形状，播完后回调（transitionend 丢失时由定时器兜底）。
function closeShell(done) {
  shrinkTimer = clearTimer(shrinkTimer);
  shrinkDone = () => {
    shrinkTimer = clearTimer(shrinkTimer);
    shrinkDone = null;
    root.classList.remove('show-peek', 'show-alert');
    done();
  };
  if (!root.classList.contains('is-open') || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.remove('is-open');
    shrinkDone();
    return;
  }
  root.classList.remove('is-open');
  shrinkTimer = setTimeout(() => shrinkDone && shrinkDone(), SHRINK_FALLBACK_MS);
}

shell.addEventListener('transitionend', (event) => {
  if (event.target !== shell || event.propertyName !== 'clip-path') return;
  if (shrinkDone && !root.classList.contains('is-open')) shrinkDone();
});


// 收回动效完毕才缩小原生窗口。鼠标快速折返时取消上一次回调。
function cancelShrink() {
  if (!shrinkDone) return;
  shrinkDone = null;
  shrinkTimer = clearTimer(shrinkTimer);
  root.classList.add('is-open');
}

function collapse(reason) {
  focusClips = clipKeyboard = false;
  openTimer = clearTimer(openTimer);
  closeTimer = clearTimer(closeTimer);
  editingField = null;
  stopAlert();
  if (mode === 'live' || shrinkDone) return;
  toast.hidden = true;
  if (remoteOpen) closeRemote();
  clips.cancelTransient();
  motion++;
  returningFocus = reason==='copied' || reason==='clip-escape';
  closeShell(() => api.mode('live', reason==='copied', reason==='clip-escape'));
}

function expand(fromHover = false) {
  // 显式唤起可以中止正在交还焦点的收起。此时按新页面的状态交付待显示的提醒。
  if (returningFocus) {
    if (fromHover === true) return;
    returningFocus = false;
    queueMicrotask(deliverPending);
  }
  // 悬停只看状态，避免路过刘海时展示上次查看的剪贴板内容。显式唤起仍可恢复草稿。
  if (fromHover === true && mode === 'live' && page === 'clip') selectPage('quota');
  waitingForHover = fromHover === true;
  closeTimer = clearTimer(closeTimer);
  cancelShrink();
  stopAlert();
  openTimer = clearTimer(openTimer);
  if (mode !== 'peek') api.mode('peek');
}
function applyLayout(metrics) {
  const last = mode;
  mode = metrics.mode;
  root.dataset.mode = mode;
  root.dataset.shortBar = String(metrics.menuBarHeight<30);
  const style = document.documentElement.style;
  style.setProperty('--center-x', px(metrics.centerX));
  style.setProperty('--core-w', px(metrics.coreWidth));
  style.setProperty('--menubar-h', px(metrics.menuBarHeight));
  style.setProperty('--left-ear-w', px(metrics.leftEarWidth));
  style.setProperty('--right-ear-w', px(metrics.rightEarWidth));
  style.setProperty('--indicator-w', px(metrics.indicatorWidth));
  style.setProperty('--canvas-w', px(metrics.width));
  $('#strip').setAttribute('aria-label', mode === 'peek' ? '收起 ToDo Now' : '展开 ToDo Now');
  if (last === mode) return;
  if (last === 'hidden' && mode === 'peek' && !pointerInside) {
    // 首次启动短暂展开，未进入面板时自动收回。
    const initialMotion = motion + 1;
    setTimeout(() => {
      if (!choosingAudio && motion === initialMotion && !pointerInside && mode === 'peek' && !document.hasFocus()) collapse();
    }, 6000);
  }
  cancelShrink();
  closeTimer = clearTimer(closeTimer);
  if (mode === 'live') {
    returningFocus = false;
    stopAlert();
    motion++;
    snapShape(() => root.classList.remove('is-open', 'show-peek', 'show-alert'));
    showQuotaView();
    showLaunchers(false);
    deliverPending();
  } else {
    if (last === 'live' || last === 'hidden') snapShape(() => root.classList.remove('is-open'));
    openShell(mode === 'peek' ? 'show-peek' : 'show-alert');
    if (mode === 'peek') {
      stopAlert();
      deliverPending();
      renderQuota();
      if (page === 'music') renderPlayer();
      // 悬停事件和窗口尺寸消息可能交错。发出展开请求后移出也应收起。
      if (waitingForHover && !pointerInside) scheduleHoverClose();
      waitingForHover = false;
    }
  }
}

// 悬停查看时移出即收。输入内容或拖动进度时，避免鼠标轻微越界打断操作。
function editing() {
  return editingField && document.activeElement === editingField && editingField.value.length > 0;
}
for (const field of [$('#entry'), $('#minutes')]) {
  field.addEventListener('input', () => { editingField = field; });
  field.addEventListener('blur', () => { if (editingField === field) editingField = null; });
}
function scheduleHoverClose() {
  closeTimer = clearTimer(closeTimer);
  closeTimer = setTimeout(() => {
    // 用快捷键唤起后，鼠标移出不打断正在进行的键盘操作。真正失焦仍立即收起。
    const usingKeys = clipKeyboard && page === 'clip' && document.hasFocus() &&
      $('#clip').contains(document.activeElement);
    if (!pointerInside && !choosingAudio && !editing() && !usingKeys && !seeking && mode === 'peek') collapse();
  }, HOVER_CLOSE_MS);
}

function setPointerInside(inside) {
  if (inside === pointerInside) return;
  pointerInside = inside;
  updateAlertTimeout();
  if (inside) {
    closeTimer = clearTimer(closeTimer);
    // 复制和最终 Esc 的焦点交还在收起完成时执行，鼠标路过不能取消它。
    if (returningFocus) return;
    // 收起动画过程中折返，此时模式还没切到 live，同样不可被动显示历史。
    if (mode === 'peek' && shrinkDone && page === 'clip') selectPage('quota');
    if (mode === 'peek') cancelShrink();
    if (mode === 'live') openTimer = setTimeout(() => expand(true), HOVER_OPEN_MS);
  } else {
    openTimer = clearTimer(openTimer);
    if (!choosingAudio && mode === 'peek') scheduleHoverClose();
  }
}
api.onLayout(applyLayout);
api.onHover(setPointerInside);
api.onBlur(() => { if (!choosingAudio && mode === 'peek') collapse(); });
$('#fold').onclick = collapse;
$('#quit').onclick = () => api.quit();
$('#strip').onclick = () => mode === 'peek' ? collapse() : expand();
for (const ear of all('.island-ear')) ear.onclick = () => { selectPage('quota'); expand(); };
let activeAlert = null, pendingQuota = [], toastQuota = [];
function stopAlert() {
  alertTimer = clearTimer(alertTimer);
  activeAlert = null;
}

// 提醒无需激活窗口。鼠标停留时暂停，移出只继续未用完的时间。
function updateAlertTimeout() {
  if (!activeAlert) return;
  if (pointerInside && alertTimer) {
    activeAlert.left = Math.max(0, activeAlert.left - (performance.now() - activeAlert.started));
    alertTimer = clearTimer(alertTimer);
  } else if (!pointerInside && !alertTimer) {
    activeAlert.started = performance.now();
    const timer = setTimeout(() => {
      if (alertTimer === timer) collapse();
    }, activeAlert.left);
    alertTimer = timer;
  }
}

function queueQuota(notices) {
  if (demo || !notices.length) return;
  pendingQuota = currentNotices([...pendingQuota, ...notices], tools, Date.now(), alertPrefs, balance);
}
function deliverPending() {
  if (returningFocus) return;
  if (deferredFocusNotice) {
    const message = deferredFocusNotice;
    deferredFocusNotice = null;
    return notify('focus', message);
  }
  if (!pendingQuota.length || demo) return;
  const valid = currentNotices(pendingQuota, tools, Date.now(), alertPrefs, balance);
  pendingQuota = [];
  if (valid.length) notify('quota', quotaMessage(valid), valid);
}
function reconcileQuota(now) {
  pendingQuota = currentNotices(pendingQuota, tools, now, alertPrefs, balance);
  if (activeAlert?.target === 'quota') {
    activeAlert.notices = currentNotices(activeAlert.notices, tools, now, alertPrefs, balance);
    if (!activeAlert.notices.length) collapse();
    else $('#island-alert span').textContent = quotaMessage(activeAlert.notices);
  }
  if (toastQuota.length && !toast.hidden) {
    toastQuota = currentNotices(toastQuota, tools, now, alertPrefs, balance);
    if (!toastQuota.length) dismissNotice();
    else toast.textContent = quotaMessage(toastQuota);
  }
}
$('#island-alert').onclick = () => {
  if (!activeAlert || shrinkDone) return;
  const id = activeAlert.notices?.length === 1 && activeAlert.notices[0].id;
  selectPage(activeAlert.target);
  if (['aihubmix','provider'].includes(id)) showQuotaView('balance-guide');
  expand();
};
function notify(target, message, notices = []) {
  // 新提醒不能抢在回焦之前把窗口改成 alert。到达 live 后仍优先展示计时完成。
  if (returningFocus) {
    if (target === 'focus') deferredFocusNotice = message;
    else queueQuota(notices);
    return;
  }
  const busy = activeAlert?.target === 'focus' || (!toast.hidden && toast.dataset.target === 'focus');
  if (target === 'focus') {
    // 计时完成优先。额度提示已经去重，若被打断，须在关闭计时提醒后重新核对再显示。
    if (activeAlert?.target === 'quota') queueQuota(activeAlert.notices);
    if (!toast.hidden && toast.dataset.target === 'quota') queueQuota(toastQuota);
  }
  if (target === 'quota') {
    if (busy) return queueQuota(notices);
    const earlier = activeAlert?.notices || (toast.hidden ? [] : toastQuota);
    notices = currentNotices([...pendingQuota, ...earlier, ...notices], tools, Date.now(), alertPrefs, balance);
    pendingQuota = [];
    if (!notices.length) return;
    message = quotaMessage(notices);
  }
  if (mode === 'peek' && !shrinkDone) return showNotice(message, 'ok', target, notices);
  openTimer = clearTimer(openTimer);
  closeTimer = clearTimer(closeTimer);
  waitingForHover = false;
  cancelShrink();
  stopAlert();
  activeAlert = { target, notices, left: 4200 };
  $('#island-alert span').textContent = message;
  $('#island-alert').dataset.target = target;
  api.mode('alert');
  updateAlertTimeout();
}
// 长按激活键只执行一次，尤其避免一次长按穿过两步清除确认。
document.addEventListener('keydown', event => {
  if (!event.repeat || event.isComposing) return;
  if (((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) ||
      (event.key === 'Enter' && event.target instanceof HTMLInputElement)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
document.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'v') {
    event.preventDefault();
    if (!event.repeat) reveal('clip');
    return;
  }
  if (event.key === 'Escape') {
    if (event.repeat) return;
    if (!$('#balance-guide').hidden) return showQuotaView();
    if (!$('#feed-setup').hidden) return backToFeeds();
    if ($('#meters').hidden) return showQuotaView();
    if (remoteOpen) return closeRemote();
    if (!$('#launchers').hidden) return showLaunchers(false);
    if (page === 'clip' && (clips.closeGuide() || clips.closePreview())) return;
    if (editing()) return editingField.blur();
    return collapse(page==='clip' && event.isTrusted ? 'clip-escape' : undefined);
  }
  if (event.metaKey && event.key.toLowerCase() === 'q') api.quit();
  if (mode !== 'peek' || event.isComposing || event.repeat) return;
  if (page === 'clip' && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey &&
      ['ArrowDown','ArrowUp',' '].includes(event.key) && $('#clip').contains(document.activeElement)) {
    clipKeyboard = true;
  }
  if (event.metaKey && ['1','2','3','4'].includes(event.key)) {
    event.preventDefault();
    if (event.key === '2') return reveal('clip');
    return selectPage(['quota', 'clip', 'music', 'focus'][Number(event.key) - 1]);
  }
  // 外部控制页的快捷键由预加载层处理。未启用时也不能误操作背后的本地队列。
  if (remoteOpen) return;
  // 仅在本窗口内控制自己的本地队列，不发送系统媒体键，也不联动静音演示。
  if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && !musicDemo && player.files.length) {
    const command = { j: '#prev', k: '#play', l: '#next' }[event.key.toLowerCase()];
    if (command) {
      event.preventDefault();
      $(command).click();
      return;
    }
  }
  if (event.target instanceof HTMLInputElement || event.metaKey || event.ctrlKey || event.altKey) return;
  if (page === 'music' && !launchersOpen && ['ArrowLeft', 'ArrowRight', ' '].includes(event.key)) {
    if (event.key === ' ' && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    $(event.key === ' ' ? '#play' : event.key === 'ArrowLeft' ? '#prev' : '#next').click();
  }
});

function dismissNotice() {
  noticeTimer = clearTimer(noticeTimer);
  toast.hidden = true;
  toastQuota = [];
  deliverPending();
}
function showNotice(message, tone = 'ok', target = '', notices = []) {
  toastQuota = notices;
  toast.dataset.target = target;
  noticeTimer = clearTimer(noticeTimer);
  toast.dataset.tone = tone;
  toast.textContent = message;
  toast.hidden = false;
  const timer = setTimeout(() => {
    if (noticeTimer === timer) dismissNotice();
  }, 2500);
  noticeTimer = timer;
}
toast.onclick = dismissNotice;
function selectPage(id) {
  focusClips = clipKeyboard = false;
  editingField = null;
  clips.cancelTransient();
  showQuotaView();
  showLaunchers(false);
  page = id;
  toast.hidden = true;
  for (const tab of all('[data-tab]')) tab.setAttribute('aria-pressed', String(tab.dataset.tab === id));
  for (const view of all('.page')) view.hidden = view.id !== id;
  if (page === 'quota') renderQuota();
  if (page === 'clip') clips.focus();
  if (page === 'music') renderPlayer();
}
// macOS 首次激活可能先把焦点交给顶部按钮。只让用户的后续键盘或指针操作取消补焦。
for (const type of ['keydown','pointerdown']) {
  document.addEventListener(type, () => { focusClips = false; }, true);
}
function deferClipFocus() {
  const request = focusClips;
  requestAnimationFrame(() => {
    if (!request || request !== focusClips || mode !== 'peek' || page !== 'clip' || shrinkDone ||
        !root.classList.contains('is-open')) return;
    focusClips = false;
    // 显示动画结束时，用户可能已用方向键选中一行或进入预览。
    if (!$('#clip').contains(document.activeElement)) clips.focus();
  });
}
function reveal(tool) {
  expand();
  if (tool) selectPage(tool);
  clipKeyboard = page === 'clip';
  focusClips = clipKeyboard && Symbol('clip-focus');
  if (focusClips && mode === 'peek' && root.classList.contains('is-open')) deferClipFocus();
}
api.onShowTool(reveal);
api.onConcealClips(() => {
  if (!$('#feed-setup').hidden || !$('#balance-guide').hidden || !$('#codex-guide').hidden) showQuotaView();
  // 不依赖系统一定发出 blur。立即隐藏列表和预览，保留本次运行的历史。
  if (page !== 'clip') return;
  focusClips = false;
  selectPage('quota');
  if (mode === 'peek') collapse();
});
for (const tab of all('[data-tab]')) tab.onclick = () => selectPage(tab.dataset.tab);

// ---- 额度：原始值决定是否耗尽，显示时再格式化。 ----
let cycleStart = Date.now();
let stage = 0;
let demo = false;
let tools = localTools(null, Date.now());
const localAlerts = quotaAlerts();
const alertPrefs = { codex:20, aihubmix:'both', provider:'both' };
const accountAlerts = balanceAlerts();
let selectedProvider='aihubmix';
const providerName = () => selectedProvider==='provider' ? '服务商' : 'AIHubMix';
let balance = {state:'off'};
let interruptions={};
const interruptionLabel={
  'lock-screen':'锁屏',suspend:'系统休眠','user-did-resign-active':'切换用户',shutdown:'系统关机',
  unresponsive:'窗口无响应',hide:'窗口隐藏','did-start-loading':'页面重载',demo:'切换模拟'
};
const balanceErrors={
  auth:'管理密钥无效或无权限',rate:'查询受限，请稍后再试',redirect:'已拒绝重定向',
  format:'响应格式不符',timeout:'查询超时',network:'连接失败',http:'服务异常',rejected:'服务拒绝查询',
  blocked:'查询不可用'
};
const formErrors={form:'表单加载失败',focus:'窗口失焦，未提交',blocked:'当前无法提交',
  invalid:'输入无效，未提交',rejected:'查询未启动'};
function lastBalanceStop() {
  return !demo && display.balance!=='off' && balance.state==='off' ? interruptions.balance : null;
}
let display = {codex:true,balance:'island'};
let codexQuery = {state:'off'};
const codexFailures={
  auth:'请先在本机 Codex 登录 ChatGPT，确认账号提供订阅额度。',
  missing:'未找到兼容的 ChatGPT 或 Codex 桌面程序。',
  unsafe:'Codex 程序签名、位置或架构未通过检查。',
  network:'连接失败，请检查网络后重试。',
  timeout:'查询超时，请稍后重试。',
  rate:'查询过于频繁，请稍后重试。',
  format:'未收到有效的 Codex 额度窗口。',
  unavailable:'当前账号或 Codex 版本未提供可用额度。',
  blocked:'当前环境无法安全启动额度查询。',
  cancelled:'查询已取消。'
};
function codexStatus() {
  if (codexQuery.state==='ready' && codexQuery.next && codexQuery.next<=Date.now()) return '正在刷新';
  return {off:'未连接',pending:'查询中',ready:codexQuery.next?'自动刷新中':'已查询一次',
    failed:'查询失败',expired:codexQuery.next?'等待刷新':'已过期'}[codexQuery.state] || '不可用';
}
function renderCodex() {
  const {state,next,updatedAt,expiresAt,error}=codexQuery;
  const idle=state==='off';
  const status=$('#codex-state');
  status.dataset.state=state;
  status.textContent=codexStatus();
  $('#codex-at-label').textContent=state==='ready' && next
    ? (codexQuery.refreshed?'最近自动刷新':'首次查询') : '最近查询';
  $('#codex-at').textContent=updatedAt ? clockWithSeconds.format(updatedAt) : '—';
  $('#codex-next-label').textContent=next || !expiresAt?'下次刷新':'有效至';
  $('#codex-next').textContent=next && next<=Date.now() ? '刷新中' : next || expiresAt ? clockWithSeconds.format(next || expiresAt) : '—';
  $('#codex-info').textContent=state==='failed' ? codexFailures[error] || codexFailures.unavailable :
    state==='pending' ? '正在通过本机 Codex 查询额度。可随时停止。' :
    state==='expired' ? '旧额度已经撤下。'+(next?'等待下次自动更新。':'清除状态后可重新查询。') :
    state==='ready' ? '已从本机 Codex 获取额度。刘海显示有效周期中的最低剩余，展开可看每个周期。' :
    !demo && interruptions.codex ? interruptionLabel[interruptions.codex]+'后已停止在线查询。需要时可重新开启。' :
    '用本机 Codex 的 ChatGPT 登录联网查询额度。仅取使用比例、周期和重置时间，不读取对话或发送模型请求。';
  $('#codex-note').textContent=state==='failed'?'已停止，不会自动重试。清除状态后可重新查询。':
    state==='expired' && !next?'未安排自动刷新。':
    idle && $('[data-feed="codex"]').getAttribute('aria-pressed')==='true'?'启用后停止 Codex 事件转发接收，改为使用官方查询。':
    '仅本次运行。锁屏、休眠、模拟或隐藏 Codex 后停止。';
  $('#codex-once').hidden=$('#codex-live').hidden=!idle;
  $('#codex-stop').hidden=idle;
  $('#codex-stop').textContent=state==='failed' || state==='expired' && !next ? '清除状态' :
    state==='ready' && !next ? '清除结果' : '停止并清除';
  const feed=$('[data-feed="codex"]');
  feed.disabled=!idle;
  if (!idle) {
    feed.textContent='已用在线';
    $('#feed-codex').textContent=codexStatus();
    feed.setAttribute('aria-label','请先在 Codex 额度页停止在线查询');
  }
}
function renderDisplay(prefs) {
  display=prefs;
  for (const button of all('[data-display]')) {
    button.setAttribute('aria-pressed',String(String(display[button.dataset.display])===button.dataset.choice));
  }
  const disabled=display.balance==='off';
  $('#display-account').hidden=disabled;
  $('#balance-config').hidden=disabled;
  $('#display-note').dataset.error=String(!!display.error);
  $('#display-note').textContent=display.error?'显示设置不可用，已停用余额和 Codex。请检查应用数据目录。':
    '显示选择保存在本机。隐藏或关闭会停用对应来源。';
  $('[data-feed="codex"]').closest('.feed-row').hidden=!display.codex;
  $('[data-service="codex"]').closest('.preference').hidden=!display.codex;
  $('#feed-config').hidden=!display.codex;
  if (disabled && !$('#balance-guide').hidden) showQuotaView('alert-settings');
  if (!display.codex && !$('#codex-guide').hidden) showQuotaView();
  if (!display.codex && (!$('#feed-setup').hidden || !$('#feed-guide').hidden)) showQuotaView();
}
function renderBalance() {
  const on = balance.state !== 'off';
  const online = !!balance.online;
  if (on) selectedProvider=balance.provider || 'aihubmix';
  const generic=selectedProvider==='provider';
  for (const option of all('.segments [data-provider]')) {
    option.disabled=on;
    option.setAttribute('aria-pressed',String(option.dataset.provider===selectedProvider));
  }
  for (const option of all('[data-balance]'))
    option.setAttribute('aria-pressed',String(option.dataset.balance===String(alertPrefs[selectedProvider])));
  const toggle = $('#balance-toggle');
  toggle.dataset.source=selectedProvider;
  toggle.setAttribute('aria-pressed', String(on));
  toggle.textContent = online ? (balance.next || balance.state==='pending' ? '停止查询' : '清除结果') :
    on ? '停止读取' : '读取快照';
  $('#balance-online').hidden = on || generic;
  $('#balance-refresh').disabled = !on || online;
  $('#balance-refresh').hidden = $('#balance-guide').hidden || online;
  const stopped=!generic && lastBalanceStop();
  const formError=online && balance.error==='blocked' && formErrors[interruptions.form];
  $('#balance-help').textContent = generic ?
    '只读本地 usage-provider.json 美元余额，需自行提供微美元快照。每 3 秒检查，15 分钟过期。停读后可切换。' :
    stopped ? ({form:'输入窗口已关闭，未发起查询。请重新打开后提交。',
      pending:'查询被中断，无法确认服务商是否收到请求。不会自动重试。',
      ready:'此前已收到余额。为保护隐私已清除金额，需重新确认查询。',
      expired:'上次查询已过期，未保留金额。需要时可重新查询。',
      failed:'上次查询未成功。不会自动重试，也不会读取本机快照。'}[stopped.phase]) :
    formError ? '未能提交查询。请清除结果，重新打开窗口后再试。' :
    !on ? '读取本地快照，或单独确认联网。打开查询窗口会停用本应用的剪贴板采集。' :
    !online ? '每 3 秒读取本机 usage-aihubmix.json，不联网。停止读取后可选在线查询，快照文件保留。' :
    balance.state==='pending' ? '正在向 aihubmix.com 请求余额。停止可取消本次查询。' :
    balance.next ? '每 5 分钟查询，最多 1 小时。下次约 '+clockWithSeconds.format(balance.next)+'。锁屏或失败即停。' :
    balance.state==='ready' ? '全账户美元余额，有效至 '+clockWithSeconds.format(balance.expiresAt)+'。清除后可重新查询，锁屏即撤下。' :
    '查询已结束，未回退到本地快照。清除结果后可重新选择。';
  const amount = $('#balance-usd');
  amount.textContent = accountText(balance);
  amount.dataset.long = String(amount.textContent.length>11);
  amount.dataset.level = balance.state !== 'ready' ? 'unknown' : balanceBand(balance,Date.now(),'both')!==null ? 'low' : 'normal';
  const status = $('#balance-state');
  status.dataset.state = balance.state;
  status.textContent = stopped ? ({form:'提交前中断',pending:'查询中断',ready:'余额已清除',
    expired:'在线余额已过期',failed:formErrors[stopped.form] || balanceErrors[stopped.failure] || '查询失败'}[stopped.phase]) :
    online ? ({pending:'查询中',ready:balance.next?'定时查询':'在线余额',
    expired:'在线余额已过期',failed:formError || balanceErrors[balance.error]}[balance.state] || '查询失败') :
    {off:'未开启',missing:'等待本机快照',ready:'本机快照',invalid:'快照无效',
    expired:'快照已过期',failed:'上游查询失败'}[balance.state];
  const sampled = balance.updatedAt ? '采样 '+clockWithSeconds.format(balance.updatedAt) : '尚无采样';
  $('#balance-time').textContent = stopped ? interruptionLabel[stopped.reason]+' · 已停止' :
    online && balance.state==='failed' ? '检查 '+clockWithSeconds.format(balance.checkedAt) :
    online && balance.state==='pending' ? '等待服务商响应' :
    sampled + (!online && balance.checkedAt ? ' · 检查 '+clockWithSeconds.format(balance.checkedAt) : '');
  $('#balance-config').textContent = on ? providerName()+' · 已开 ›' : '服务商余额 ›';
}
let setupRequest=0;
function showQuotaView(view = 'meters') {
  setupRequest++;
  $('#setup-command').value = '';
  for (const id of ['meters', 'alert-settings', 'source-guide', 'feed-guide','feed-setup','balance-guide','codex-guide']) $('#' + id).hidden = id !== view;
  for (const id of ['balance-back','balance-refresh']) $('#'+id).hidden = view !== 'balance-guide';
  if (view==='balance-guide') renderBalance();
  $('#alert-config').textContent = view === 'alert-settings' ? '返回额度' : '显示设置';
  $('#alert-config').setAttribute('aria-expanded', String(view === 'alert-settings'));
  $('#alert-config').hidden = demo || !['meters','alert-settings'].includes(view);
  $('#source').hidden = view !== 'meters';
  $('#source-state').hidden = demo || view !== 'meters';
  for (const id of ['source-refresh','source-last']) $('#' + id).hidden = view !== 'source-guide';
  $('#source-back').hidden = !['source-guide','feed-guide','feed-setup','codex-guide'].includes(view);
  $('#feed-back').hidden = view !== 'feed-guide';
  $('#setup-back').hidden = view !== 'feed-setup';
}
$('#feed-help').onclick = async event => {
  if (!event.isTrusted || demo || !display.codex || $('#feed-guide').hidden) return;
  const id = ++setupRequest;
  const data = await api.usageSetup().catch(() => null);
  if (id !== setupRequest || shrinkDone || mode !== 'peek' || page !== 'quota' || demo) return;
  showQuotaView('feed-setup');
  const field=$('#setup-command');
  $('#setup-info').textContent='只接收独立来源转发的 account/rateLimits/updated 或带时间戳的 token_count。在线查询请返回额度页点 Codex。';
  field.value=data?.codex || '';
  field.hidden=!field.value;
  $('#setup-status').dataset.error=String(!field.value);
  $('#setup-status').textContent=!field.value ? '当前命令不可用，请检查应用位置和文件。' :
    (field.value.startsWith('node ') ? '此入口需要本机 Node' : '包内命令')+' · 点按全选，移动应用后请更新路径';
};
$('#setup-command').onclick = event => event.currentTarget.select();
function backToFeeds() {
  showQuotaView('feed-guide');
  $('#feed-help').focus({ preventScroll:true });
}
$('#setup-back').onclick = backToFeeds;
$('#alert-config').onclick = () => showQuotaView($('#alert-settings').hidden ? 'alert-settings' : 'meters');
$('#source-state').onclick = () => showQuotaView('source-guide');
$('#source-back').onclick = () => showQuotaView();
$('#feed-config').onclick = () => { if (!demo) showQuotaView('feed-guide'); };
$('#feed-back').onclick = () => showQuotaView('source-guide');
$('#source-refresh').onclick = () => refreshUsage();
function openBalance() {
  if (demo || display.balance==='off') return;
  showQuotaView('balance-guide');
  $('#balance-toggle').focus({preventScroll:true});
}
$('#balance-config').onclick = openBalance;
api.onBalanceReceipt(() => {
  if (demo || display.balance==='off') return;
  selectedProvider='aihubmix';
  showQuotaView('balance-guide');
  void refreshUsage();
});
$('#display-account').onclick = openBalance;
for (const option of all('.segments [data-provider]')) option.onclick=()=>{
  if (balance.state!=='off') return;
  selectedProvider=option.dataset.provider;
  renderBalance();
};
$('#balance-back').onclick = () => showQuotaView('source-guide');
$('#balance-refresh').onclick = async () => {
  await refreshUsage();
  if (!$('#balance-guide').hidden && balance.state !== 'off') {
    $('#balance-refresh').textContent = '已检查';
    setTimeout(()=>{ $('#balance-refresh').textContent = '刷新快照'; },900);
  }
};
for (const option of all('[data-balance]')) option.onclick = () => {
  const choice = option.dataset.balance;
  alertPrefs[selectedProvider] = choice === 'both' ? choice : Number(choice);
  for (const other of all('[data-balance]')) other.setAttribute('aria-pressed',String(other===option));
  accountAlerts(balance, Date.now(), alertPrefs[selectedProvider]);
  reconcileQuota(Date.now());
};
for (const group of all('[data-service]')) {
  const id = group.dataset.service;
  for (const [label, value] of [['余 20%', 20], ['余 5%', 5], ['双档', 'both'], ['仅耗尽', 0], ['静音', -1]]) {
    const button = element('button', '', label);
    button.setAttribute('aria-pressed', String(value === alertPrefs[id]));
    button.onclick = () => {
      alertPrefs[id] = value;
      reconcileQuota(Date.now());
      for (const item of group.children) item.setAttribute('aria-pressed', String(button === item));
    };
    group.append(button);
  }
}
let request = 0, sources = {}, expiryTimer;
const alerts = quotaAlerts();
function level(left) {
  return left === null ? 'unknown' : left <= 8 ? 'danger' : left <= 20 ? 'warn' : 'normal';
}

function meterRow(period, now, countdown=false) {
  const left = remaining(period, now);
  const row = element('div', 'quota-row');
  row.dataset.level = level(left);
  const line = element('div', 'line');
  const fill = element('div');
  fill.style.setProperty('--fill', String((left ?? 0) / 100));
  line.append(fill);
  const label = periodLabel(period?.windowMinutes);
  const used = left === null ? '' : '已用 ' + remainingText(period.usedPercent);
  const value = left === null ? '—' : left === 0 ? '已用尽' : '剩余 ' + remainingText(left);
  const note = !period ? '未接入' : left === null ? '待更新' : formatReset(period.resetsAt);
  const time=element('time','',note);
  if (countdown && left!==null) {
    time.dataset.reset=String(period.resetsAt);
    time.title=note;
  }
  row.append(element('span', '', label), line, element('span', 'used', used), element('strong', '', value), time);
  if (left !== null) row.title = label + ' · 已用 ' + period.usedPercent + '%';
  return row;
}

let countdownTimer;
function updateCountdown() {
  countdownTimer=clearTimer(countdownTimer);
  const now=Date.now(), ear=$('#ear-codex');
  let next=Infinity;
  function text(at) {
    const value=resetCountdown(at,now);
    if (value) {
      const unit=at-now<=3600000 ? 1000 : 60000;
      next=Math.min(next,((at-now-1)%unit)+1);
    }
    return value;
  }
  const at=Number(ear.dataset.reset);
  const duration=text(at);
  if (duration) {
    ear.title=ear.dataset.label+' · '+duration+' · '+formatReset(at);
    ear.setAttribute('aria-label',ear.title);
  } else if (ear.dataset.label) {
    ear.title=ear.dataset.label;
    ear.setAttribute('aria-label',ear.title);
  }
  for (const row of all('#meters time[data-reset]')) {
    const delta=text(Number(row.dataset.reset));
    row.textContent=delta || '待更新';
  }
  if (duration && codexQuery.state==='ready' && !demo) {
    $('#codex-info').textContent=ear.dataset.period+' · '+duration+'（'+formatReset(at).replace(' 重置','')+'）';
  }
  // 只更新文本，不增加联网请求或重建正在交互的按钮。
  if (Number.isFinite(next)) countdownTimer=setTimeout(updateCountdown,next+8);
}

function renderWallet(cards,now) {
  const wallet=$('#ear-balance');
  const stopped=lastBalanceStop();
  const show=!demo && display.balance!=='off' && (balance.state!=='off' || !!stopped);
  const live=show && balanceAt(balance,now).state==='ready';
  const band=live ? balanceBand(balance,now,'both') : null;
  wallet.hidden=!live || display.balance!=='island';
  wallet.dataset.level=band===null?'normal':band===5?'warn':'danger';
  const amount=wallet.hidden?'—':compactBalance(balance);
  wallet.querySelector('.ear-value').textContent=amount;
  wallet.dataset.wide=String(amount.length>5);
  wallet.title=wallet.hidden?'':providerName()+' 账户余额 · '+accountText(balance)+(balance.online?' · 在线查询':' · 本机快照');
  wallet.setAttribute('aria-label',wallet.title);
  if (!show) return;
  const value=stopped ? ({form:'未提交',pending:'已中断',ready:'已清除',failed:'查询失败',expired:'已过期'}[stopped.phase]) :
    live ? accountText(balance) : balance.state==='pending'?'查询中':
    balance.online && balance.state==='failed' ? (interruptions.form?'未提交':'查询失败') : '余额未知';
  const name=stopped?'AIHubMix':providerName();
  const card=element('div','quota-card wallet-card');
  const row=element('div','balance-entry');
  const button=element('button','',name+' 余额 · '+value+' ›');
  button.id='balance-open';
  button.dataset.low=String(band!==null);
  button.setAttribute('aria-controls','balance-guide');
  button.onclick=()=>{ if(stopped) selectedProvider='aihubmix'; openBalance(); };
  row.append(button);
  const origin=stopped ? interruptionLabel[stopped.reason] : balance.online?'在线查询':'本机快照';
  card.append(row,element('span','hint',origin+' · '+(live?'账户美元余额':$('#balance-state').textContent)));
  cards.push(card);
}
function renderQuota() {
  const now = Date.now();
  const cards = [];
  const codex=$('#ear-codex');
  delete codex.dataset.reset;
  delete codex.dataset.period;
  delete codex.dataset.label;
  codex.hidden=!display.codex;
  if (codex.hidden) {
    codex.removeAttribute('title');
    codex.removeAttribute('aria-label');
    codex.querySelector('.ear-value').textContent='';
    codex.dataset.level='unknown';
  }
  for (const tool of tools) {
    const ear = $('#ear-' + tool.id);
    const querying=!demo && tool.id==='codex' && codexQuery.state!=='off';
    const online=querying && codexQuery.state==='ready';
    const {left,single}=online ? accountRemainder(tool,now) : {left:tightest(tool,now)};
    const source = !demo && sources[tool.id];
    ear.dataset.level=level(left);
    const origin=demo?'demo':querying?'online':source?.kind==='feed'?'feed':'local';
    const sourceLabel={demo:'模拟',feed:'上报',local:'本地',online:'在线'}[origin];
    ear.dataset.origin=origin;
    ear.querySelector('small').textContent=querying && !online ? (codexQuery.state==='pending'?'查询':'待查') : sourceLabel;
    ear.querySelector('.ear-value').textContent=remainingText(left);
    ear.title =
      querying ? 'Codex · '+(online?'在线 · '+(left===null?'等待更新':(single?'单周期剩余 ':'最低剩余 ')+remainingText(left)):codexStatus()) :
      tool.name + ' · '+sourceLabel+' · ' + (left === null ? '额度未知' : '最低剩余 ' + remainingText(left));
    ear.setAttribute('aria-label', ear.title);
    if (tool.id==='codex' && left!==null) {
      const period=limitingPeriod(tool,now);
      if (period) {
        ear.dataset.label=ear.title;
        ear.dataset.reset=String(period.resetsAt);
        ear.dataset.period=periodLabel(period.windowMinutes);
      }
    }
    const card = element('div', 'quota-card');
    const head = element('div', 'quota-head');
    const logo = glyph(tool.id, 'peek-glyph ' + tool.id);
    const sampled = source?.updatedAt ? resetTimeFormat.format(source.updatedAt) +
      (source.kind === 'feed' ? ' 上报  ·  ' : ' 快照  ·  ') : '';
    const context = tool.context === null ? '上下文 —' : '上下文已用 ' + (tool.estimated ? '约 ' : '') +
      new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(tool.context) + '%';
    const title=element('strong','',tool.name);
    if (!demo) {
      const open=element('button','usage-open');
      open.id='codex-open';
      open.setAttribute('aria-label','Codex 额度查询');
      open.setAttribute('aria-controls','codex-guide');
      open.append(title);
      open.onclick=()=>{
        showQuotaView('codex-guide');
        $('#source-back').focus({preventScroll:true});
      };
      head.append(logo,open);
    } else head.append(logo,title);
    if (tool.task) head.append(element('span', 'task-state', '任务' + tool.task));
    const liveNote=online && source?.updatedAt ? clockWithSeconds.format(source.updatedAt)+' · '+
      (codexQuery.next?'每 5 分钟刷新':'在线查询') : codexStatus();
    head.append(element('span', querying?'online-source':'',querying?liveNote:sampled+context));
    card.append(head);
    if (!tool.quota) {
      const message = querying ? (codexQuery.state==='failed' ? codexFailures[codexQuery.error] || codexFailures.unavailable :
        codexQuery.state==='pending'?'正在读取 Codex 额度…':
        codexQuery.next?'旧额度已撤下，等待自动刷新':'额度已过期 · 点 Codex 重新查询') :
        source?.state === 'ready' ? '尚未接入额度数据' :
        { expired: '采样已过期 · 等待更新', invalid: '数据无效 · 请检查格式' }[source?.state];
      const hint=element('span','hint',message || (demo?'尚未接入额度数据':interruptions.codex ?
        interruptionLabel[interruptions.codex]+'后已停用 · 点 Codex 查询':'尚未接入额度数据 · 点 Codex 查询'));
      card.append(hint);
    } else if (online && single) {
      const period=limitingPeriod(tool,now);
      card.append(meterRow(period,now,true),element('span','reset-date','重置时间 · '+formatReset(period.resetsAt).replace(' 重置','')));
    } else {
      card.append(meterRow(tool.quota.primary, now,tool.id==='codex'), meterRow(tool.quota.secondary, now,tool.id==='codex'));
    }
    cards.push(card);
  }
  renderWallet(cards,now);
  api.syncEars();
  if (!cards.length) {
    const empty=element('div','quota-card quota-empty');
    const enable=element('button','add','显示设置 ›');
    enable.id='open-display';
    enable.onclick=()=>showQuotaView('alert-settings');
    empty.append(element('strong','',demo?'Codex 已隐藏':'暂无显示中的额度'),enable);
    cards.push(empty);
  }
  const refocus = document.activeElement?.id;
  $('#meters').classList.toggle('solo',cards.length===1);
  $('#meters').replaceChildren(...cards);
  updateCountdown();
  if (['balance-open','open-display','codex-open'].includes(refocus)) $('#'+refocus)?.focus({preventScroll:true});
  all('#scenarios button').forEach((button, i) => button.setAttribute('aria-pressed', String(i === stage)));
}
SCENARIOS.forEach((name, index) => {
  const button = element('button', '', name);
  button.onclick = () => {
    if (index === 0 && stage !== 0) cycleStart = Math.max(cycleStart + 1, Date.now());
    if (stage !== index) toast.hidden = true;
    stage = index;
    tools = visibleTools(demoTools(stage, cycleStart));
    renderQuota();
    const notice = alerts(tools, Date.now())[0];
    if (notice) {
      const text = notice.level === 'empty' ? '已用尽' : '仅剩 ' + remainingText(notice.left);
      showNotice('模拟 · ' + notice.provider + ' ' + text, level(notice.left));
    }
  };
  $('#scenarios').append(button);
});
async function refreshUsage() {
  if (demo) return renderQuota();
  const id = ++request;
  const result = await api.usage().catch(() => ({ state: 'invalid' }));
  if (demo || id !== request) return;
  displaySample(result?.display ? result : {state:'invalid',display:{codex:false,balance:'off',error:true}});
}
function visibleTools(items) { return items.filter(t=>display.codex || t.id!=='codex'); }
function renderSources(now, feedStates) {
  const details = tools.map(tool => {
    const source = sources[tool.id];
    const row = element('div', 'source-row');
    const single = 'usage-' + tool.id + '.json';
    const valid = source?.state === 'ready';
    const file = source?.kind==='account'?'Codex 在线查询':!valid ? '' : source.kind === 'feed' ? '独立上报事件'
      : source.kind === 'single' ? single : 'usage.json';
    const feed = feedStates[tool.id];
    const detail = { waiting: '等待上报', file: '上报较早', context: '仅上下文', task: '仅任务状态', reset: '周期已重置' }[feed];
    const info = valid ? '采样 ' + clockWithSeconds.format(source.updatedAt) + ' · 有效至 ' + clockWithSeconds.format(source.expiresAt)
      : source?.kind==='account'?codexStatus() : ({ expired: '采样已过期，请提供新数值', invalid: '数据无效，请核对格式' }[source?.state] || '等待数值输入');
    row.append(element('strong', '', tool.name), element('span', '', file || (feed === 'waiting' ? '接收已开启' : single + ' 或 usage.json')),
      element('p', '', info + (detail ? ' · ' + detail : '') + (source?.alternateInvalid ? ' · 另一来源无效' : '')));
    return row;
  });
  $('#source-list').replaceChildren(...details);
  $('#source-last').textContent = clockWithSeconds.format(now) + ' 检查';
}
function displaySample(result) {
  expiryTimer = clearTimer(expiryTimer);
  const now = Date.now();
  const sample = liveSample(result, now);
  interruptions=result.interruptions || {};
  renderDisplay(result.display);
  balance = display.balance==='off' ? {state:'off'} : balanceAt(result.balance,now);
  renderBalance();
  if (balance.expiresAt>now) sample.nextChange=Math.min(sample.nextChange,balance.expiresAt);
  const enabled = updateFeeds(result.feeds, sample.feedStates);
  codexQuery=display.codex && result.codexAccount ? result.codexAccount : {state:'off'};
  if (codexQuery.state==='ready' && sample.sources.codex?.state!=='ready')
    codexQuery={state:'expired',next:codexQuery.next};
  renderCodex();
  $('#feed-note').textContent=enabled && result.feeds?.codex?.state==='waiting'?'等待本机事件转发。仅打开桌面端不会送来数据。':'手动开启仅本次有效。在线查询请点额度页的 Codex。';
  sources = sample.sources;
  tools = sample.tools;
  const status = $('#source-state');
  const gap = localQuotaGap(sample);
  const input = sources.codex?.kind === 'feed' ? '本地输入' : '本地快照';
  status.dataset.state = gap?.state || sample.state;
  status.textContent = sample.state === 'ready' ? gap?.text || input + ' · ' + sample.withQuota + ' / '+tools.length+' 有额度' :
    { missing: '未接入 · 等待本地快照', expired: '快照已过期 · 等待更新', invalid: '快照无效 · 请检查格式' }[sample.state];
  if (enabled && sample.state === 'missing') status.textContent = '已开启 · 等待上报';
  if (sample.state === 'missing' && balance.state !== 'off') {
    status.textContent = providerName()+(balance.state === 'ready' ? (balance.online ? ' · 在线余额' : ' · 本机快照') : ' · 余额未知');
  }
  if (codexQuery.state!=='off') status.textContent='Codex · '+codexStatus();
  renderSources(now, sample.feedStates);
  renderQuota();
  const notices = [...localAlerts(tools, now, alertPrefs), ...accountAlerts(balance,now,alertPrefs[selectedProvider])];
  if (notices.length) notify('quota', quotaMessage(notices), notices);
  reconcileQuota(now);
  if (Number.isFinite(sample.nextChange)) {
    expiryTimer = setTimeout(() => displaySample(result), Math.max(1, sample.nextChange - Date.now()));
  }
}
$('#source').onclick = () => {
  demo = !demo;
  request++;
  expiryTimer = clearTimer(expiryTimer);
  toast.hidden = true;
  $('#source').textContent = demo ? '返回本地' : '查看模拟';
  $('#scenarios').hidden = !demo;
  showQuotaView();
  if (demo) {
    api.stopUsageFeeds();
    interruptions={};
    codexQuery={state:'off'};
    balance = {state:'off'};
    accountAlerts(balance,Date.now(),alertPrefs[selectedProvider]);
    renderBalance();
    updateFeeds();
    renderCodex();
    pendingQuota = [];
    tools = visibleTools(demoTools(stage, cycleStart));
    renderQuota();
  } else {
    tools = visibleTools(localTools(null, Date.now()));
    sources = {};
    renderQuota();
    refreshUsage();
  }
};
renderQuota();
api.onUsageChanged(() => { if (!demo) void refreshUsage(); });
refreshUsage();
setInterval(refreshUsage, 3000);

function iconButton(name, label) {
  const button = element('button', 'round');
  button.title = label;
  button.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  button.append(svg);
  return button;
}
const clips = setupClipboard({
  api, element, iconButton, showNotice, collapse,
  active: () => mode === 'peek' && page === 'clip' && !shrinkDone
});

// ---- 音乐：默认只操作用户选择的本地音频，演示状态单独维护。 ----
function clock(seconds) {
  seconds = Math.floor(seconds);
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}
const tracks = [['暮色轨道', 'Twilight Orbit', 203], ['潮汐回声', 'Tidal Echo', 190], ['松林来信', 'Forest Letters', 229]];
let launchersOpen = false, remoteOpen = false, preferredPlayer = null, choosingPlayer = false, launcherRevision = 0;
let track = 0, playing = false, elapsed = 0, musicTick, musicDemo = false, seeking = false;
const player = new LocalPlayer(() => new AudioContext(), renderPlayer);

function closeRemote() {
  if (!remoteOpen) return;
  remoteOpen = false;
  api.stopControl();
  updateRemote();
  renderPlayer();
}
$('#remote-open').onclick = () => {
  if (page !== 'music' || mode !== 'peek' || musicDemo || launchersOpen) return;
  remoteOpen = true;
  updateRemote();
  renderPlayer();
};
$('#remote-back').onclick = closeRemote;
$('#remote-stop').onclick = () => api.stopControl();
api.onControlState(value => {
  if (remoteOpen) updateRemote(value);
  else if (value.player) api.stopControl();
});

function showLaunchers(open) {
  closeRemote();
  launcherRevision++;
  launchersOpen = open;
  setPlayerChoice(false);
  $('#launchers').hidden = !open;
  $('#launcher').textContent = open ? '返回音乐' : '唤起播放器';
  $('#launcher').setAttribute('aria-expanded', String(open));
  if (open) {
    $('#launch-result').dataset.error = 'false';
    $('#launch-result').textContent = '播放器可能自行联网。仅支持系统或应用程序目录的常见安装位置。';
  }
  renderPlayer();
}
$('#launcher').onclick = () => showLaunchers(!launchersOpen);
function setPlayerChoice(on) {
  choosingPlayer = on;
  $('#set-common').setAttribute('aria-pressed', String(on));
  $('#set-common').textContent = on ? '取消设置' : preferredPlayer ? '修改常用' : '设为常用';
}
$('#set-common').onclick = () => {
  launcherRevision++;
  setPlayerChoice(!choosingPlayer);
  $('#launch-result').dataset.error = 'false';
  $('#launch-result').textContent = choosingPlayer ? '请选择常用播放器。再选同一项可取消，设置时不会启动应用。'
    : '已返回唤起模式 · 播放器可能自行联网';
};
$('#quick-player').onclick = () => {
  if (!preferredPlayer || musicDemo || page !== 'music') return;
  showLaunchers(true);
  preferredPlayer.click();
};
for (const button of all('[data-player]')) {
  button.onclick = async () => {
    if (!launchersOpen || mode !== 'peek' || page !== 'music') return;
    const status = $('#launch-result');
    if (choosingPlayer) {
      preferredPlayer = preferredPlayer === button ? null : button;
      for (const item of all('[data-player]')) item.classList.toggle('preferred', item === preferredPlayer);
      setPlayerChoice(false);
      status.textContent = preferredPlayer ? '本次常用 · ' + button.textContent + '。从音乐页点按打开，播放器可能联网。'
        : '已取消常用播放器';
      renderPlayer();
      return;
    }
    const revision = ++launcherRevision;
    const result = await api.openPlayer(button.dataset.player).catch(() => 'failed');
    if (!launchersOpen || revision !== launcherRevision) return;
    status.dataset.error = String(result !== 'requested');
    status.textContent = result === 'requested' ? '已请求打开 ' + button.textContent + ' · 未接管播放控制' : ({
      missing: '未在常用位置找到该应用，可返回音乐选择本地音频。',
      busy: '正在处理另一次打开请求。',
      blocked: '请在已聚焦的音乐页点击播放器。'
    })[result] || '无法打开播放器，本地队列不受影响。';
  };
}

function updateTimeline() {
  const duration = musicDemo ? tracks[track][2] : player.duration;
  const position = musicDemo ? elapsed : player.position;
  const seek = $('#seek');
  if (!seeking) seek.value = duration ? Math.floor(1000 * position / duration) : 0;
  seek.disabled = !duration;
  seek.style.setProperty('--played', seek.value / 10 + '%');
  $('#elapsed').textContent = clock(seeking ? seek.value * duration / 1000 : position);
  $('#length').textContent = duration ? clock(duration) : '--:--';
}
function renderPlayer() {
  const index = musicDemo ? track : player.index;
  const count = musicDemo ? tracks.length : player.files.length;
  const running = musicDemo ? playing : player.state === 'playing';
  const loading = !musicDemo && player.state === 'loading';
  $('#player').classList.toggle('playing', running);
  $('#player').classList.toggle('empty', !count);
  $('[data-tab="music"]').classList.toggle('busy', running);
  $('#cover').dataset.index = index % 3;
  $('#track-index').textContent = count ? [index + 1, count].map(x => String(x).padStart(2, '0')).join(' / ') : '— / —';
  const name = musicDemo ? tracks[track][0] : player.file?.name.replace(/\.[^.]+$/, '') || '选择本地音频';
  $('#track-title').textContent = name;
  $('#track-title').title = name;
  $('#artist').textContent = musicDemo ? tracks[track][1] : ({
    empty: '选取后按播放 · 仅本次会话', ready: '准备播放', loading: '正在解码…',
    playing: '本地播放中', paused: '已暂停', error: '解码或播放失败 · 请换一首', ended: '播放结束'
  })[player.state];
  $('#music-state').textContent = musicDemo ? '静音模拟 · 未连接系统播放器' :
    count ? '本地队列 · 仅本次' : '未连接系统播放器';
  $('#music-demo').textContent = musicDemo ? '返回本地' : '静音演示';
  $('#player').hidden = launchersOpen || remoteOpen;
  $('#remote-open').hidden = musicDemo;
  $('#remote-panel').hidden = !remoteOpen;
  $('#remote-back').hidden = !remoteOpen;
  $('#music-state').hidden = remoteOpen;
  $('#launcher').hidden = musicDemo || remoteOpen;
  $('#quick-player').hidden = remoteOpen || musicDemo || launchersOpen || !preferredPlayer;
  $('#quick-player').textContent = preferredPlayer ? '打开 ' + preferredPlayer.textContent : '';
  $('#music-demo').hidden = launchersOpen || remoteOpen;
  $('#choose-audio').hidden = remoteOpen || musicDemo || launchersOpen;
  $('#clear-audio').hidden = remoteOpen || launchersOpen || musicDemo || !count;
  $('#play use').setAttribute('href', running || loading ? '#i-pause' : '#i-play');
  $('#play').setAttribute('aria-label', (musicDemo ? '模拟' : '') + (loading ? '取消加载' : running ? '暂停' : '播放'));
  $('#play').disabled = !count;
  $('#prev').disabled = $('#next').disabled = count < 2;
  updateTimeline();
  clearInterval(musicTick);
  if (running) musicTick = setInterval(() => {
    if (musicDemo && ++elapsed >= tracks[track][2]) changeTrack(1);
    else if (page === 'music' && mode === 'peek') updateTimeline();
  }, musicDemo ? 1000 : 250);
}
function changeTrack(delta) {
  seeking = false;
  if (!musicDemo) return player.move(delta);
  track = (track + delta + tracks.length) % tracks.length;
  elapsed = 0;
  renderPlayer();
}
$('#music-demo').onclick = () => {
  player.pause();
  playing = seeking = false;
  musicDemo = !musicDemo;
  renderPlayer();
};
$('#choose-audio').onclick = () => {
  choosingAudio = true;
  closeTimer = clearTimer(closeTimer);
  $('#audio-files').click();
};
$('#audio-files').oncancel = () => { choosingAudio = false; };
$('#audio-files').onchange = event => {
  choosingAudio = false;
  const files = Array.from(event.target.files);
  event.target.value = '';
  if (files.length && !player.select(files)) showNotice('最多 32 首 · 每首需大于 0 且不超过 32 MiB');
};
$('#clear-audio').onclick = () => player.clear();
$('#prev').onclick = () => changeTrack(-1);
$('#next').onclick = () => changeTrack(1);
$('#play').onclick = () => {
  if (!musicDemo) {
    if (player.state === 'playing' || player.state === 'loading') player.pause();
    else player.play();
    return;
  }
  playing = !playing;
  renderPlayer();
};
$('#seek').oninput = () => { seeking = true; updateTimeline(); };
$('#seek').onpointercancel = () => { seeking = false; updateTimeline(); };
$('#seek').onchange = event => {
  seeking = false;
  const fraction = event.target.value / 1000;
  if (musicDemo) elapsed = Math.floor(fraction * tracks[track][2]);
  else player.seek(fraction);
  updateTimeline();
};
renderPlayer();

// ---- 番茄钟：真实计时，只在岛内提示。 ----
const timer = new FocusTimer();
let timerTick, resting = false, rounds = 0, focusDuration = 1500, autoRest = false, trial = false;
$('#auto-rest').onclick = () => {
  autoRest = !autoRest;
  renderTimer();
  showNotice(autoRest ? '专注后自动休息 · 每 4 轮休息 15 分钟' : '自动休息已关闭');
};
function renderTimer() {
  const progress = timer.left / (timer.duration * 10);
  root.dataset.timing = timer.running ? 'running' : progress > 0 && progress < 100 ? 'paused' : 'idle';
  root.style.setProperty('--remaining', progress + '%');
  root.style.setProperty('--timer-color', resting ? 'var(--apricot)' : 'var(--mint)');
  $('#strip').title = root.dataset.timing === 'idle' ? '' : (resting ? '休息 ' : '专注 ') + clock(timer.seconds);
  $('#minutes').disabled = $('#apply-time').disabled = timer.running;
  $('#end-time').hidden = !timer.running;
  if (timer.running) {
    const format = timer.duration % 60 ? clockWithSeconds : resetTimeFormat;
    $('#end-time').textContent = format.format(timer.end) + ' 结束';
  }
  $('#auto-rest').setAttribute('aria-pressed', String(autoRest));
  $('#digits').textContent = clock(timer.seconds);
  $('#arc').setAttribute('stroke-dasharray', progress + ' 100');
  $('#toggle').textContent = timer.running ? '暂停' : timer.left === 0 ? '再来一次' :
    timer.left < timer.duration * 1000 ? '继续专注' : '开始专注';
  $('#phase').textContent = timer.running ? '专注中' : timer.left === 0 ? '专注完成' :
    timer.left < timer.duration * 1000 ? '已暂停' : '番茄专注';
  $('#focus').classList.toggle('resting', resting);
  $('#rounds').textContent = '本次已完成 ' + rounds + ' 轮' + (trial ? ' · 试跑不计入' : '');
  $('#rest').disabled = timer.running;
  $('#rest').textContent = resting ? '返回专注' : '休息 5 分钟';
  if (resting) {
    $('#phase').textContent = timer.running ? '休息中' : timer.left === 0 ? '休息结束' : '休息已暂停';
    $('#toggle').textContent = timer.running ? '暂停' : timer.left === 0 ? '开始专注' : '继续休息';
  }
  $('[data-tab="focus"]').classList.toggle('busy', timer.running);
  for (const button of all('[data-time]')) {
    button.disabled = timer.running;
    button.setAttribute('aria-pressed', String(!resting && timer.duration === Number(button.dataset.time) &&
      (button.dataset.time !== '10' || trial)));
  }
}
function finishTimer(deadline, now) {
  if (!resting && !trial) {
    rounds++;
    if (autoRest) {
      const rest = restAfter(rounds, deadline, now);
      resting = true;
      timer.reset(rest.duration);
      timer.left = rest.remainingMs;
      if (timer.left) {
        timer.toggle(now);
        notify('focus', '专注完成，开始休息 ' + rest.duration / 60 + ' 分钟');
        return;
      }
    }
  }
  notify('focus', resting ? '休息结束，准备下一轮' : '专注完成，休息一下吧');
}
function resetTimer(seconds, isTrial = false) {
  clearInterval(timerTick);
  toast.hidden = true;
  if (seconds !== undefined) {
    focusDuration = seconds;
    trial = isTrial;
  }
  resting = false;
  timer.reset(focusDuration);
  renderTimer();
}
function applyCustom() {
  if (timer.running) return;
  const duration = customDuration($('#minutes').value);
  if (!duration) return showNotice('填分钟或分秒，如 25:30，最长 60 分钟');
  resetTimer(duration);
  $('#minutes').value = '';
  $('#toggle').focus();
}
$('#minutes').onkeydown = event => {
  if (!event.isComposing && event.key === 'Enter') applyCustom();
};
$('#apply-time').onclick = applyCustom;
for (const button of all('[data-time]')) button.onclick = () => resetTimer(Number(button.dataset.time), button.dataset.time === '10');
$('#reset').onclick = () => resetTimer();
$('#rest').onclick = () => {
  if (resting) return resetTimer();
  if (timer.left && timer.left < timer.duration * 1000) return showNotice('请先完成或重置本轮专注');
  resting = true;
  timer.reset(300);
  toggleTimer();
};
$('#toggle').onclick = toggleTimer;
function advanceTimer(toggle) {
  const now = Date.now();
  const deadline = timer.end;
  const finished = toggle ? timer.toggle(now) : timer.tick(now);
  if (finished) finishTimer(deadline, now);
  if (toggle || finished) {
    clearInterval(timerTick);
    if (timer.running) timerTick = setInterval(() => advanceTimer(false), 250);
  }
  renderTimer();
}
function toggleTimer() {
  if (resting && !timer.left) resetTimer();
  advanceTimer(true);
}
api.onWake(() => {
  if (timer.running) advanceTimer(false);
  void refreshUsage();
});
renderTimer();
