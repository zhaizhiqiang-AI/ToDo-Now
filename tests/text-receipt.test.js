'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {once,receiverStatus}=require('./text-receipt');
const {mode}=require('../scripts/check-text-receipt');

function trial(){
  const context={app:new EventEmitter(),wc:new EventEmitter(),win:new EventEmitter(),power:new EventEmitter(),faults:[]};
  const state={count:9,writes:0};
  const adapter={
    ClipboardItem:class {
      constructor(value){this.value=value;this.types=Object.keys(value);}
      async getType(type){return new Blob([this.value[type]],{type});}
    },
    async write(items) {
      assert.equal(items.length,1);
      assert.deepEqual(items[0].types,['text/plain']);
      assert.equal(items[0].value['text/plain'],'ToDo Now · 合成文字 🌱');
      state.writes++;
      state.count++;
      return true;
    }
  };
  return {state,context,adapter,run:confirm=>once(adapter,()=>state.count,context,confirm)};
}

test('文字专用入口拒绝缺失、重复、混合和夹带载荷参数',()=>{
  assert.equal(mode(['--rehearse']),false);
  assert.equal(mode(['--authorized-text-only']),true);
  for(const args of [null,[],['--authorized-paste-pair'],['--authorized-text-only','text'],
    ['--authorized-text-only','--rehearse'],['--rehearse','--rehearse']])assert.throws(()=>mode(args));
});

test('只写固定文字一次，变更编号与独立接收端都须匹配，不发送图片或补写',async()=>{
  for(const code of [0,10,11,12,13,14,15,16,17,18,19]){
    const {run,state}=trial();
    let calls=0;
    const result=await run((expected,signal)=>{
      calls++;
      assert.equal(expected,state.count);
      assert.equal(signal.aborted,false);
      return receiverStatus(code,null);
    });
    assert.equal(result==='matched',code===0);
    assert.equal(state.writes,1);
    assert.equal(calls,1);
  }
  assert.notEqual(receiverStatus(0,'SIGTERM'),'matched');
  assert.notEqual(receiverStatus(null,null),'matched');
});

test('写入确认失败不启动读取，粘贴期间外部变化或锁屏后即便返回匹配也不通过',async()=>{
  const {run,adapter}=trial();
  adapter.write=async()=>true;
  let read=false;
  await assert.rejects(run(()=>{read=true;}));
  assert.equal(read,false);
  for(const cause of ['changed','interrupted']){
    const {run,state,context}=trial();
    const result=await run((expected,signal)=>{
      if(cause==='changed')state.count++;
      else {
        context.power.emit('lock-screen');
        context.power.emit('unlock-screen');
        assert.equal(signal.aborted,true);
      }
      return 'matched';
    });
    assert.equal(result,cause);
    assert.equal(state.writes,1);
    for(const name of ['app','wc','win','power']) assert.deepEqual(context[name].eventNames(),[]);
  }
});
