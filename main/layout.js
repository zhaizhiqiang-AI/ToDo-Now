'use strict';

// 来自 Panel 的 getIslandLayout。保持横向画布不动，只改变高度。
const { panelBounds } = require('../platform');
const BODY = Object.freeze({ live: 0, peek: 320, alert: 70 });
// 沿用 Panel 的 NSScreen 辅助区计算方式。只读取几何属性，编号只在主进程用于匹配。
const screenQuery = `
ObjC.import('AppKit');
function run() {
  var screens = $.NSScreen.screens, rows = [];
  for (var i = 0; i < screens.count; i++) {
    try {
      var s = screens.objectAtIndex(i);
      var left = s.auxiliaryTopLeftArea, right = s.auxiliaryTopRightArea;
      rows.push({
        id: ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber')),
        width: s.frame.size.width, left: left.size.width, right: right.size.width,
        height: Math.min(left.size.height, right.size.height)
      });
    } catch (ignored) {}
  }
  return JSON.stringify(rows);
}`;

// 固定脚本和系统路径。仅由正常运行的主进程提供，结果走私有管道，不打印屏幕信息。
function readScreenGeometry(tmp, done) {
  return require('node:child_process').execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', screenQuery], {
    cwd:tmp, env:{HOME:tmp,TMPDIR:tmp+'/',PATH:'/usr/bin:/bin'},
    timeout:3000, maxBuffer:16384, encoding:'utf8'
  },done);
}

function parseGeometry(stdout) {
  const result=new Map(), seen=new Set();
  let rows;
  try { rows=JSON.parse(stdout); } catch { return result; }
  if (!Array.isArray(rows)) return result;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id<0) continue;
    const {id,width,left,right,height}=row;
    if (seen.has(id)) { result.delete(id); continue; }
    seen.add(id);
    if (![width,left,right,height].every(n=>Number.isFinite(n) && n>0)) continue;
    // 只接收居中、两侧有可用空间的开槽。点坐标允许两边有轻微取整差异。
    const notch=Math.ceil(width-left-right);
    if (Math.abs(left-right)<=2 && notch>0 && notch<width/2) result.set(id,{width,notch});
  }
  return result;
}

function getIslandLayout(display, mode, ears, notchWidth) {
  if (!Object.hasOwn(BODY, mode)) throw Error('无效的 ToDo Now 窗口模式');
  const area = display.bounds;
  const strip = panelBounds('darwin', display, false);
  const menuBarHeight = strip.height;
  const screenCenter = area.x + area.width / 2;
  const width = Math.min(464, Math.max(1, area.width - 24));
  const measured = Number.isSafeInteger(notchWidth) && notchWidth>0 && notchWidth<area.width/2;
  const coreWidth = Math.min(width, measured ? notchWidth : strip.width);
  const room = Math.floor((width-coreWidth)/2);
  const leftEarWidth = Math.min(52,room), rightEarWidth = Math.min(62,room);
  const indicatorWidth = Math.min(14,room);
  const indicatorOnly = ears?.left === false && ears.right === false && ears.capturing === true;
  const leftEar = indicatorOnly ? indicatorWidth : ears?.left === false ? 0 : leftEarWidth;
  const rightEar = ears?.right === false ? 0 : rightEarWidth;
  const x = Math.round(screenCenter - width / 2);
  const height = Math.min(menuBarHeight + BODY[mode], area.height);
  // 真正「是岛」的那一块（屏幕坐标）：live 形态下只有刘海 + 耳朵，展开后是整个窗口。
  const hotRect = mode === 'live'
    ? { x: screenCenter - coreWidth / 2 - leftEar, y: area.y, width: leftEar + coreWidth + rightEar, height }
    : { x, y: area.y, width, height };
  return {
    mode,
    bounds: { x, y: area.y, width: Math.round(width), height: Math.round(height) },
    hotRect,
    metrics: {
      mode,
      centerX: screenCenter - x,
      coreWidth, menuBarHeight, leftEarWidth, rightEarWidth, indicatorWidth, width, height,
    },
  };
}


// 折叠时才响应另一块屏的顶栏。跨屏途经顶栏不搬动正在操作的窗口。
function contains(rect, point) {
  return point.x >= rect.x && point.x < rect.x + rect.width &&
    point.y >= rect.y && point.y < rect.y + rect.height;
}

function createScreenDwell(delay = 120, notchWidth = () => undefined) {
  let candidate, since;
  function dwell(mode, currentId, display, point, now, ears) {
    if (mode !== 'live' || display.id === currentId ||
        !contains(getIslandLayout(display, 'live', ears, notchWidth(display)).hotRect, point)) {
      candidate = undefined;
      return false;
    }
    if (candidate !== display.id) {
      candidate = display.id;
      since = now;
    }
    if (now - since < delay) return false;
    candidate = undefined;
    return true;
  }
  dwell.reset = () => { candidate = undefined; };
  return dwell;
}

// 同一份屏幕坐标同时决定窗口位置和悬停状态。只在显式唤起时直接跟随指针。
function createIslandPlacement({ screen, win, checking, windowCheck, onDetach, now = () => performance.now(),
  platform = process.platform, queryGeometry }) {
  let measurements=new Map(), pending, generation=0, closed=false;
  function notchWidth(display) {
    const entry=measurements.get(display.id);
    if (entry && Math.abs(entry.width-display.bounds.width)<=1) return entry.notch;
  }
  const dwell = createScreenDwell(120,notchWidth);
  const ears = { left: true, right: false, capturing: false };
  let mode = 'peek', anchor, anchorId, hotRect, hovering = false;
  function hover(inside) {
    if (inside === hovering) return;
    hovering = inside;
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (mode === 'live' && !windowCheck) {
      if (inside) win.setIgnoreMouseEvents(false);
      else win.setIgnoreMouseEvents(true, { forward: true });
    }
    win.webContents.send('todo-now:hover', inside);
  }
  function reset() {
    dwell.reset();
    hover(false);
  }
  function cancelGeometry() {
    generation++;
    const previous=pending;
    pending=undefined;
    try { previous?.kill(); } catch {}
  }
  function dispose() {
    closed=true;
    cancelGeometry();
    measurements.clear();
  }
  function refreshGeometry(removedId) {
    if (closed || checking || windowCheck || platform!=='darwin' || !queryGeometry) return;
    cancelGeometry();
    const ticket=generation;
    function done(error,stdout) {
      if (ticket!==generation || closed) return;
      generation++;
      pending=undefined;
      if (win.isDestroyed() || win.webContents.isDestroyed()) return;
      const before=anchor && notchWidth(anchor);
      measurements=error ? new Map() : parseGeometry(stdout);
      if (removedId!==undefined) measurements.delete(removedId);
      // 非当前屏的几何也可能改变，作废旧的跨屏悬停。
      dwell.reset();
      if (!anchor || before===notchWidth(anchor)) return;
      if (mode==='live') reset();
      // 画布位置和大小与开槽宽度无关，异步返回时不移动窗口或夺取焦点。
      const layout=getIslandLayout(anchor,mode,ears,notchWidth(anchor));
      hotRect=layout.hotRect;
      win.webContents.send('todo-now:layout',layout.metrics);
    }
    try {
      const child=queryGeometry(done);
      if (ticket===generation) pending=child;
    } catch (error) { done(error); }
  }
  function sync(next = mode, { targetId, removedId } = {}) {
    dwell.reset();
    const displays = screen.getAllDisplays().filter(item => removedId === undefined || item.id !== removedId);
    const current = displays.find(item => item.id === anchorId);
    const target = displays.find(item => item.id === targetId);
    const detached = anchorId !== undefined && !current;
    if (detached) {
      // 不把原屏的展开内容平移至另一屏。先撤销待复制的焦点交还、遮盖隐私页，
      // 再直接按收起尺寸定位，不经 hide/show 或中断已授权的定时刷新。
      reset();
      onDetach();
      next = 'live';
    } else if (targetId !== undefined && !target) {
      // 指针采样和定位之间目标屏已断开。不能在另一块屏上打开剪贴板。
      return false;
    }
    let display = detached ? null : target || current;
    if (!display) {
      const primary = screen.getPrimaryDisplay();
      display = displays.find(item => item.id === primary.id) || displays[0] || primary;
    }
    anchorId = display.id;
    mode = next;
    anchor = display;
    const layout = getIslandLayout(display, mode, ears, notchWidth(display));
    win.setBounds(layout.bounds, false);
    hotRect = layout.hotRect;
    win.setIgnoreMouseEvents(!!windowCheck || (mode === 'live' && !hovering), { forward: true });
    win.webContents.send('todo-now:layout', layout.metrics);
    return !detached;
  }
  function reflow(removedId) {
    // 工作区变化后，折叠热区可能已移出指针。撤下旧悬停，下一次轮询再重新命中。
    if (mode === 'live') reset();
    if (removedId!==undefined) measurements.delete(removedId);
    sync(mode, { removedId });
    refreshGeometry(removedId);
  }
  function poll(active) {
    if (!active) return reset();
    if (!hotRect || checking) return;
    const point = screen.getCursorScreenPoint();
    const nearest = screen.getDisplayNearestPoint(point);
    if (dwell(mode, anchorId, nearest, point, now(), ears) && !sync(mode, { targetId: nearest.id })) return;
    hover(contains(hotRect, point));
  }
  function reveal(tool) {
    const point = checking ? null : screen.getCursorScreenPoint();
    const target = point && screen.getDisplayNearestPoint(point);
    if (!sync('peek', { targetId: target?.id })) return false;
    // 先对齐悬停，再由 show-tool 清掉旧屏移出的收起计时。空搜索框也能保留焦点。
    if (point) hover(contains(hotRect, point));
    win.webContents.send('todo-now:show-tool', tool);
    return true;
  }
  function updateHotRect() {
    dwell.reset();
    // 内容变化只调整收起热区。保持画布位置，不拿聚焦、不重新打开页面。
    if (mode === 'live' && anchor) hotRect = getIslandLayout(anchor, mode, ears, notchWidth(anchor)).hotRect;
  }
  function visibleEars(left, right) {
    if (closed || typeof left !== 'boolean' || typeof right !== 'boolean' ||
        (left === ears.left && right === ears.right)) return;
    ears.left=left;
    ears.right=right;
    updateHotRect();
  }
  function captureChanged(enabled) {
    if (closed || typeof enabled !== 'boolean' || ears.capturing === enabled) return;
    ears.capturing=enabled;
    if (!ears.left && !ears.right) updateHotRect();
  }
  return { sync, reflow, poll, reveal, reset, visibleEars, captureChanged, refreshGeometry, dispose, get mode() { return mode; } };
}

module.exports = { getIslandLayout, BODY, contains, createScreenDwell, createIslandPlacement, readScreenGeometry };
