'use strict';
// 隔离检查专用。只写固定文字，核对进程只能返回有限状态，不能输出读取的内容。
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {exercise}=require('./electron-write-pair');
const {bindInputLifecycle}=require('../main/clipboard-capture');

function requireState(ok) { if(!ok) throw Error('receipt-check'); }
function receiverStatus(code,signal) {
  if (signal || !Number.isInteger(code)) return 'aborted';
  return ({0:'matched',10:'changed',11:'unsupported',12:'mismatch',13:'cancelled',14:'unavailable',
    15:'invalid',16:'denied',17:'bad-guard',18:'timeout'})[code] || 'failed';
}
function notify(value) { fs.writeSync(1,'trial '+value+'\n'); }
function receive(real,expected,name,signal) {
  requireState(!signal.aborted && Number.isSafeInteger(expected) && expected>=1);
  return new Promise(resolve=>{
    const env={HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,PATH:'',
      TODO_NOW_TEXT_PEER:real?'authorized-text-check':'named-rehearsal'};
    if (!real) env.TODO_NOW_TEXT_BOARD=name;
    const child=spawn(path.join(__dirname,'text-receiver'),['--local-check'],{
      env,cwd:process.cwd(),stdio:['pipe','ignore','ignore'],signal,timeout:62000,killSignal:'SIGKILL'
    });
    child.on('error',()=>{});
    child.stdin.on('error',()=>{});
    child.once('close',(code,reason)=>resolve(signal.aborted?'interrupted':receiverStatus(code,reason)));
    child.stdin.end(real?String(expected)+'\n':'');
  });
}

async function once(adapter,count,context,confirm) {
  const signal=new AbortController();
  const stop=()=>signal.abort();
  const lifecycle=bindInputLifecycle([{stop,dispose:stop}],context);
  let first;
  function checkedCount() {
    requireState(!signal.signal.aborted && !context.faults.length);
    const value=count();
    if (first===undefined) first=value;
    return value;
  }
  try {
    await exercise(adapter,checkedCount,{context,textOnly:true});
    if (checkedCount()!==first+1) return 'changed';
    const result=await confirm(first+1,signal.signal);
    if (signal.signal.aborted) return 'interrupted';
    if (checkedCount()!==first+1) return 'changed';
    return result;
  } finally { lifecycle.dispose(); }
}
module.exports=async({app,profile,win,fixture,faults})=>{
  const wc=win.webContents;
  const mode=process.env.TODO_NOW_WRITE_TRIAL,real=mode==='authorized-text-check';
  requireState((real||mode==='named-text-check') && !app.isPackaged && !win.isVisible() &&
    !win.isFocused() && fixture && !faults.length && process.argv.includes('--adapters-check') &&
    app.getPath('userData')===profile && app.getPath('sessionData')===profile &&
    wc.session.getStoragePath()===null && process.cwd()===process.env.HOME &&
    path.dirname(process.cwd())===path.resolve(__dirname,'../..'));
  const electron=require('electron');
  const {systemActions}=require('./writer-adapter');
  const context={app,win,wc,faults,power:real?electron.powerMonitor:fixture.power};
  let release=()=>{},count,adapter,name;
  if(real){
    requireState(!fs.existsSync(path.join(__dirname,'local-private.node')));
    count=require('./local-sequence.node');
    adapter=systemActions(electron);
  } else {
    requireState(!fs.existsSync(path.join(__dirname,'local-sequence.node')));
    const board=require('./private-board').createPrivateBoard();
    release=board.dispose;
    let serial=8;
    count=()=>serial;
    adapter=systemActions({ClipboardItem:electron.ClipboardItem,clipboard:{async write(items){
      await board.write(items);
      name=board.focusBoard();
      serial++;
    }}});
  }
  try {
    const result=await once(adapter,count,context,(expected,signal)=>{
      notify('written');
      return receive(real,expected,name,signal);
    });
    notify(result);
    requireState(result==='matched' && !faults.length && !fixture.board.reads);
  } finally {release();}
};
module.exports.once=once;
module.exports.receiverStatus=receiverStatus;
