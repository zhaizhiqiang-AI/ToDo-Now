'use strict';

// 隐藏自检专用。不接受来自页面、命令行或调用者的文字或图片。
const fs = require('node:fs');
const path = require('node:path');
const {crc32,deflateSync} = require('node:zlib');
const {pngFixture} = require('./clipboard-fixtures');
const {createActions} = require('../main/actions');
const {createCapture,bindInputLifecycle} = require('../main/clipboard-capture');

class TrialStopped extends Error {
  constructor(stage) { super('write-trial-stopped'); this.stage=stage; }
}
function check(ok,stage='setup') {
  if (!ok) throw new TrialStopped(stage);
}

function pairMode(mode,legacy) {
  // 单一标记限定写入目标与内容，缺失或冲突时不能退回到连续写入。
  check(legacy===undefined && ['rehearsal-only','rehearsal-paste','authorized-system-pair','authorized-paste-pair',
    'rehearsal-png-only','authorized-png-only'].includes(mode));
  return {real:mode.startsWith('authorized-'),separate:mode==='rehearsal-paste' || mode==='authorized-paste-pair',
    pngOnly:mode.endsWith('-png-only')};
}

// 仅供肉眼核对。深色底、薄荷绿对勾，不含文字、文件名或其他元数据。
function checkmarkPng() {
  const width=192,height=128,stride=1+width*4;
  const header=Buffer.alloc(13),rows=Buffer.alloc(stride*height);
  header.writeUInt32BE(width,0);
  header.writeUInt32BE(height,4);
  header.set([8,6],8);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const tick=(x>=41 && x<=85 && Math.abs(y-x-13)<=10) ||
      (x>=85 && x<=151 && Math.abs(y+x-183)<=10);
    rows.writeUInt32BE(tick?0x64f5c6ff:0x13171dff,y*stride+1+x*4);
  }
  function chunk(type,data) {
    const out=Buffer.alloc(12+data.length);
    out.writeUInt32BE(data.length,0);
    out.write(type,4);
    data.copy(out,8);
    out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
    return out;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}

async function exercise({ClipboardItem,write}, count, {timeout=6000,now=()=>performance.now(),context,between,textOnly=false,pngOnly=false}={}) {
  check(typeof textOnly==='boolean' && typeof pngOnly==='boolean' && !(pngOnly && (textOnly || between!==undefined)));
  const capture = createCapture({source:{},send(){ check(false); },timeout});
  const samples = [];
  if (!pngOnly) samples.push(['text/plain','ToDo Now · 合成文字 🌱']);
  if (!textOnly) samples.push(['image/png',pngOnly?checkmarkPng():pngFixture()]);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    capture.dispose();
  }
  // 试写期间一旦中断就失效，后续解锁或恢复也不能继续。
  const lifecycle = context && bindInputLifecycle([{stop:close,dispose:close}],context);
  const active = ()=>!closed && (!context || (!context.faults.length && lifecycle.available));
  function sequence() {
    try {
      const n=count();
      if (Number.isSafeInteger(n) && n>=0) return n;
    } catch {}
    check(false,'sequence');
  }
  try {
    check(active(),'interrupted');
    const base = sequence();
    check(Number.isSafeInteger(base+samples.length),'sequence');
    for (const [index,[type,value]] of samples.entries()) {
      const expected = base+index;
      function unchanged() {
        check(active(),'interrupted');
        check(sequence()===expected,'changed');
        return true;
      }
      // 仅在第一份写入已经确认后等待。中途其他写入、系统中断或取消均拒绝覆盖。
      if (index && between) {
        check(active(),'interrupted');
        check(await between(unchanged)===true,'cancelled');
        unchanged();
      }
      const bytes = Buffer.from(value);
      const end = now()+timeout;
      let dispatched = false, confirmed = false;
      const actions = createActions({ClipboardItem,async write(items) {
        check(Array.isArray(items) && items.length===1);
        const [item] = items;
        check(item.types.length===1 && item.types[0]===type);
        // 这里只解包本进程刚构造的 ClipboardItem，绝不读剪贴板。
        const blob = await item.getType(type);
        check(blob.type===type && blob.size===bytes.length);
        check(Buffer.from(await blob.arrayBuffer()).equals(bytes));
        // 计数与系统写入之间无法加锁。检查完立即投递，迟到不得补写。
        unchanged();
        check(!dispatched && now()<end && active());
        dispatched = true;
        const receipt = write(items);
        check(typeof receipt?.then==='function');
        check(await receipt===true && active() && now()<end && sequence()===expected+1);
        confirmed = true;
        return true;
      }});
      unchanged();
      check(!capture.enabled && !capture.writing);
      const result = await capture.copying(value,canWrite=>actions.copy(value,canWrite));
      check(active(),'interrupted');
      check(result===true && dispatched && confirmed && !capture.writing && now()<end,type==='image/png'?'image':'text');
    }
  } finally {
    lifecycle?.dispose();
    close();
  }
}

function localFile(st) {
  return st?.isFile() && st.nlink===1 && st.uid===process.getuid() && !(st.mode & 0o022);
}

function choice(signal,initial) {
  check(localFile(initial) && initial.size<=8,'signal');
  const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK}=fs.constants;
  const fd=fs.openSync(signal,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  try {
    const st=fs.fstatSync(fd);
    check(localFile(st) && st.dev===initial.dev && st.ino===initial.ino && st.size<=8,'signal');
    const bytes=Buffer.alloc(9);
    const n=fs.readSync(fd,bytes,0,bytes.length,0);
    const end=fs.lstatSync(signal);
    check(localFile(end) && end.dev===st.dev && end.ino===st.ino && n===st.size && n===end.size,'signal');
    if (!n || bytes.subarray(0,n).equals(Buffer.from('cancel\n'))) return false;
    check(bytes.subarray(0,n).equals(Buffer.from('image\n')),'signal');
    return true;
  } finally { fs.closeSync(fd); }
}

async function waitForImage(unchanged,{stage=path.dirname(process.env.HOME),now=()=>performance.now(),
  sleep=()=>new Promise(resolve=>setTimeout(resolve,120))}={}) {
  const signal=path.join(stage,'paste-choice');
  const ready=path.join(stage,'text-ready');
  const until=now()+240000;
  try {
    check(!fs.lstatSync(signal,{throwIfNoEntry:false}),'signal');
    unchanged();
    const fd=fs.openSync(ready,'wx',0o600);
    try {
      const initial=fs.fstatSync(fd);
      fs.writeFileSync(fd,'ready\n');
      while (true) {
        unchanged();
        check(now()<until,'expired');
        const marker=fs.lstatSync(ready);
        check(localFile(marker) && marker.dev===initial.dev && marker.ino===initial.ino,'signal');
        const st=fs.lstatSync(signal,{throwIfNoEntry:false});
        if (st) {
          const proceed=choice(signal,st);
          check(now()<until,'expired');
          return proceed;
        }
        await sleep();
      }
    } finally {
      try {
        const st=fs.lstatSync(ready,{throwIfNoEntry:false}), own=fs.fstatSync(fd);
        if (st && st.dev===own.dev && st.ino===own.ino) fs.unlinkSync(ready);
      } finally { fs.closeSync(fd); }
    }
  } catch (error) {
    if (error instanceof TrialStopped) throw error;
    throw new TrialStopped('signal');
  }
}

async function run({app,win,profile,fixture,faults}) {
  check(!app.isPackaged && !win.isVisible() && !win.isFocused() && fixture && faults.length===0);
  check(process.argv.includes('--adapters-check') && app.getPath('userData')===profile && app.getPath('sessionData')===profile);
  check(win.webContents.session.getStoragePath()===null && process.cwd()===process.env.HOME);
  check(path.dirname(process.cwd())===path.resolve(__dirname,'../..'));
  const {systemActions} = require('./writer-adapter');
  const {real,separate,pngOnly}=pairMode(process.env.TODO_NOW_WRITE_TRIAL,process.env.TODO_NOW_MANUAL_PASTE);
  const between=separate ? waitForImage : undefined;
  const context = {app,win,wc:win.webContents,faults,power:fixture.power};
  if (pngOnly) {
    const image=require('electron').nativeImage.createFromBuffer(checkmarkPng());
    const {width,height}=image.getSize();
    check(!image.isEmpty() && width===192 && height===128,'image');
  }
  if (!real) {
    check(!fs.existsSync(path.join(__dirname,'local-sequence.node')));
    let counter = 10;
    const memory = Object.freeze({async write(){ counter++; }});
    const adapter = systemActions({ClipboardItem:require('electron').ClipboardItem,clipboard:memory});
    await exercise(adapter,()=>counter,{context,between,pngOnly});
    check(counter===(pngOnly?11:12) && faults.length===0);
    console.log(pngOnly?'PASS 隔离演练，仅向内存替身写入一张 192×128 合成 PNG':
      'PASS 隔离演练，合成文字与 PNG 字节核对通过，两次写入均为内存替身');
  } else {
    const count = require('./local-sequence.node');
    check(typeof count==='function');
    const electron = require('electron');
    context.power = electron.powerMonitor;
    await exercise(systemActions(electron),count,{context,between,pngOnly});
    check(faults.length===0);
    console.log(pngOnly?'PASS Electron 合成 PNG 单次写入有回执，编号递增一次，未读回内容':
      'PASS Electron 两次合成写入回执与变更计数符合预期，未读回内容');
  }
}
module.exports = async options=>{
  try { await run(options); }
  catch (error) {
    fs.writeSync(1,'WRITE_STOP '+(error instanceof TrialStopped ? error.stage : 'setup')+'\n');
    throw Error('write-trial-stopped');
  }
};
module.exports.exercise = exercise;
module.exports.waitForImage = waitForImage;
module.exports.pairMode = pairMode;
module.exports.checkmarkPng = checkmarkPng;
