'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mode}=require('../scripts/check-shortcut-delivery');
const {onePress}=require('./shortcut-delivery');
const combo='CommandOrControl+Alt+Shift+V';

function simulation() {
  const state={confirmed:false,focused:true,shown:false,clock:1,added:0,removed:0,halted:0};
  const events=[];
  const registry={
    isRegistered:key=>key===combo && !!state.bound,
    register(key,fn) {
      assert.equal(key,combo);
      state.added++;
      state.bound=fn;
      return true;
    },
    unregister(key) {
      assert.equal(key,combo);
      state.removed++;
      state.bound=null;
    }
  };
  const guard=onePress(registry,{
    available:()=>state.focused,confirmed:()=>state.confirmed,ready:()=>state.shown,
    deadline:()=>100,now:()=>state.clock,log:step=>events.push(step),after:()=>events.push('shown'),
    halt:()=>{state.halted++;}
  });
  const register=()=>guard.register(combo,()=>events.push('received'));
  return {state,guard,events,register,registry};
}

test('实测参数与演练互斥，点击确认前无登记，不抢占已登记的组合',()=>{
  assert.equal(mode(['--rehearse']),'rehearse');
  assert.equal(mode(['--press-option-once']),'physical');
  for(const args of [[],['--press-option-once','--rehearse'],['--press'],['--rehearse','--extra']])
    assert.throws(()=>mode(args));
  const {state,guard,register}=simulation();
  assert.throws(()=>guard.register('CommandOrControl+Shift+V',()=>{}));
  assert.equal(register(),false);
  state.confirmed=true;
  state.bound=()=>{};
  assert.equal(register(),false);
  guard.release();
  assert.equal(state.added+state.removed,0);
});

test('一次试按先释放再响应，重复回调、二次登记和结束清理不重复执行',()=>{
  const {state,guard,register,events}=simulation();
  state.confirmed=true;
  assert.ok(register());
  state.shown=true;
  const fire=state.bound;
  fire();
  fire();
  assert.equal(register(),false);
  guard.release();
  assert.equal(state.added,1);
  assert.equal(state.removed,1);
  assert.deepEqual(events,['callback','released','received','shown']);
});

test('提示前、失焦、超时和已取消时的回调不接受，分别报告状态，绝不换键重试',()=>{
  for(const reason of ['early','focus-lost','late','cancel']) {
    const {state,guard,register,events}=simulation();
    state.confirmed=true;
    assert.ok(register());
    const fire=state.bound;
    state.shown=reason!=='early';
    state.focused=reason!=='focus-lost';
    if(reason==='late') state.clock=100;
    if(reason==='cancel') guard.release();
    fire();
    guard.release();
    assert.deepEqual(events,reason==='cancel'?['released']:['callback','released',reason]);
    assert.equal(state.halted,reason==='cancel'?0:1);
    assert.equal(state.removed,1);
    assert.equal(register(),false);
  }
});

test('登记生效后异常会释放，失效回调不能重新唤起或登记',()=>{
  const {state,registry,events,register}=simulation();
  state.confirmed=true;
  const bind=registry.register;
  let stale;
  registry.register=(key,fn)=>{
    bind(key,fn);
    stale=fn;
    throw Error('registration interrupted');
  };
  assert.equal(register(),false);
  stale();
  assert.equal(register(),false);
  assert.equal(state.added,1);
  assert.equal(state.removed,1);
  assert.deepEqual(events,['released']);
});

test('释放抛错或回读仍登记时中止，不报告送达，只允许收尾清理',()=>{
  for(const fault of ['throw','still-bound']){
    const {state,registry,guard,events,register}=simulation();
    state.confirmed=state.shown=true;
    assert.equal(register(),true);
    const release=registry.unregister;
    registry.unregister=()=>{if(fault==='throw')throw Error('unavailable');};
    const fire=state.bound;
    fire();
    fire();
    assert.equal(state.halted,1);
    assert.deepEqual(events,['callback','release-failed']);
    assert.equal(register(),false);
    registry.unregister=release;
    guard.release();
    assert.deepEqual(events,['callback','release-failed','released']);
    assert.equal(state.removed,1);
    assert.equal(state.bound,null);
  }
});
