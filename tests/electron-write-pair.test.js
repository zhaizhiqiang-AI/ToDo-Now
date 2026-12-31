'use strict';

// 纯进程内替身，不装入 Electron 或原生组件。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setImmediate:next} = require('node:timers/promises');
const {exercise,pairMode,waitForImage} = require('./electron-write-pair');
const {pngFixture} = require('./clipboard-fixtures');
const {systemActions} = require('../main/system-actions');
const {EventEmitter} = require('node:events');
const {writeMode,replaceRequested,runChecked,stopStage} = require('../scripts/check-electron-write');

class Item {
  constructor(data) {
    this.types = Object.keys(data);
    this.data = data;
  }
  async getType(type) {
    return new Blob([this.data[type]],{type});
  }
}

function trial({onWrite,onCount,onBuild,onDecode,options}={}) {
  const state = {sequence:91,calls:0,items:[]};
  class Synthetic extends Item {
    constructor(data) {
      super(data);
      onBuild?.(this,state);
    }
    async getType(type) {
      const original = await super.getType(type);
      return onDecode ? onDecode(original,state) : original;
    }
  }
  const adapter = systemActions({ClipboardItem:Synthetic,clipboard:{write(items) {
    state.items.push(...items);
    if (onWrite) return onWrite(state);
    state.sequence++;
    return Promise.resolve();
  }}});
  const count = ()=>{
    state.calls++;
    return onCount ? onCount(state) : state.sequence;
  };
  return {state,run:()=>exercise(adapter,count,options)};
}

async function stops(input,writes) {
  const {run,state} = trial(input);
  await assert.rejects(run(),/write-trial-stopped|denied/);
  assert.equal(state.items.length,writes);
  return state;
}

test('写回演练只允许两份固定内容，接受正式适配器的异步回执，最后留图',async()=>{
  const {run,state} = trial();
  await run();
  assert.equal(state.sequence,93);
  assert.equal(state.items.length,2);
  const [text,image] = state.items;
  assert.deepEqual(text.types,['text/plain']);
  assert.equal(await (await text.getType('text/plain')).text(),'ToDo Now · 合成文字 🌱');
  assert.deepEqual(image.types,['image/png']);
  assert.deepEqual(Buffer.from(await (await image.getType('image/png')).arrayBuffer()),pngFixture());
});

test('纯文字只构造一次，不调用图片放行，缺失回执或计数不对不通过',async()=>{
  let built=0;
  const options={textOnly:true,between:()=>assert.fail('不应放行')};
  const {run,state}=trial({options,onBuild:()=>built++});
  await run();
  assert.equal(built,1);
  assert.equal(state.items.length,1);
  assert.deepEqual(state.items[0].types,['text/plain']);
  assert.equal(await (await state.items[0].getType('text/plain')).text(),'ToDo Now · 合成文字 🌱');
  await stops({options,onWrite:()=>{}},1);
  await stops({options,onWrite:async()=>{}},1);
  await stops({options:{textOnly:'true'}},0);
});

test('单图演练只构造一份固定 PNG，含深色底和薄荷绿对勾，不附带文本或元数据',async()=>{
  let built=0;
  const {state,run}=trial({options:{pngOnly:true},onBuild:()=>built++});
  await run();
  assert.equal(built,1);
  assert.equal(state.sequence,92);
  assert.equal(state.items.length,1);
  assert.deepEqual(state.items[0].types,['image/png']);
  const bytes=Buffer.from(await (await state.items[0].getType('image/png')).arrayBuffer());
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16),192);
  assert.equal(bytes.readUInt32BE(20),128);
  const {crc32,inflateSync}=require('node:zlib');
  let cursor=8,rows;
  for (const type of ['IHDR','IDAT','IEND']) {
    const len=bytes.readUInt32BE(cursor);
    assert.equal(bytes.toString('ascii',cursor+4,cursor+8),type);
    assert.equal(crc32(bytes.subarray(cursor+4,cursor+8+len)),bytes.readUInt32BE(cursor+8+len));
    if(type==='IDAT') rows=inflateSync(bytes.subarray(cursor+8,cursor+8+len));
    cursor+=12+len;
  }
  assert.equal(cursor,bytes.length);
  const stride=192*4+1;
  assert.equal(rows.length,stride*128);
  for(let y=0;y<128;y++) assert.equal(rows[y*stride],0);
  const pixel=(x,y)=>rows.readUInt32BE(y*stride+1+x*4);
  for(const [x,y] of [[41,54],[85,98],[151,32]]) assert.equal(pixel(x,y),0x64f5c6ff);
  for(const [x,y] of [[0,0],[85,50],[191,127]]) assert.equal(pixel(x,y),0x13171dff);
});

test('单图模式与文字和分步模式互斥，格式和计数异常即停，写入失败按图片报错且不重试',async()=>{
  const options={pngOnly:true};
  await stops({options:{pngOnly:'yes'}},0);
  await stops({options:{...options,textOnly:true}},0);
  await stops({options:{...options,between:()=>true}},0);
  await stops({options,onBuild:item=>item.types.push('text/plain')},0);
  await stops({options,onDecode:()=>new Blob([pngFixture()],{type:'image/png'})},0);
  await stops({options,onDecode:(blob,s)=>{s.sequence++;return blob;}},0);
  for(const onWrite of [()=>{},async()=>{},async()=>false,async s=>{s.sequence+=2;},
    async()=>{throw Error('failed');}]) {
    const {state,run}=trial({options,onWrite});
    await assert.rejects(run(),{stage:'image'});
    assert.equal(state.items.length,1);
    assert.deepEqual(state.items[0].types,['image/png']);
  }
});

test('实际与演练的分步入口都不依赖可缺省的第二个开关，拒绝不明及冲突的模式',()=>{
  assert.deepEqual(pairMode('authorized-system-pair'),{real:true,separate:false,pngOnly:false});
  assert.deepEqual(pairMode('authorized-paste-pair'),{real:true,separate:true,pngOnly:false});
  assert.deepEqual(pairMode('rehearsal-only'),{real:false,separate:false,pngOnly:false});
  assert.deepEqual(pairMode('rehearsal-paste'),{real:false,separate:true,pngOnly:false});
  for(const [flag,real] of [['--rehearse-png-only',false],['--authorized-png-only',true]]){
    assert.equal(replaceRequested([flag]),real);
    assert.deepEqual(pairMode(writeMode([flag])),{real,separate:false,pngOnly:true});
    for(const extra of ['--authorized-paste-pair','--rehearse-png-only','file.png',flag])
      assert.throws(()=>writeMode([flag,extra]));
    assert.throws(()=>pairMode(writeMode([flag]),'separate'));
  }
  for (const bad of [undefined,'','authorized-text-check','authorized-paste']) assert.throws(()=>pairMode(bad));
  assert.throws(()=>pairMode('authorized-system-pair','separate'));
});

test('分步投递要等文字写回成功和明确放行，等待时拒绝、超时或外部更改均不再写图片',async()=>{
  for (const answer of [true,false,undefined,'yes','change']) {
    let checks=0;
    const {state,run}=trial({options:{between:async active=>{
      checks++;
      assert.ok(active());
      await next();
      assert.equal(state.items.length,1);
      if (answer==='change') state.sequence++;
      return answer==='change' || answer;
    }}});
    if (answer===true) await run();
    else await assert.rejects(run(),/write-trial-stopped/);
    assert.equal(checks,1);
    assert.equal(state.items.length,answer===true?2:1);
  }
  assert.equal(replaceRequested(['--rehearse-paste']),false);
  assert.equal(replaceRequested(['--authorized-paste-pair']),true);
  assert.throws(()=>replaceRequested(['--authorized-paste-pair','--rehearse-paste']));
});

test('分步等待只接受当前私有目录的放行文件，外部变化、取消、中断、超时都撤销就绪',async()=>{
  const root=path.resolve(__dirname,'../.runtime');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  assert.equal(fs.realpathSync(root),root);
  const cases={image:null,empty:'cancelled',cancel:'cancelled',stale:'signal',symlink:'signal',link:'signal',
    malformed:'signal',expired:'expired',changed:'changed',locked:'interrupted',unavailable:'sequence'};
  for (const [action,expected] of Object.entries(cases)) {
    const stage=fs.mkdtempSync(path.join(root,'write-pair-'));
    const ready=path.join(stage,'text-ready'), choice=path.join(stage,'paste-choice'), other=path.join(stage,'other');
    const context={power:new EventEmitter(),win:new EventEmitter(),wc:new EventEmitter(),app:new EventEmitter(),faults:[]};
    const write=(file,value)=>fs.writeFileSync(file,value,{mode:0o600,flag:'wx'});
    let elapsed=0,polls=0,denied=false;
    try {
      if (action==='stale') write(choice,'image\n');
      const {run,state}=trial({onCount(s){if (denied) throw Error('synthetic'); return s.sequence;},
        options:{context,between:guard=>waitForImage(guard,{stage,now:()=>elapsed,sleep:async()=>{
          if (++polls>1) throw Error('unexpected-poll');
          assert.equal(fs.readFileSync(ready,'utf8'),'ready\n');
          assert.equal(state.items.length,1);
          if (action==='expired') elapsed=240000;
          else if (action==='changed') state.sequence++;
          else if (action==='locked') context.power.emit('lock-screen');
          else if (action==='unavailable') denied=true;
          else if (action==='symlink' || action==='link') {
            write(other,'image\n');
            if (action==='link') fs.linkSync(other,choice);
            else fs.symlinkSync(other,choice);
          } else write(choice,{image:'image\n',empty:'',cancel:'cancel\n',malformed:'Image\n'}[action]);
        }})}});
      if (expected) await assert.rejects(run(),{stage:expected,message:'write-trial-stopped'});
      else await run();
      assert.equal(polls,action==='stale'?0:1);
      assert.equal(state.items.length,expected?1:2);
      assert.equal(fs.existsSync(ready),false);
      if (fs.existsSync(other)) assert.equal(fs.readFileSync(other,'utf8'),'image\n');
    } finally {
      for (const file of [choice,other,ready]) if (fs.lstatSync(file,{throwIfNoEntry:false})) fs.unlinkSync(file);
      fs.rmdirSync(stage);
    }
  }
});

test('阶段回执仅接收一条白名单值，未知值、混入正文及多条回执均不透传',()=>{
  assert.equal(stopStage('PASS ok\n'),null);
  assert.equal(stopStage('WRITE_STOP changed\n'),'changed');
  for (const line of ['synthetic','changed synthetic','changed\nWRITE_STOP cancelled','__proto__'])
    assert.equal(stopStage('WRITE_STOP '+line+'\n'),'exit');
  assert.throws(()=>runChecked(true,()=>{throw Object.assign(Error('synthetic'),{stage:'cancelled'});}),
    error=>error.message.includes('已取消图片') && error.message.includes('可能已经被覆盖') &&
      !error.message.includes('synthetic'));
});

test('初始计数异常、权限不可用、开始前突变、等待解包时变化均不写入',async()=>{
  for (const n of [null,NaN,Infinity,-1,1.5,'91',Number.MAX_SAFE_INTEGER-1,Number.MAX_SAFE_INTEGER]) {
    await stops({onCount:()=>n},0);
  }
  await stops({onCount(){throw Error('denied');}},0);
  await stops({onCount:s=>s.calls===1 ? s.sequence : s.sequence+1},0);
  await stops({onDecode:async(blob,s)=>{s.sequence++;return blob;}},0);
  await stops({onDecode:async(blob,s)=>{if (s.items.length) s.sequence++;return blob;}},1);
});

test('样本多了格式、格式不匹配、文字或图片一个字节不同都不得投递',async()=>{
  await stops({onBuild:item=>item.types.push('text/html')},0);
  await stops({onBuild:item=>{item.types[0]='text/html';}},0);
  await stops({onDecode:blob=>new Blob([blob],{type:'text/html'})},0);
  await stops({onDecode:()=>new Blob(['ToDo Now · 合成文字 🌲'],{type:'text/plain'})},0);
  await stops({onDecode:(blob,s)=>s.items.length ? new Blob([pngFixture(115)],{type:'image/png'}) : blob},1);
  await stops({onDecode:async()=>{throw Error('denied');}},0);
});

test('写入完成后计数不变、跳号、两步间变化或第二次异常均停止，不自动清空或重写',async()=>{
  for (const delta of [0,2,-1]) await stops({onWrite:async s=>{s.sequence+=delta;}},1);
  await stops({onCount:s=>s.sequence+(s.calls>=5 ? 1 : 0)},1);
  await stops({onWrite:async s=>{s.sequence+=s.items.length;}},2);
});

test('写入抛错、异步拒绝、没有异步回执、未明确完成都不发下一项',async()=>{
  for (const result of [()=>{},()=>true,()=>{throw Error('denied');},
    async()=>{throw Error('denied');},async()=>false,async()=>null,async()=>({ok:true})]) {
    await stops({onWrite:s=>{s.sequence++;return result();}},1);
  }
});

test('解包超时后迟到不会投递，写入超时后回执不能触发第二次写入',async()=>{
  for (const pending of ['onDecode','onWrite']) {
    let release;
    const state = await stops({options:{timeout:50},[pending]:value=>new Promise(resolve=>{
      release=()=>resolve(pending==='onDecode' ? value : undefined);
    })},pending==='onDecode' ? 0 : 1);
    release();
    await next();
    assert.equal(state.items.length,pending==='onDecode' ? 0 : 1);
  }
});

test('即使超时回调尚未运行，超过截止时刻也不能补写或继续',async()=>{
  let elapsed = 0;
  const options = {now:()=>elapsed};
  await stops({options,onDecode:blob=>{elapsed+=6000;return blob;}},0);
  await stops({options,onWrite:async s=>{elapsed+=6000;s.sequence++;}},1);
});

test('解包或写入期间中断后，即使立即解锁或恢复也不补写，完成时移除监听',async()=>{
  const events = [
    ['power','lock-screen','unlock-screen'],['power','suspend','resume'],
    ['power','user-did-resign-active','user-did-become-active'],['power','shutdown'],
    ['win','hide'],['win','unresponsive','responsive'],['win','closed'],
    ['wc','did-start-loading'],['wc','render-process-gone'],['wc','destroyed'],
    ['app','before-quit'],['app','will-quit'],['faults','error']
  ];
  for (const [key,event,resume] of events) {
    for (const pending of ['onDecode','onWrite']) {
      const context = {power:new EventEmitter(),app:new EventEmitter(),win:new EventEmitter(),
        wc:new EventEmitter(),faults:[]};
      function interrupt() {
        if (key==='faults') context.faults.push(event);
        else {
          context[key].emit(event);
          if (resume) context[key].emit(resume);
        }
      }
      const input = {options:{context},[pending]:async value=>{
        await next();
        interrupt();
        if (pending==='onDecode') return value;
        value.sequence++;
      }};
      const state = await stops(input,pending==='onDecode' ? 0 : 1);
      await next();
      assert.equal(state.items.length,pending==='onDecode' ? 0 : 1);
      for (const target of ['app','power','win','wc']) assert.deepEqual(context[target].eventNames(),[]);
    }
  }
});

test('入口参数互斥。启动后的失败只保留可能覆盖提示，不能重试或带出原文',()=>{
  const real = '--authorized-replace-with-electron-pair', memory = '--rehearse';
  for (const args of [[real,'extra'],[real,memory],[memory,real],[real,real],[]]) {
    assert.throws(()=>replaceRequested(args),/未执行/);
  }
  assert.equal(replaceRequested([memory]),false);
  assert.equal(replaceRequested([real]),true);
  let calls = 0;
  const fail = ()=>{calls++;throw Error('synthetic-failure');};
  assert.throws(()=>runChecked(true,fail),error=>
    /可能已经被覆盖/.test(error.message) && !error.message.includes('synthetic-failure'));
  assert.equal(calls,1);
  assert.throws(()=>runChecked(false,fail),/synthetic-failure/);
});
