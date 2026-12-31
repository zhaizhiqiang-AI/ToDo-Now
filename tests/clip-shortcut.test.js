'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./action-fixtures');
const { createClipShortcut,createCopyFocus } = require('../main/clip-shortcut');
const { createHistory } = require('../renderer/model.mjs');

function setup() {
  const { adapters, bindings } = createFixture(null);
  const events = [], revealed = [];
  const service = createClipShortcut({
    registry: adapters.shortcuts,
    reveal: id => revealed.push(id),
    send: state => events.push(state)
  });
  return { service, adapters, bindings, revealed, events };
}

function focusCase(change={}) {
  let time=100;
  const events=[];
  const app={isActive:()=>true,isHidden:()=>false,hide:()=>events.push('yield'),show:()=>events.push('show')};
  const win={isDestroyed:()=>false,isFocused:()=>true,isMinimized:()=>false,isVisible:()=>true,blur:()=>events.push('blur')};
  const focus=createCopyFocus({platform:change.platform||'darwin',now:()=>time,
    win:Object.assign(win,change.win),app:Object.assign(app,change.app),singleWindow:()=>change.single!==false,
    beforeReturn:change.beforeReturn});
  return {focus,events,advance:ms=>time+=ms};
}

test('上一轮回焦的隐藏通知先遮盖，极快的多次按键合并到一次新唤起，普通按键不延迟',()=>{
  const {adapters,bindings}=createFixture(null);
  const events=[],timers=new Set();
  const service=createClipShortcut({registry:adapters.shortcuts,reveal:tool=>events.push(tool),
    send:state=>events.push(state.result),later(fn){timers.add(fn);return fn;},clear:fn=>timers.delete(fn)});
  const {focus}=focusCase({beforeReturn:service.beginReturn});
  service.select('option');
  const press=[...bindings.values()][0];
  focus.begin()(true);
  focus.release(true);
  const [oldTimer]=timers;
  press();press();
  assert.deepEqual(events,['registered']);
  events.push('conceal');
  service.settleReturn();
  oldTimer();
  assert.deepEqual(events,['registered','conceal','clip','received']);
  assert.equal(timers.size,0);
  press();
  assert.equal(events.at(-1),'clip');
  focus.shortcut();
  focus.release(false,true);
  const [newTimer]=timers;
  press();
  oldTimer();
  assert.equal(events.length,5);
  newTimer();
  assert.equal(events.length,6);
  assert.equal(timers.size,0);
  service.dispose();
});

test('回焦期间停用、隐藏、锁屏、改选、主动切走、过期或退出均丢弃等候中的按键',()=>{
  for(const reason of ['off','hide','lock-screen','switch','cancel','late','dispose']) {
    const {adapters,bindings}=createFixture(null);
    const events=[];
    let activeTimer,at=0;
    const service=createClipShortcut({registry:adapters.shortcuts,reveal:tool=>events.push(tool),
      send:s=>events.push(s.result),now:()=>at,later(fn,ms){assert.equal(ms,150);return activeTimer=fn;},
      clear(fn){assert.equal(fn,activeTimer);activeTimer=null;}});
    service.select('shift');
    service.beginReturn();
    const stale=activeTimer;
    [...bindings.values()][0]();
    if (reason==='off') service.select('off');
    else if (reason==='switch') {service.select('off');service.select('option');}
    else if (reason==='late') at=301;
    else if (reason==='dispose') service.dispose();
    else if (reason==='cancel') service.cancelReturn();
    else service.stop('interrupted');
    stale();
    service.settleReturn();
    assert.equal(activeTimer,null);
    assert.ok(!events.includes('clip') && !events.includes('received'));
    service.dispose();
  }
});

test('仅紧接成功复制的收起交还前台，不重复，不读取目标程序',()=>{
  const {focus,events}=focusCase();
  focus.begin()(true);
  focus.release(true);
  assert.deepEqual(events,['yield','show']);
  focus.release(true);
  assert.deepEqual(events,['yield','show','blur']);
  for (const result of [false,'unconfirmed','busy',undefined,1]) {
    const {focus,events}=focusCase();
    focus.begin()(result);
    focus.release(true);
    assert.deepEqual(events,['blur']);
  }
});

test('取消、重开、回执过期、普通收起、旧操作迟到均不改变应用前台',()=>{
  for (const reason of ['cancel','new','late','manual','tooSlow']) {
    const {focus,events,advance}=focusCase();
    const done=focus.begin();
    if (reason==='new') focus.begin();
    if (reason==='late') focus.cancel();
    done(true);
    if (reason==='cancel') focus.cancel();
    if (reason==='tooSlow') advance(1500);
    focus.release(reason!=='manual');
    assert.deepEqual(events,['blur']);
  }
});

test('用户已切换窗口、弹窗、真正隐藏或前台不可用时不切换应用',()=>{
  for (const change of [{win:{isFocused:()=>false}},{win:{isDestroyed:()=>true}},
    {app:{isHidden:()=>true}},{app:{isActive:()=>false}},{win:{isMinimized:()=>true}},
    {win:{isVisible:()=>false}},{platform:'linux'},{single:false}]) {
    const {focus,events}=focusCase(change);
    focus.begin()(true);
    focus.release(true);
    if (change.win?.isFocused || change.win?.isDestroyed) assert.deepEqual(events,[]);
    else assert.deepEqual(events,['blur']);
  }
});

test('只对外部快捷键唤起后的最终 Esc 交还一次前台，写入失败本身不触发收起',()=>{
  for (const result of [undefined,false,'unconfirmed','busy']) {
    const {focus,events}=focusCase();
    focus.shortcut();
    if (result!==undefined) focus.begin()(result);
    assert.deepEqual(events,[]);
    focus.release(false,true);
    focus.release(false,true);
    assert.deepEqual(events,['yield','show','blur']);
  }
});

test('没有后台唤起、旧回执、失焦、中断、普通折叠或错误参数均不能借用 Esc 切换应用',()=>{
  for (const mode of ['plain','stale','cancel','fold','false-claim','invalid']) {
    const {focus,events}=focusCase();
    const late=focus.begin();
    if (mode!=='plain') focus.shortcut();
    if (mode==='cancel') focus.cancel();
    if (mode==='stale') late(true);
    focus.release(['stale','false-claim'].includes(mode),mode==='invalid'?1:mode!=='fold');
    focus.release(false,true);
    assert.deepEqual(events,['blur','blur']);
  }
  for (const change of [{win:{isFocused:()=>false}},{win:{isVisible:()=>false}},
    {app:{isActive:()=>false}},{app:{isHidden:()=>true}},{platform:'linux'},{single:false}]) {
    const {focus,events}=focusCase(change);
    focus.shortcut();
    focus.release(false,true);
    assert.equal(events.includes('yield'),false);
  }
});

test('剪贴板快捷键默认关闭，拒绝自定义组合，仅能唤起历史，停用后旧回调失效', () => {
  const { service, bindings, revealed, events } = setup();
  assert.equal(bindings.size, 0);
  for (const bad of ['CommandOrControl+Shift+V','MediaPlayPause','__proto__',null, true]) service.select(bad);
  assert.equal(bindings.size, 0);
  assert.ok(events.every(event => event.result === 'blocked'));
  service.select('shift');
  const callback = bindings.get('CommandOrControl+Shift+V');
  callback();
  service.select('off');
  callback();
  assert.deepEqual(revealed, ['clip']);
  assert.equal(bindings.size, 0);
  assert.equal(events.at(-1).result, 'disabled');
  service.select('option');
  assert.ok(bindings.has('CommandOrControl+Alt+Shift+V'));
  service.dispose();
  service.select('shift');
  assert.equal(bindings.size, 0);
});

test('唤起时原窗口失效则释放组合，旧回调无效且不影响其他绑定', () => {
  const {adapters,bindings}=createFixture(null);
  const events=[];
  let attempts=0;
  const service=createClipShortcut({
    registry:adapters.shortcuts,
    reveal() { attempts++; throw Error('synthetic closed window'); },
    send:state=>events.push(state)
  });
  const other=()=>{};
  bindings.set('other',other);
  service.select('shift');
  const saved=bindings.get('CommandOrControl+Shift+V');
  saved();
  saved();
  assert.equal(attempts,1);
  assert.deepEqual(events.at(-1),{result:'failed',key:null});
  assert.deepEqual([...bindings.values()],[other]);
  service.dispose();
});

test('两进程都能注册时，仅实际收到事件且允许唤起的一方显示已响应', () => {
  const first=setup(), second=setup();
  const combo='CommandOrControl+Shift+V';
  first.service.select('shift');
  second.service.select('shift');
  assert.equal(first.events.at(-1).result,'registered');
  assert.equal(second.events.at(-1).result,'registered');
  const callback=first.bindings.get(combo);
  callback();
  callback();
  assert.deepEqual(first.events.map(e=>e.result),['registered','received']);
  assert.deepEqual(first.revealed,['clip','clip']);
  assert.equal(second.events.at(-1).result,'registered');
  first.service.select('off');
  callback();
  first.service.select('shift');
  callback();
  assert.equal(first.events.at(-1).result,'registered');
  first.service.dispose();
  second.service.dispose();
});

test('弹窗阻止唤起时仍为待试按，解除后由下一个按键触发',()=>{
  const {adapters,bindings}=createFixture(null);
  const events=[];
  let permitted=false;
  const service=createClipShortcut({registry:adapters.shortcuts,reveal:()=>permitted,send:e=>events.push(e.result)});
  service.select('shift');
  const callback=[...bindings.values()][0];
  callback();
  assert.deepEqual(events,['registered']);
  permitted=true;
  callback();
  assert.deepEqual(events,['registered','received']);
  service.dispose();
});

test('快捷键冲突和注册异常不覆盖其他注册，不静默换键', () => {
  const { service, adapters, bindings, events } = setup();
  const existing = () => {};
  bindings.set('CommandOrControl+Shift+V', existing);
  service.select('shift');
  assert.equal(events.at(-1).result, 'conflict');
  adapters.conflict = true;
  service.select('option');
  assert.equal(events.at(-1).result, 'conflict');
  adapters.shortcuts.register = () => { throw Error('fixture'); };
  service.select('option');
  assert.equal(events.at(-1).result, 'failed');
  service.dispose();
  assert.deepEqual([...bindings.values()], [existing]);
});

test('注册后核对失败时回滚，注销失败也先停用响应并允许重试', () => {
  const { service, adapters, bindings, events, revealed } = setup();
  const { isRegistered, unregister } = adapters.shortcuts;
  adapters.shortcuts.isRegistered = () => false;
  service.select('option');
  assert.equal(events.at(-1).result, 'conflict');
  assert.equal(bindings.size, 0);
  adapters.shortcuts.isRegistered = isRegistered;
  service.select('shift');
  adapters.shortcuts.unregister = () => { throw Error('synthetic'); };
  service.select('off');
  assert.equal(events.at(-1).result, 'release-failed');
  bindings.get('CommandOrControl+Shift+V')();
  assert.deepEqual(revealed, []);
  adapters.shortcuts.unregister = unregister;
  service.select('off');
  assert.equal(bindings.size, 0);
});

test('已经登记却在回执前抛错时能释放预设，回滚失败时保留手动停用入口',()=>{
  for(const failRelease of [false,true]) {
    const {service,adapters,bindings,events,revealed}=setup();
    const other=()=>{};
    bindings.set('other',other);
    const registry=adapters.shortcuts;
    const original=registry.unregister;
    let stale;
    registry.register=(combo,callback)=>{
      bindings.set(combo,callback);
      stale=callback;
      throw Error('registration interrupted');
    };
    if(failRelease) registry.unregister=()=>{throw Error('release interrupted');};
    service.select('option');
    stale();
    assert.deepEqual(revealed,[]);
    if(failRelease) {
      assert.deepEqual(events.at(-1),{result:'release-failed',key:'option'});
      registry.unregister=original;
      service.select('off');
      assert.deepEqual(events.at(-1),{result:'disabled',key:null});
    } else assert.deepEqual(events.at(-1),{result:'failed',key:null});
    assert.deepEqual([...bindings.keys()],['other']);
    assert.equal(bindings.get('other'),other);
    service.dispose();
  }
});

test('采集重复项保留稳定选择及收藏，分别清除两类数据', () => {
  const history = createHistory();
  const first = history.add('置顶');
  history.star(first);
  history.add('普通');
  assert.equal(history.add('置顶', true), first);
  assert.equal(history.list(true)[0].id, first);
  history.clearStarred();
  assert.deepEqual(history.list().map(row => row.text), ['普通']);
  assert.equal(history.list(true).length, 0);
  history.star(history.add('新收藏'));
  history.clearUnstarred();
  assert.deepEqual(history.list().map(row => row.text), ['新收藏']);
});
