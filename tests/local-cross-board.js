'use strict';

// 仅由独立实测入口装入隔离窗口，按步骤推进生产采集器。没有截图、粘贴、快捷键或外部应用。
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {createCapture}=require('../main/clipboard-capture');
const {createActions}=require('../main/actions');
const {systemActions}=require('../main/system-actions');
const {pngFixture}=require('./clipboard-fixtures');

module.exports=async ({app,win,profile,faults,fixture})=>{
  let phase='isolation',peer,capture;
  const check=ok=>{if(!ok) throw Error('cross-'+phase);};
  try {
    const trial='synthetic-cross-app-only';
    check(process.env.TODO_NOW_BOARD_TRIAL===trial && process.argv.includes('--adapters-check') &&
      !app.isPackaged && !win.isVisible() && app.getPath('userData')===profile &&
      !win.webContents.session.getStoragePath() && process.cwd()===process.env.HOME &&
      path.dirname(process.cwd())===path.resolve(__dirname,'../..'));
    const guard=require('./local-clipboard.node');
    const electron=require('electron');
    const native=systemActions(electron);
    const text='ToDo Now · 合成甲',png=pngFixture();
    const expected=electron.nativeImage.createFromBuffer(png).toBitmap();
    check(expected.length===32*24*4);
    // 子进程只接受固定的 B、T、P 三个单字节，回答仅有变更编号。
    peer=spawn(path.join(__dirname,'local-cross-writer'),['--synthetic-clipboard-producer'],{
      env:{HOME:process.cwd(),PATH:'',TMPDIR:app.getPath('temp')+'/',TODO_NOW_BOARD_TRIAL:trial},
      cwd:process.cwd(),stdio:['pipe','pipe','ignore']
    });
    const finished=new Promise(resolve=>{
      peer.once('error',()=>resolve(false));
      peer.once('close',(code,signal)=>resolve(code===0 && !signal));
    });
    let broken=false;
    peer.stdin.on('error',()=>{broken=true;});
    check(peer.pid && peer.pid!==process.pid);
    const lines=createInterface({input:peer.stdout,terminal:false})[Symbol.asyncIterator]();
    async function writeSample(letter) {
      check(!broken && peer.exitCode===null);
      if(letter!=='B') guard('check');
      peer.stdin.write(letter);
      const {value,done}=await lines.next();
      check(!broken && !done && /^\d{1,16}$/.test(value));
      guard('accept',Number(value));
    }
    // 每个异步系统调用前后都核对计数，包括 ClipboardItem 延迟提供的载荷。
    async function checked(fn) {
      guard('check');
      const result=await fn();
      guard('check');
      return result;
    }
    const source={
      has:type=>checked(()=>native.has(type)),
      read:async()=>(await checked(()=>native.read())).map(item=>({
        types:item.types,getType:type=>checked(()=>item.getType(type))
      }))
    };
    let next,last;
    capture=createCapture({
      source,send:event=>{last=event;},
      // 对端写完才允许推进一轮。保留采集器原有的真实超时停用。
      schedule(fn,delay) {
        if(delay===6000) return setTimeout(fn,delay);
        check(!next);
        return next={fn};
      },
      cancel(timer) { if(timer===next) next=null; else clearTimeout(timer); }
    });
    async function advance() {
      const job=next;
      next=last=null;
      await job.fn();
      guard('check');
      check(capture.enabled && next);
    }
    phase='start';
    await writeSample('B');
    check(capture.start());
    await advance();
    check(last?.reason==='ready' && !('value' in last));
    console.log('PASS cross-0');
    phase='text';
    await writeSample('T');
    await advance();
    check(last?.phase==='entry' && last.value===text);
    console.log('PASS cross-1');
    phase='png';
    await writeSample('P');
    await advance();
    check(last?.phase==='entry' && last.value instanceof Uint8Array);
    const image=electron.nativeImage.createFromBuffer(Buffer.from(last.value));
    check(image.getSize().width===32 && image.getSize().height===24 && image.toBitmap().equals(expected));
    capture.stop();
    check(!capture.enabled && !next);
    phase='peer';
    check(await finished);
    guard('check');
    console.log('PASS cross-2');
    // 用生产的类型校验与 ClipboardItem 封装。写入改用只允许本机、只接受两份固定字节的 AppKit 接口。
    phase='copy';
    const actions=createActions({ClipboardItem:electron.ClipboardItem,async write([item]) {
      check(item.types.length===1);
      const blob=await item.getType(item.types[0]);
      guard('copy',Buffer.from(await blob.arrayBuffer()));
    }});
    for(const value of [text,png]) check(await capture.copying(value,()=>actions.copy(value))===true);
    check(!capture.enabled && !next && !faults.length && !fixture.copies.length && !fixture.launches.length &&
      !fixture.bindings.size && !fixture.transport.calls.length);
    console.log('PASS cross-3');
    phase='end';
    guard('end');
    console.log('PASS cross-4');
  } catch {
    throw Error('cross-'+phase);
  } finally {
    capture?.dispose();
    if(peer?.pid && peer.exitCode===null && peer.signalCode===null) peer.kill();
  }
};
