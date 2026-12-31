'use strict';

// TO-DO Panel 的独立岛窗口。只装载本地界面，不导入工作台和后台服务。
const { app, BrowserWindow, Menu, ipcMain, screen, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { getIslandLayout, BODY, createIslandPlacement, readScreenGeometry } = require('./main/layout');

const captureCheck = process.argv.includes('--capture-check');
const adaptersCheck = process.argv.includes('--adapters-check');
const smoke = captureCheck || adaptersCheck || process.argv.includes('--smoke');
const windowCheck = process.argv.includes('--window-check');
// 仅供隐藏检查的第二个进程。必须使用 check-*，即使未找到主实例也不能启动预览。
const forwardingCheck = process.argv.includes('--check-handoff');
const checking = smoke || windowCheck || forwardingCheck;
const { targetTab } = require('./main/routes');
const stagingLaunch = !checking && app.isPackaged && require('./package.json').todoNowStaging === true;
// --aihubmix 只打开空表单。Codex 显式启动方式只在首个实例处理，不转交联网请求。
const openAccount = stagingLaunch && process.argv.includes('--aihubmix');
const codexLaunch = stagingLaunch && process.argv.find(arg=>arg==='--codex-once' || arg==='--codex-live');
const initialTool = openAccount || codexLaunch ? 'quota' : smoke || windowCheck ? null :
  process.argv.filter(x => x.startsWith('--')).map(x => targetTab(x.slice(2))).find(Boolean);
let pendingTool = initialTool, loaded = false;
const page = path.join(__dirname, 'renderer/island.html');
const pageURL = pathToFileURL(page).href;
let profile;
try {
  const requested = app.commandLine.hasSwitch('user-data-dir')
    ? app.commandLine.getSwitchValue('user-data-dir') : undefined;
  profile = require('./main/private-profile').startProfile({
    isPackaged: app.isPackaged, checking, forwarding: forwardingCheck, requested
  });
  if (app.isPackaged && !forwardingCheck) app.commandLine.appendSwitch('user-data-dir', profile);
} catch {
  console.error(app.isPackaged
    ? '预览包需要在可写目录内运行。无法安全使用包旁的 .todo-now，已停止。'
    : '运行目录未隔离，拒绝启动。请用 node launch.js。');
  process.exit(2);
}
app.setName('ToDo Now');
const tmp = path.join(profile, 'tmp');
process.env.TMPDIR = tmp + '/';
app.setPath('temp', tmp);
for (const key of ['appData', 'userData', 'sessionData', 'crashDumps']) app.setPath(key, profile);
app.setAppLogsPath(path.join(profile, 'logs'));
for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-http-cache']) {
  if (!app.commandLine.hasSwitch(flag)) app.commandLine.appendSwitch(flag);
}
// 预览包中只携带明确列出的隔离自检。正常界面不加载自检或替身。
function diagnostic(name) {
  if (!checking) throw Error('检查未开启');
  return require((app.isPackaged ? './checks/' : './tests/') + name);
}

let islandWindow, islandHoverTimer, placement, inputLifecycle;
const inMemorySession = 'todo-now-preview';
function protect(ses) {
  ses.setPermissionRequestHandler((_wc, _request, respond) => respond(false));
  ses.setPermissionCheckHandler(() => false);
  const allowed = new Set(['island.html', 'island.css', 'preview.css', 'island.js',
    'model.mjs', 'local-player.mjs', 'clip-view.mjs', 'adapter-views.mjs', 'agent-usage.mjs', 'clipboard-store.js'].map(name => new URL(name, pageURL).href));
  ses.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !allowed.has(request.url) }));
}
function pollIslandHover() {
  if (islandWindow.isDestroyed()) return;
  const shown=islandWindow.isVisible();
  inputLifecycle.observeVisibility(shown);
  placement.poll(shown && inputLifecycle.available);
}


function focusIsland() {
  if (islandWindow.isDestroyed()) return;
  islandWindow.show();
  islandWindow.focus();
}
// 用户主动唤起时才聚焦。提醒、悬停和验证路径均不抢焦点。
function revealTool(tool) {
  if (inputLifecycle && !inputLifecycle.available) return false;
  if (!loaded) { pendingTool = tool; return; }
  if (islandWindow.isDestroyed() || !placement.reveal(targetTab(tool))) return false;
  if (!checking) focusIsland();
  return true;
}

function isIsland(event) {
  return islandWindow && !islandWindow.isDestroyed() && event.sender === islandWindow.webContents
    && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === pageURL;
}

async function start() {
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  // 让用户通过系统编辑命令主动粘贴。验证窗口不连接系统编辑菜单。
  Menu.setApplicationMenu(checking ? null : Menu.buildFromTemplate([
    { label: 'ToDo Now', submenu: [{ role: 'quit' }] },
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { role: 'cut' },
      { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }
  ]));
  const ses = session.fromPartition(inMemorySession, { cache: false });
  protect(session.defaultSession);
  protect(ses);
  const bounds = getIslandLayout(screen.getPrimaryDisplay(), 'peek').bounds;
  islandWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    focusable: !smoke,
    alwaysOnTop: !smoke,
    skipTaskbar: true,
    hasShadow: false,
    hiddenInMissionControl: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    roundedCorners: false,
    show: false,
    webPreferences: {
      session: ses,
      devTools: false,
      spellcheck: false,
      preload: path.join(__dirname, 'preload-island.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });


  const wc = islandWindow.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-attach-webview', event => event.preventDefault());
  wc.on('render-process-gone', (_event, details) => {
    console.error('渲染进程异常退出', details.reason, details.exitCode);
    app.exit(1);
  });
  const faults = [];
  if (checking) {
    wc.on('console-message', (_event, details) => {
      if (details.level === 'error') faults.push(details.message);
    });
    wc.on('preload-error', (_event, _path, error) => faults.push(error.message));
  }
  if (!smoke) {
    islandWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    islandWindow.on('blur', () => wc.send('todo-now:blur'));
  }
  // 验证模式只构造替身。即使替身失效也不会退回到真实系统接口。
  const fixture = checking ? diagnostic('action-fixtures').createFixture(require('electron').ClipboardItem) : null;
  const adapters = checking ? fixture.adapters : require('./main/system-actions').systemActions(require('electron'));
  const actions = require('./main/actions').createActions(adapters);
  const { createCapture, bindInputLifecycle } = require('./main/clipboard-capture');
  const capture = createCapture({
    source: adapters,
    ...(checking && { interval: 110, imageInterval: 170, timeout: 1200 }),
    send(message) {
      try {
        if (wc.isDestroyed() || wc.getURL() !== pageURL) throw Error('window');
        wc.send('todo-now:capture', message);
      } catch (error) {
        // 向页面报告失败时采集服务会静默停止，热区也须立即撤下。
        placement?.captureChanged(false);
        throw error;
      }
      if (message.phase !== 'entry') placement.captureChanged(capture.enabled);
    }
  });
  const { createClipShortcut, createCopyFocus } = require('./main/clip-shortcut');
  const copyFocus=createCopyFocus({app,win:islandWindow,singleWindow:()=>BrowserWindow.getAllWindows().length===1,
    beforeReturn:()=>shortcut.beginReturn()});
  islandWindow.on('blur',copyFocus.cancel);
  const shortcut = createClipShortcut({
    registry: adapters.shortcuts, reveal: tool => {
      if (prompt.active || !inputLifecycle?.available || islandWindow.isDestroyed()) return false;
      const background=!islandWindow.isFocused() && !app.isActive();
      const opened=revealTool(tool);
      if (background && opened===true) copyFocus.shortcut();
      return opened;
    },
    send: result => wc.send('todo-now:clip-shortcut-result', result)
  });
  function changed() {
    if (!wc.isDestroyed() && wc.getURL() === pageURL) wc.send('todo-now:usage-changed');
  }
  const feeds = require('./main/usage-feed').createUsageFeed({profile,changed,...(checking && {interval:95})});
  const balance = require('./main/usage').createBalanceSource(profile,changed);
  const display = require('./main/display-preferences').createDisplayPreferences(profile);
  // 隔离检查只注入合成响应，不加载子进程适配器。
  const readCodex = checking ? signal=>fixture.codexRequest?.(signal) ?? {error:'blocked'} :
    require('./main/codex-transport').createCodexReader({profile,home:process.env.HOME});
  const {createCodexAccount,createCodexReporter}=require('./main/codex-account');
  let reportCodex=codexLaunch ? createCodexReporter(label=>console.log('ToDo Now codex '+label)) : null;
  const codex = createCodexAccount({
    read:readCodex,changed() {
      changed();
      // 仅命令行显式启动时报告首查和首次刷新状态。不输出原始响应、路径或数值。
      if (reportCodex) queueMicrotask(()=>{
        if (reportCodex && !reportCodex(codex.sample())) reportCodex=null;
      });
    }
  });
  // 网络诊断可能记录请求头。自检只注入替身，常规模式存在 Node 调试输出时关闭查询。
  const accountRequest = checking ? (...args)=>fixture.accountRequest(...args) :
    process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE ? null : require('node:https').request;
  const account = require('./main/account-query').createAccountQuery({changed, request:accountRequest});
  // 只在内存记录中断时所处的步骤和固定原因，不保留密钥、金额或响应。
  const interruptions={};
  function interrupted(reason) {
    placement.reset();
    copyFocus.cancel();
    if (codex.active) interruptions.codex=reason;
    const {state,error}=account.sample();
    if (state!=='off' || prompt.active) {
      interruptions.balance={reason,phase:state==='off'?'form':state};
      if (interruptions.form) interruptions.balance.form=interruptions.form;
      else if (state==='failed') interruptions.balance.failure=error;
      delete interruptions.form;
      // 单独关闭一份尚未提交的表单不会触发 account.changed。
      if (state==='off') Promise.resolve().then(changed);
    }
  }
  function revealReceipt() {
    if (!inputLifecycle.available || prompt.active || account.sample().state==='off' ||
        islandWindow.isDestroyed() || wc.isDestroyed() || wc.getURL()!==pageURL) return;
    if (checking && placement.mode==='peek') wc.send('todo-now:show-tool','quota');
    else revealTool('quota');
    wc.send('todo-now:balance-receipt');
  }
  function formFailed(reason) {
    if (account.sample().state!=='off') return;
    delete interruptions.balance;
    interruptions.form=reason;
    account.unavailable();
    if (reason!=='focus') queueMicrotask(revealReceipt);
  }
  function canQuery() {
    return inputLifecycle?.available && display.sample().balance!=='off' && !capture.enabled &&
      account.sample().state==='off' && !balance.enabled;
  }
  const prompt = require('./main/account-window').createAccountWindow({
    electron:require('electron'),checking,available:canQuery,failed:formFailed,
    start(key,repeat) {
      delete interruptions.balance;
      delete interruptions.form;
      if (!account.start(key,repeat)) return false;
      // 仅对用户本次提交回显。后续定时刷新不抢焦点。
      queueMicrotask(revealReceipt);
      return true;
    }
  });
  function stopBalance(clear=true) {
    if (clear) {
      delete interruptions.balance;
      delete interruptions.form;
    }
    prompt.stop();
    account.stop();
    balance.stop();
  }
  function applyDisplay() {
    const prefs = display.sample();
    if (prefs.balance==='off') stopBalance();
    if (!prefs.codex) {
      delete interruptions.codex;
      codex.stop();
      if (feeds.samples().codex.enabled) feeds.select('codex',false);
    }
    return prefs;
  }
  function startCodex(repeat) {
    if (!inputLifecycle.available || prompt.active || !applyDisplay().codex || codex.sample().state!=='off') return false;
    if (feeds.samples().codex.enabled) feeds.select('codex',false);
    delete interruptions.codex;
    return codex.start(repeat);
  }
  const control = require('./main/music-control').createMusicControl({
    driver: checking ? fixture.transport : require('./main/music-native').createNativeTransport(profile, {
      packaged: app.isPackaged, resourcesPath: process.resourcesPath
    }),
    ...(checking && { commandMs: 900, prepareMs: 600 }),
    report: result => {
      if (!wc.isDestroyed() && wc.getURL() === pageURL) wc.send('todo-now:control-state', result);
    }
  });
  function conceal() {
    if (!wc.isDestroyed() && wc.getURL() === pageURL) wc.send('todo-now:conceal-clips');
  }
  placement = createIslandPlacement({
    screen, win: islandWindow, checking, windowCheck,
    queryGeometry: !checking && process.platform==='darwin' ? done=>readScreenGeometry(tmp,done) : undefined,
    onDetach() {
      shortcut.cancelReturn();
      conceal();
      control.stop();
      copyFocus.release(false);
    }
  });
  islandWindow.once('closed',placement.dispose);
  inputLifecycle = bindInputLifecycle([capture, shortcut, feeds, balance, prompt, account, codex, control], {
    onInterrupt:interrupted,
    app, win: islandWindow, wc, power: checking ? fixture.power : require('electron').powerMonitor,
    conceal,
    wake() {
      if (!wc.isDestroyed() && wc.getURL() === pageURL) wc.send('todo-now:wake');
    }
  });
  // 先由生命周期处理隐藏、停用与遮盖。真实隐藏时快捷键已被停用，不会再唤起。
  islandWindow.on('hide',shortcut.settleReturn);
  islandWindow.on('focus',shortcut.cancelReturn);
  const canAct = event => inputLifecycle.available && isIsland(event) && placement.mode === 'peek' &&
    (smoke || (!checking && islandWindow.isVisible() && islandWindow.isFocused()));
  ipcMain.on('todo-now:display', (event,key,value) => {
    if (!canAct(event) || prompt.active) return;
    display.set(key,value);
    applyDisplay();
    changed();
  });
  ipcMain.on('todo-now:codex-account',(event,action)=>{
    if (!isIsland(event)) return;
    if (action==='stop') { delete interruptions.codex; return codex.stop(); }
    if (canAct(event) && (action==='once' || action==='live')) startCodex(action==='live');
  });
  ipcMain.on('todo-now:usage-select', (event, id, enable, intent) => {
    if (!isIsland(event) || id!=='codex' || typeof enable!=='boolean' || intent!==undefined) return;
    if (!enable) return feeds.select(id,false);
    if (!canAct(event) || prompt.active || !display.sample().codex || codex.sample().state!=='off') return;
    feeds.select(id,true);
  });
  ipcMain.on('todo-now:balance-select', (event, enable, provider) => {
    if (enable === true && canAct(event) && !prompt.active && display.sample().balance!=='off' &&
        account.sample().state==='off') {
      delete interruptions.balance;
      balance.start(provider);
    }
    if (enable === false && isIsland(event)) stopBalance();
  });
  function openAccountWindow(onShown) {
    if (!inputLifecycle.available || prompt.active || balance.enabled || display.sample().balance==='off' ||
        account.sample().state!=='off') return;
    if (!accountRequest) return formFailed('blocked');
    if (capture.enabled) capture.stop('interrupted');
    prompt.open(onShown);
  }
  ipcMain.on('todo-now:account-open', event => { if (canAct(event)) openAccountWindow(); });
  ipcMain.on('todo-now:usage-stop', event => {
    if (!isIsland(event)) return;
    interrupted('demo');
    feeds.stop('interrupted');
    stopBalance(false);
    codex.stop();
  });
  ipcMain.on('todo-now:control-enable', (event, id) => { if (canAct(event)) void control.enable(id); });
  ipcMain.on('todo-now:control-command', (event, id, command) => {
    if (canAct(event)) void control.run(id, command);
  });
  ipcMain.on('todo-now:control-stop', event => { if (isIsland(event)) control.stop(); });
  islandWindow.on('blur', () => control.stop('interrupted'));
  ipcMain.on('todo-now:capture-start', event => {
    if (canAct(event) && !prompt.active && capture.start()) return;
    if (isIsland(event) && !capture.enabled)
      wc.send('todo-now:capture', { phase: 'blocked', reason: capture.writing ? 'writing' : 'inactive' });
  });
  ipcMain.on('todo-now:capture-stop', event => { if (isIsland(event)) capture.stop(); });
  ipcMain.on('todo-now:capture-discard', (event,id) => {
    if (isIsland(event) && Number.isSafeInteger(id)) capture.discard(id);
  });
  ipcMain.on('todo-now:clip-shortcut', (event, name) => {
    if (canAct(event) && (!prompt.active || name==='off')) shortcut.select(name);
  });
  ipcMain.handle('todo-now:open-player', (event, id) => canAct(event) ? actions.openPlayer(id) : 'blocked');
  ipcMain.handle('todo-now:copy', async (event, value) => {
    if (!canAct(event) || prompt.active) return false;
    if (capture.writing) return 'busy';
    const finish=copyFocus.begin();
    const result=await capture.copying(value, canWrite => actions.copy(value, canWrite));
    finish(result);
    return result;
  });
  const { readUsage, localUsageCommands } = require('./main/usage');
  ipcMain.handle('todo-now:usage-setup', event =>
    canAct(event) ? localUsageCommands(__dirname, require('./package.json')) : null);
  ipcMain.handle('todo-now:usage', event => {
    if (!isIsland(event)) return null;
    const now = Date.now();
    const prefs=applyDisplay(), online=account.sample(), reading=codex.sample();
    const {data:quotaData,...connection}=reading;
    const inputs=feeds.samples(now);
    return {...readUsage(profile, now, inputs, prefs, reading), display:prefs, interruptions,
      codexAccount:connection,
      balance:online.online ? online : balance.sample(now)};
  });
  ipcMain.on('todo-now:ears', (event, left, right) => {
    if (isIsland(event)) placement.visibleEars(left, right);
  });
  ipcMain.handle('todo-now:mode', (event, mode, copied, escaped) => {
    if (!isIsland(event) || typeof mode !== 'string' || !Object.hasOwn(BODY, mode)) return false;
    if (mode !== 'peek') control.stop();
    if (!placement.sync(mode)) return false;
    if (mode === 'live') {
      const canReturn=inputLifecycle.available && !prompt.active;
      copyFocus.release(canReturn && copied===true,canReturn && escaped===true);
    }
    else copyFocus.cancel();
    return true;
  });
  ipcMain.on('todo-now:quit', event => { if (isIsland(event)) app.quit(); });
  await islandWindow.loadFile(page);
  loaded = true;
  if (inputLifecycle.available) changed();
  placement.sync();
  if (adaptersCheck) {
    await diagnostic('adapters-check')({ app, win: islandWindow, profile, faults, fixture, revealTool, feeds, focusIsland, startCodex });
    app.quit();
    return;
  }
  if (captureCheck) {
    await diagnostic('capture-check')({ app, win: islandWindow, profile, faults, fixture, revealTool, capture });
    app.quit();
    return;
  }
  if (smoke) {
    await diagnostic('smoke')({ app, win: islandWindow, profile, faults, fixture, revealTool });
    app.quit();
    return;
  }
  if (windowCheck) {
    // 可见性检查仅在自己的非激活窗口内进行，不接管鼠标，不捕获桌面。
    islandWindow.setIgnoreMouseEvents(true);
    islandWindow.showInactive();
    await diagnostic('window-check')({ app, win: islandWindow, profile, faults, fixture, startCodex,
      display: screen.getPrimaryDisplay() });
    return;
  }
  if (pendingTool) revealTool(pendingTool);
  else islandWindow.showInactive();
  if (openAccount) openAccountWindow(()=>console.log('ToDo Now account window ready'));
  if (codexLaunch && !startCodex(codexLaunch==='--codex-live')) {
    reportCodex=null;
    console.log('ToDo Now codex blocked');
  }
  islandHoverTimer = setInterval(pollIslandHover, 80);
  placement.refreshGeometry();
  for (const change of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(change, (_event, display) => {
      if (!islandWindow.isDestroyed()) placement.reflow(change === 'display-removed' ? display.id : undefined);
    });
  }
}

if (!app.requestSingleInstanceLock({ tool: initialTool || '' })) app.quit();
else if (forwardingCheck) {
  console.error('未能复用本次检查的实例锁，已停止。');
  app.exit(1);
}
else {
  if (checking) setTimeout(() => { console.error('验证超时'); app.exit(1); }, smoke ? 90000 : 15000).unref();
  app.whenReady().then(start).catch(error => { console.error(error); app.exit(1); });
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (!windowCheck) revealTool(targetTab(data?.tool));
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => clearInterval(islandHoverTimer));
}
