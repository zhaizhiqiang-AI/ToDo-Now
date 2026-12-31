'use strict';
// 单独运行。仅本进程合成窗口短暂获得焦点，不触发快捷键、剪贴板或真实账号。
const path=require('node:path');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setTimeout:wait}=require('node:timers/promises');
const {EventEmitter}=require('node:events');

function run() {
  assert.equal(process.platform,'darwin');
  assert.equal(process.arch,'arm64');
  assert.deepEqual(process.argv.slice(2),['--focus-test-window']);
  const {checkedRuntime}=require('./check-staging-ui');
  const runtime=checkedRuntime();
  const stage=require('./mac-preview').makeStage();
  const {env,home}=require('./check-usage').isolate(stage);
  const profile=path.join(home,'profile');
  fs.mkdirSync(profile,{mode:0o700});
  const result=require('node:child_process').spawnSync(runtime,[
    '--user-data-dir='+profile,'--disable-background-networking','--disable-component-update',__filename
  ],{cwd:home,env:{...env,TODO_NOW_FOLD_TRIAL:'isolated'},stdio:['ignore','inherit','inherit'],timeout:20000});
  assert.equal(result.status,0);
  assert.equal(fs.readFileSync(path.join(home,'fold-complete'),'utf8'),'verified');
  assert.equal(fs.readdirSync(profile).some(name=>/^Singleton|\.fifo$/.test(name)),false);
  console.log('PASS 原生窗口退出后无残留锁或管道',stage);
}
async function trial() {
  const {app,BrowserWindow,Menu,screen,session}=require('electron');
  const home=process.env.HOME;
  assert.equal(process.env.TODO_NOW_FOLD_TRIAL,'isolated');
  assert.equal(path.dirname(path.dirname(home)),path.resolve(__dirname,'../.runtime'));
  const profile=path.join(home,'profile');
  assert.equal(app.isPackaged,false);
  assert.equal(app.getPath('userData'),profile);
  for (const name of ['appData','sessionData','crashDumps']) app.setPath(name,profile);
  app.setAppLogsPath(path.join(home,'logs'));
  await app.whenReady();
  app.setActivationPolicy('accessory');
  Menu.setApplicationMenu(null);
  session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!r.url.startsWith('data:')}));
  const display=screen.getPrimaryDisplay();
  const bounds=mode=>require('../main/layout').getIslandLayout(display,mode).bounds;
  const win=new BrowserWindow({...bounds('peek'),show:false,frame:false,transparent:true,
    backgroundColor:'#00000000',resizable:false,movable:false,focusable:true,alwaysOnTop:true,skipTaskbar:true,
    hasShadow:false,hiddenInMissionControl:true,fullscreenable:false,minimizable:false,maximizable:false,
    roundedCorners:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  win.setAlwaysOnTop(true,'screen-saver',1);
  win.setIgnoreMouseEvents(true,{forward:true});
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
    '<body style="background:#17191B;color:white;text-align:center;font:14px system-ui">ToDo Now · 收起测试</body>'));
  let calls=0,visibleHides=0;
  const reasons=[];
  const account=require('../main/codex-account').createCodexAccount({changed(){},read(){
    calls++;
    return {result:{rateLimits:{limitId:'codex',primary:{usedPercent:27,windowDurationMins:300,
      resetsAt:Math.floor(Date.now()/1000)+7200}}}};
  }});
  const events={app,win,wc:win.webContents,power:new EventEmitter(),onInterrupt:why=>reasons.push(why)};
  const lifecycle=require('../main/clipboard-capture').bindInputLifecycle([account],events);
  const timer=setInterval(()=>lifecycle.observeVisibility(win.isVisible()),80);
  win.on('hide',()=>{if(win.isVisible() && !app.isHidden())visibleHides++;});
  win.showInactive();
  await wait(280);
  assert.equal(account.start(true),true);
  await wait(130);
  const first=account.sample();
  assert.equal(first.next-first.updatedAt,300000);
  for(let i=0;i<3;i++){
    win.setBounds(bounds('peek'),false);
    win.show();
    win.focus();
    await wait(240);
    assert.equal(win.isFocused(),true);
    win.setBounds(bounds('live'),false);
    win.setIgnoreMouseEvents(true,{forward:true});
    win.blur();
    await wait(300);
    assert.equal(win.isVisible(),true);
    assert.equal(win.isFocused(),false);
    assert.deepEqual(account.sample(),first);
    assert.equal(calls,1);
    assert.deepEqual(reasons,[]);
  }
  console.log('PASS 原生聚焦和收起三次，刷新计划不变。可见状态收到 hide 次数',visibleHides);
  for(const hide of [()=>win.hide(),()=>app.hide()]) {
    const previous=calls, priorEvents=reasons.length;
    hide();
    await wait(280);
    assert.equal(win.isVisible(),false);
    assert.deepEqual(account.sample(),{state:'off'});
    assert.ok(reasons.length>priorEvents);
    assert.ok(reasons.slice(priorEvents).every(why=>why==='hide'));
    app.show();
    win.showInactive();
    await wait(280);
    assert.equal(win.isVisible(),true);
    assert.deepEqual(account.sample(),{state:'off'});
    // 同一轮应用隐藏可产生多条通知，重显之后不能有任何额外请求。
    assert.equal(calls,previous);
    console.log('PASS 隐藏期间停用通知数',reasons.length-priorEvents,'重显新增查询数',calls-previous);
    if(calls===1) {
      assert.equal(account.start(true),true);
      await wait(100);
      assert.equal(account.sample().state,'ready');
    }
  }
  assert.equal(calls,2);
  clearInterval(timer);
  console.log('PASS 实际隐藏窗口和隐藏应用分别停用，重新显示均未自行查询');
  win.destroy();
  fs.writeFileSync(path.join(home,'fold-complete'),'verified',{mode:0o600,flag:'wx'});
  app.quit();
}
// Electron 的默认入口加载脚本时 require.main 可能仍指向 Electron 的启动器。
if(process.versions.electron && process.env.TODO_NOW_FOLD_TRIAL==='isolated') {
  trial().catch(error=>{console.error(error.stack);require('electron').app.exit(1);});
} else if(require.main===module) run();
