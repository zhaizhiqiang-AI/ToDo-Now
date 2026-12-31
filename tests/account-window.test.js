'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {pathToFileURL}=require('node:url');
const {createAccountWindow}=require('../main/account-window');
const {createAccountQuery}=require('../main/account-query');

const channel='todo-now:account-confirm';
const input='synthetic-test-only';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// 不加载 Electron、表单或系统会话。所有事件由内存替身发出，提交仅使用合成字符串。
function rig(options={}) {
  const calls=[],failures=[],windows=[],sessions=[];
  const ipcMain=new EventEmitter();
  const session={fromPartition(name,settings){
    const ses={name,settings,
      setPermissionRequestHandler(fn){this.request=fn;},
      setPermissionCheckHandler(fn){this.check=fn;},
      webRequest:{onBeforeRequest(fn){this.before=fn;}}
    };
    sessions.push(ses);
    return ses;
  }};
  class BrowserWindow extends EventEmitter {
    constructor(settings) {
      super();
      this.settings=settings;
      this.webContents=Object.assign(new EventEmitter(),{
        mainFrame:{},getURL:()=>this.url,setWindowOpenHandler(fn){this.open=fn;}
      });
      windows.push(this);
    }
    loadFile(file) {
      this.url=pathToFileURL(file).href;
      return options.load?.() ?? Promise.resolve();
    }
    isDestroyed(){return !!this.closed;}
    isFocused(){return !!this.focused;}
    isVisible(){return !!this.visible;}
    show(){this.visible=true;}
    focus(){this.focused=true;}
    destroy() {
      calls.push('destroy');
      this.closed=true;
      this.emit('closed');
      options.destroy?.();
    }
    send(key=input,repeat=false,extra={}) {
      const wc=this.webContents;
      ipcMain.emit(channel,{sender:wc,senderFrame:wc.mainFrame,...extra},key,repeat);
    }
  }
  const prompt=createAccountWindow({
    electron:{BrowserWindow,session,ipcMain},checking:!!options.checking,
    available:()=>options.available ? options.available() : true,
    start(key,repeat) {
      calls.push(['start',prompt.active,windows.at(-1).isDestroyed(),key===input,repeat]);
      return options.start ? options.start(key,repeat) : true;
    },
    failed(...args) {
      failures.push(args);
      calls.push(['failed',prompt.active,windows.at(-1)?.isDestroyed()]);
      options.failed?.(...args);
    }
  });
  async function open() {prompt.open(()=>calls.push('shown')); await tick(); return windows.at(-1);}
  return {prompt,calls,failures,windows,sessions,ipcMain,open};
}

test('先提交后销毁，销毁导致失焦或门禁改变也不能吞掉提交，同步重入和迟到事件只处理一次',async()=>{
  for (const repeat of [false,true]) {
    let available=true;
    const r=rig({available:()=>available,destroy:()=>{available=false;},start:()=>{
      win.send(input,!repeat);
      win.webContents.emit('render-process-gone');
      r.prompt.open();
      return true;
    }});
    const win=await r.open();
    win.send(input,repeat);
    win.send();
    assert.equal(r.windows.length,1);
    assert.deepEqual(r.calls,['shown',['start',true,false,true,repeat],'destroy']);
    assert.equal(r.prompt.active,false);
    assert.deepEqual(r.failures,[]);
  }
});

test('提交时不可用、隐藏、失焦、非法值、拒绝和异常均明确报告，错误只传枚举',async()=>{
  for (const [kind,expected] of [
    ['revoked','blocked'],['gate-error','blocked'],['hidden','focus'],['blur','focus'],
    ['key','invalid'],['repeat','invalid'],['refused','rejected'],['throws','rejected']
  ]) {
    const options={};
    const r=rig(options),win=await r.open();
    if (kind==='revoked') options.available=()=>false;
    if (kind==='gate-error') options.available=()=>{throw Error(input);};
    if (kind==='hidden') win.visible=false;
    if (kind==='blur') win.focused=false;
    if (kind==='refused') options.start=()=>false;
    if (kind==='throws') options.start=()=>{throw Error(input);};
    options.failed=()=>{win.send(); throw Error(input);};
    win.send(kind==='key' ? 'bad key' : input,kind==='repeat' ? 1 : false);
    assert.deepEqual(r.failures,[[expected]],kind);
    assert.deepEqual(r.calls.slice(-2),[['failed',true,false],'destroy'],kind);
    assert.equal(r.calls.some(item=>item[0]==='start'),expected==='rejected',kind);
    assert.equal(r.prompt.active,false);
  }
});

test('取消、系统关闭、强制停用和销毁不发起查询，不把预加载的迟到错误算作用户失败',async()=>{
  for (const action of ['cancel','manual','stop','dispose']) {
    const r=rig(),win=await r.open();
    if (action==='cancel') win.send(null);
    if (action==='manual') {
      win.emit('close');
      win.send();
      win.emit('closed');
    }
    if (action==='stop') r.prompt.stop();
    if (action==='dispose') r.prompt.dispose();
    win.webContents.emit('preload-error');
    win.send();
    assert.equal(r.prompt.active,false);
    assert.deepEqual(r.failures,[]);
    assert.deepEqual(r.calls,action==='manual' ? ['shown'] : ['shown','destroy']);
    r.prompt.dispose();
    assert.equal(r.ipcMain.listenerCount(channel),0);
    r.prompt.open();
    assert.equal(r.windows.length,1);
  }
});

test('仅接收已加载、正确文件和主帧的 IPC，拒绝旧窗口或其他来源提交及取消',async()=>{
  const r=rig();
  r.prompt.open();
  const old=r.windows[0];
  old.send();
  r.prompt.stop();
  const win=await r.open();
  old.send(); old.send(null);
  for (const override of [{sender:{}},{senderFrame:{}},{senderFrame:null}]) {
    win.send(input,false,override); win.send(null,false,override);
  }
  const url=win.url;
  win.url+='?other';
  win.send();
  win.url=url;
  assert.equal(r.prompt.active,true);
  assert.deepEqual(r.calls,['destroy','shown']);
  win.send();
  assert.deepEqual(r.calls.slice(-2),[['start',true,false,true,false],'destroy']);
  assert.deepEqual(r.failures,[]);
});

test('门禁或启动回调中同步停用后不能继续查询或误关下一份表单',async()=>{
  for (const phase of ['gate','start']) {
    const options={},r=rig(options),old=await r.open();
    const replace=()=>{
      delete options.available;
      delete options.start;
      r.prompt.stop();
      r.prompt.open();
      return phase==='gate';
    };
    if (phase==='gate') options.available=replace;
    else options.start=replace;
    old.send();
    await tick();
    assert.equal(r.windows.length,2);
    assert.equal(r.prompt.active,true);
    assert.equal(r.calls.filter(item=>item[0]==='start').length,phase==='gate' ? 0 : 1);
    assert.deepEqual(r.failures,[]);
    r.prompt.stop();
  }
});

test('独立临时会话禁权限、弹窗、外部导航和子资源，隐藏自检也只能用传入替身',async()=>{
  const r=rig({checking:true}),win=await r.open();
  const prefs=win.settings.webPreferences, ses=prefs.session;
  assert.match(ses.name,/^todo-now-account-/);
  assert.deepEqual(ses.settings,{cache:false});
  assert.equal(ses.check(),false);
  ses.request(null,'clipboard-read',allowed=>assert.equal(allowed,false));
  for (const [url,resourceType,cancel] of [
    [win.url,'mainFrame',false],[win.url,'script',true],['https://invalid.test/','mainFrame',true]
  ]) ses.webRequest.before({url,resourceType},decision=>assert.deepEqual(decision,{cancel}));
  assert.equal(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && !prefs.devTools,true);
  assert.deepEqual(win.webContents.open(),{action:'deny'});
  assert.equal(win.isVisible(),false);
  win.send();
  assert.deepEqual(r.calls,[['start',true,false,true,false],'destroy']);
  await r.open();
  assert.notEqual(ses.name,r.sessions[1].name);
  r.prompt.stop();
});

test('表单自身失败和打开时门禁关闭均不发起查询，过期窗口错误不会影响新表单',async()=>{
  for (const event of ['preload-error','render-process-gone','load','blocked']) {
    const options={};
    if (event==='load') options.load=()=>Promise.reject(Error(input));
    if (event==='blocked') options.available=()=>false;
    const r=rig(options),win=await r.open();
    if (r.prompt.active) win.webContents.emit(event,Error(input));
    assert.equal(r.prompt.active,false);
    assert.deepEqual(r.failures,[[event==='blocked' ? 'blocked' : 'form']]);
    assert.equal(r.calls.some(item=>item[0]==='start'),false);
    delete options.load;
    delete options.available;
    const fresh=await r.open();
    win?.webContents.emit('render-process-gone');
    assert.equal(fresh.isDestroyed(),false);
    assert.equal(r.failures.length,1);
    r.prompt.stop();
  }
});

test('真实查询状态机接合成请求，单次显示余额，门禁拒绝显示失败而非仍未开启',async()=>{
  const states=[];
  let sent=0;
  const account=createAccountQuery({changed:()=>states.push(account.sample()),request:(_url,_opts,receive)=>{
    sent++;
    return Object.assign(new EventEmitter(),{destroy(){},end(){
      const res=Object.assign(new EventEmitter(),{complete:true,statusCode:200,destroy(){},
        headers:{'content-type':'application/json'}});
      receive(res);
      res.emit('data',Buffer.from('{"success":true,"data":{"quota":42000}}'));
      res.emit('end');
    }});
  }});
  try {
    const options={start:account.start,failed:account.unavailable};
    const r=rig(options),win=await r.open();
    win.send();
    assert.equal(account.sample().state,'pending');
    await tick();
    assert.equal(account.sample().state,'ready');
    assert.equal(account.sample().quota,42000);
    account.stop();
    const denied=await r.open();
    options.available=()=>false;
    denied.send();
    assert.equal(account.sample().state,'failed');
    assert.equal(account.sample().error,'blocked');
    assert.equal(sent,1);
    assert.ok(!JSON.stringify(states).includes(input));
  } finally { account.dispose(); }
});
