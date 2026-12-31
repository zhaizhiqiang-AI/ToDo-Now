'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const {createActions} = require('../main/actions');
const {createCapture} = require('../main/clipboard-capture');
const {createHistory} = require('../renderer/model.mjs');
const {pngFixture} = require('./clipboard-fixtures');
const {Item,pack,unpack} = require('./clip-cross-app-peer');

// 测试进程代表 ToDo Now，对端是独立 Node 进程。两端只通过私有 IPC 通道交换合成内容。
async function rig(t) {
  const root = path.resolve(__dirname,'../.runtime');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  assert.equal(fs.realpathSync(root),root);
  const dir = fs.mkdtempSync(path.join(root,'clip-peer-'));
  assert.equal(fs.lstatSync(dir).mode & 0o777,0o700);
  const peer = fork(require.resolve('./clip-cross-app-peer'),[],{
    cwd:dir,env:{HOME:dir,TMPDIR:dir+'/',PATH:''},execArgv:[],
    stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced'
  });
  const limit = setTimeout(()=>peer.kill(),10000).unref();
  const exited = once(peer,'exit');
  t.after(async()=>{
    if (peer.connected) peer.disconnect();
    try { assert.deepEqual(await exited,[0,null]); }
    finally { clearTimeout(limit); }
    assert.deepEqual(fs.readdirSync(dir),[]);
  });
  async function call(op,value) {
    const reply = once(peer,'message',{signal:AbortSignal.timeout(3000)});
    peer.send({op,value});
    const [message] = await reply;
    if (message.failed) throw Error('EXCLUDED-SYNTHETIC-FAILURE');
    return message.value;
  }
  const counts = () => call('counts');
  assert.notEqual(peer.pid,process.pid);
  assert.deepEqual(await counts(),{pid:peer.pid,reads:0,checks:0,writes:0});
  const timers = new Set(), events = [], history = createHistory();
  const capture = createCapture({
    source:{has:type=>call('has',type),read:async()=>unpack(await call('read'))},
    schedule(fn,delay) { const job={fn,delay}; timers.add(job); return job; },
    cancel:job=>timers.delete(job),
    send(event) {
      events.push(event);
      if (event.phase !== 'entry') return;
      const value=event.value;
      if (typeof value === 'string') history.add(value,true);
      else {
        const png=Buffer.from(value);
        history.addImage({png,width:png.readUInt32BE(16),height:png.readUInt32BE(20),
          thumbnail:'data:image/png;base64,'+png.toString('base64')},true);
      }
    }
  });
  t.after(()=>capture.dispose());
  const actions = createActions({ClipboardItem:Item,write:async items=>call('write',await pack(items))});
  async function advance() {
    const [job]=[...timers].sort((a,b)=>a.delay-b.delay);
    assert.ok(job && job.delay<6000);
    timers.delete(job);
    await job.fn();
  }
  async function change(id) {
    await call('copy',id);
    await advance();
  }
  const copy = value=>capture.copying(value,()=>actions.copy(value));
  const entries = ()=>events.filter(e=>e.phase==='entry').length;
  await call('copy','baseline');
  assert.equal(timers.size,0);
  assert.equal((await counts()).reads,0);
  capture.start();
  await advance();
  assert.deepEqual(history.list(),[]);
  return {call,counts,capture,advance,change,copy,history,entries,events,timers};
}

test('双进程内存板 · 合成文本和 PNG 双向复制，重复收藏不变，岛内写回不回采',async t=>{
  const {change,copy,call,history,advance,entries,counts} = await rig(t);
  const text='合成文本甲\n第二行 🌿', png=pngFixture(29);
  await change('text');
  const [first] = history.list(false,'文本甲','text');
  assert.equal(first.text,text);
  history.star(first.id);
  await change('text');
  assert.equal(entries(),1);
  await change('png');
  const [image] = history.list(false,'32 × 24','image');
  assert.deepEqual(image.png,png);
  history.star(image.id);
  await change('text');
  await change('png');
  assert.equal(entries(),4);
  assert.equal(history.list().length,2);
  assert.deepEqual(history.list(true).map(row=>row.id),[image.id,first.id]);
  for (const [value,type] of [[first.text,'text/plain'],[image.png,'image/png']]) {
    assert.equal(await copy(value),true);
    assert.deepEqual(await call('paste'),{type,bytes:Buffer.from(value)});
    await advance();
    assert.equal(entries(),4);
  }
  assert.equal((await counts()).writes,2);
  await change('text');
  assert.deepEqual(history.list(true).map(row=>row.id),[first.id,image.id]);
});

test('双进程内存板 · 保护标记阻断读取，停用无访问，恢复不回填，写入和读取失败分开处理',async t=>{
  const {change,copy,call,history,advance,entries,counts,capture,events,timers} = await rig(t);
  await change('text');
  const before=await counts();
  await change('protected');
  assert.equal(events.at(-1).reason,'protected');
  assert.equal((await counts()).reads,before.reads);
  assert.equal(entries(),1);
  capture.stop();
  const stopped=await counts();
  await call('copy','other');
  assert.equal(timers.size,0);
  assert.deepEqual(await counts(),stopped);
  capture.start();
  await advance();
  assert.equal(entries(),1);
  const old=await call('paste');
  await call('failWrite',true);
  assert.equal(await copy(history.list()[0].text),false);
  assert.deepEqual(await call('paste'),old);
  assert.equal((await counts()).writes,0);
  assert.equal(capture.enabled,true);
  await change('text');
  assert.equal(entries(),2);
  assert.equal(history.list().length,1);
  await call('failRead',true);
  await change('png');
  assert.equal(events.at(-1).reason,'failed');
  assert.equal(capture.enabled,false);
  assert.equal(timers.size,0);
  assert.equal(entries(),2);
  assert.doesNotMatch(JSON.stringify([events,history.list()]),/EXCLUDED|合成基线|合成文本乙/);
});
