'use strict';

const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {randomUUID} = require('node:crypto');
const {validKey} = require('./account-query');

// 独立的非持久会话，仅装载一份静态表单。岛页面没有提交或读取凭证的接口。
function createAccountWindow({electron,checking,available,start,failed}) {
  const {BrowserWindow, session, ipcMain}=electron;
  const file=path.resolve(__dirname,'../renderer/account.html');
  const url=pathToFileURL(file).href;
  let current, disposed=false;
  function stop() {
    const active=current?.dialog;
    current=null;
    if (active && !active.isDestroyed()) active.destroy();
  }
  // 提交时保留表单的所有权直至主进程明确接收或记录失败。回调可能同步触发停用或退出。
  function finish(form,reason) {
    if (current!==form || disposed) return;
    form.handled=true;
    try { if (reason) failed(reason); }
    catch {} // 不输出提交内容或回调异常。
    finally { if (current===form) stop(); }
  }
  function submit(event,key,repeat) {
    const form=current;
    if (!form?.ready || form.handled || disposed) return;
    const win=form.dialog;
    try {
      if (win.isDestroyed()) return;
      const wc=win.webContents;
      if (event.sender!==wc || !wc.mainFrame || event.senderFrame!==wc.mainFrame || wc.getURL()!==url) return;
    } catch { return; } // 已脱离的渲染帧无权提交或关闭新表单。
    form.handled=true;
    if (key===null) return stop();
    // 预加载脚本提交时已清空输入并禁用按钮，不能留下无法重试的窗口或悄悄丢掉提交。
    let reason='blocked';
    try {
      if (!validKey(key) || typeof repeat!=='boolean') return finish(form,'invalid');
      if (!checking && (!win.isFocused() || !win.isVisible())) return finish(form,'focus');
      if (!available()) return finish(form,'blocked');
      if (current!==form || disposed || win.isDestroyed()) return;
      reason='rejected';
      if (start(key,repeat)===true) reason=null;
    } catch {} // 只向失败回调交付固定枚举。
    finish(form,reason);
  }
  ipcMain.on('todo-now:account-confirm',submit);
  function open(onShown) {
    if (disposed || current) return;
    const form=current={ready:false,handled:false};
    function reject() {
      if (!form.handled) finish(form,'form');
    }
    try {
      if (!available()) return finish(form,'blocked');
      if (current!==form) return;
      const ses=session.fromPartition('todo-now-account-'+randomUUID(),{cache:false});
      ses.setPermissionRequestHandler((_wc,_type,answer)=>answer(false));
      ses.setPermissionCheckHandler(()=>false);
      ses.webRequest.onBeforeRequest((req,respond)=>respond({cancel:req.url!==url || req.resourceType!=='mainFrame'}));
      const dialog=form.dialog=new BrowserWindow({
        width:420,height:398,title:'ToDo Now · AIHubMix',show:false,alwaysOnTop:true,
        resizable:false,fullscreenable:false,minimizable:false,maximizable:false,
        hiddenInMissionControl:true,backgroundColor:'#141618',
        webPreferences:{session:ses,devTools:false,spellcheck:false,sandbox:true,
          nodeIntegration:false,contextIsolation:true,preload:path.resolve(__dirname,'../preload-account.js')}
      });
      const wc=dialog.webContents;
      wc.setWindowOpenHandler(()=>({action:'deny'}));
      wc.on('will-navigate',event=>event.preventDefault());
      wc.on('will-attach-webview',event=>event.preventDefault());
      wc.once('render-process-gone',reject);
      wc.once('preload-error',reject);
      dialog.once('close',()=>{ form.handled=true; });
      dialog.once('closed',()=>{ if (current===form) current=null; });
      dialog.loadFile(file).then(()=>{
        if (current!==form || form.handled || dialog.isDestroyed()) return;
        form.ready=true;
        if (!checking) {
          dialog.show();
          if (current!==form || form.handled) return;
          dialog.focus();
          if (current===form && !form.handled && dialog.isVisible()) onShown?.();
        }
      }).catch(reject);
    } catch { reject(); }
  }
  return {open,stop,get active(){return !!current;},
    dispose(){disposed=true; stop(); ipcMain.removeListener('todo-now:account-confirm',submit);}};
}

module.exports={createAccountWindow};
