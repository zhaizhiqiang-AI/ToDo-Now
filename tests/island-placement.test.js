'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createCapture, bindInputLifecycle } = require('../main/clipboard-capture');
const { createIslandPlacement, getIslandLayout } = require('../main/layout');

function fixture(options = {}) {
  const a = { id: 0, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { y: 37 } };
  const b = { id: 2, scaleFactor: 1, bounds: { x: -1440, y: -900, width: 1440, height: 900 }, workArea: { y: -876 } };
  const state = {
    a, b, displays: [a, b], primary: a, point: { x: 756, y: 10 }, now: 0,
    events: [], reads: 0, detached: 0
  };
  const screen = {
    getAllDisplays: () => state.displays,
    getPrimaryDisplay: () => state.primary,
    getCursorScreenPoint() { state.reads++; return state.point; },
    getDisplayNearestPoint(point) { return point.x < 0 ? b : a; }
  };
  const win = {
    isDestroyed: () => false,
    setBounds(bounds) { state.bounds = bounds; state.events.push(['bounds', bounds]); },
    setIgnoreMouseEvents(ignore) { state.ignored = ignore; },
    webContents: {
      isDestroyed: () => false,
      send(event, value) { state.events.push([event, value]); }
    }
  };
  state.island = createIslandPlacement({
    screen, win, now: () => state.now,
    onDetach() { state.detached++; state.events.push(['conceal']); },
    ...options
  });
  state.island.sync();
  return state;
}

test('收起热区只含可见的两侧，隐藏部分让出鼠标且不触发跨屏，展开画布不变', () => {
  for (const left of [false,true]) for (const right of [false,true]) {
    const s=fixture();
    const {hotRect,bounds,metrics}=getIslandLayout(s.a,'live',{left,right});
    assert.equal(hotRect.x,656-(left?52:0));
    assert.equal(hotRect.width,200+(left?52:0)+(right?62:0));
    assert.equal(metrics.leftEarWidth,52);
    assert.equal(metrics.rightEarWidth,62);
    assert.deepEqual(getIslandLayout(s.a,'peek',{left,right}).hotRect,getIslandLayout(s.a,'peek').bounds);
    s.island.sync('live');
    s.island.visibleEars(left,right);
    s.island.visibleEars('wrong',null);
    for(const [x,hit] of [[580,false],[603,false],[604,left],[655,left],[656,true],[855,true],[856,right],[917,right],[918,false]]) {
      s.point={x,y:3};
      s.island.poll(true);
      assert.equal(s.ignored,!hit);
      assert.deepEqual(s.bounds,bounds);
    }
    s.point={x:-590,y:-890};
    for(s.now of [0,150]) s.island.poll(true);
    assert.deepEqual(s.bounds,right?getIslandLayout(s.b,'live').bounds:bounds);
  }
});

test('保留物理开槽，耳宽独立于显隐，窄屏先缩耳再缩中心，三态画布同宽',()=>{
  const {a}=fixture();
  a.workArea.y=33;
  for (const [left,right,total] of [[true,false,237],[true,true,299],[false,true,247],[false,false,185]]) {
    const ears={left,right};
    const live=getIslandLayout(a,'live',ears,185);
    assert.deepEqual(live.hotRect,{x:663.5-(left?52:0),y:0,width:total,height:33});
    for(const mode of ['live','peek','alert']) {
      const {metrics,bounds}=getIslandLayout(a,mode,ears,185);
      assert.equal(metrics.coreWidth,185);
      assert.equal(metrics.leftEarWidth,52);
      assert.equal(metrics.rightEarWidth,62);
      assert.equal(bounds.x,524);
      assert.equal(bounds.width,464);
      assert.equal(metrics.centerX,232);
    }
  }
  for (const width of [320,240,180,51]) {
    const display={...a,bounds:{...a.bounds,width}};
    const {metrics,bounds,hotRect}=getIslandLayout(display,'live');
    assert.equal(metrics.coreWidth,Math.min(bounds.width,200));
    assert.ok(metrics.leftEarWidth>=0 && metrics.rightEarWidth>=0);
    assert.ok(hotRect.x>=bounds.x && hotRect.x+hotRect.width<=bounds.x+bounds.width);
  }
});

test('仅双侧隐藏且正在采集才在刘海外预留 14 点，极窄时不得超出画布',()=>{
  const {a}=fixture();
  for (const left of [false,true]) for (const right of [false,true]) {
    const base=getIslandLayout(a,'live',{left,right},185);
    for (const capturing of [false,true,1,undefined]) {
      const ears={left,right,capturing};
      const layout=getIslandLayout(a,'live',ears,185);
      const extra=!left && !right && capturing===true ? 14 : 0;
      assert.equal(layout.hotRect.x,base.hotRect.x-extra);
      assert.equal(layout.hotRect.width,base.hotRect.width+extra);
      assert.deepEqual(layout.bounds,base.bounds);
      assert.deepEqual(layout.metrics,base.metrics);
      assert.equal(layout.metrics.indicatorWidth,14);
      for (const mode of ['peek','alert']) {
        const expanded=getIslandLayout(a,mode,ears,185);
        assert.deepEqual(expanded.hotRect,expanded.bounds);
        assert.equal(expanded.metrics.indicatorWidth,14);
      }
    }
  }
  for(const [width,extra] of [[250,13],[233,4],[224,0],[210,0]]){
    const screen={...a,bounds:{...a.bounds,width}};
    const {metrics,hotRect,bounds}=getIslandLayout(screen,'live',{left:false,right:false,capturing:true});
    assert.equal(metrics.indicatorWidth,extra);
    assert.equal(hotRect.width,metrics.coreWidth+extra);
    assert.ok(hotRect.x>=bounds.x && hotRect.x+hotRect.width<=bounds.x+bounds.width);
  }
});

test('采集启动、手动停止和锁屏立即同步指示热区，显隐参数不能修改主进程采集状态',()=>{
  const s=fixture(),pending=new Set(),power=new EventEmitter();
  const capture=createCapture({
    source:{}, send:()=>s.island.captureChanged(capture.enabled),
    schedule:fn=>{pending.add(fn);return fn;},cancel:fn=>pending.delete(fn)
  });
  const lifecycle=bindInputLifecycle([capture],{
    power,app:new EventEmitter(),win:new EventEmitter(),wc:new EventEmitter()
  });
  s.island.visibleEars(false,false,true);
  s.island.sync('live');
  s.events.length=0;
  function hit(x,expected) {
    s.point={x,y:5};
    s.island.poll(true);
    assert.equal(s.ignored,!expected);
  }
  hit(642,false);
  assert.equal(capture.start(),true);
  hit(641,false);
  hit(642,true);
  hit(655,true);
  hit(856,false);
  s.island.visibleEars(false,true,false);
  hit(642,false);
  hit(856,true);
  s.island.visibleEars(true,false);
  hit(580,false);
  hit(604,true);
  hit(856,false);
  s.island.visibleEars(false,false,false);
  hit(604,false);
  hit(642,true);
  capture.stop();
  hit(642,false);
  assert.equal(capture.start(),true);
  hit(642,true);
  power.emit('lock-screen');
  power.emit('unlock-screen');
  assert.equal(capture.enabled,false);
  assert.equal(pending.size,0);
  hit(642,false);
  hit(656,true);
  assert.ok(s.events.every(([name])=>name==='todo-now:hover'));
  lifecycle.dispose();
});

function screens() {
  const calls=[];
  const queryGeometry=done=>{
    const call={done,cancelled:false};
    calls.push(call);
    return {kill(){call.cancelled=true;}};
  };
  return {calls,queryGeometry,platform:'darwin'};
}
const builtIn={id:0,width:1512,left:663.5,right:663.5,height:33};
const second={id:2,width:1440,left:640,right:640,height:33};
const latest=s=>s.events.findLast(([name])=>name==='todo-now:layout')[1];

test('收窄后的旧左侧 24 点不响应悬停或跨屏，新的左边界仍可唤起',()=>{
  const fake=screens(),s=fixture(fake);
  s.island.sync('live');
  s.island.refreshGeometry();
  fake.calls[0].done(null,JSON.stringify([builtIn,second]));
  for(let x=588;x<=611;x++) {
    s.point={x,y:6};
    s.island.poll(true);
    assert.equal(s.ignored,true);
  }
  for(const [x,start] of [[-876,0],[-853,150]]){
    s.point={x,y:-894};
    for(s.now of [start,start+140]) s.island.poll(true);
    assert.equal(latest(s).coreWidth,185);
  }
  s.point.x=-852;
  for(s.now of [300,419]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,185);
  s.now=420;
  s.island.poll(true);
  assert.equal(latest(s).coreWidth,160);
  assert.equal(s.ignored,false);
  s.island.visibleEars(false,true);
  s.island.poll(true);
  assert.equal(s.ignored,true);
});

test('双侧隐藏时按各屏实测位置命中采集点，停采撤销跨屏停留，重启须重新停留',()=>{
  const fake=screens(),s=fixture(fake);
  s.island.visibleEars(false,false);
  s.island.captureChanged(true);
  s.island.sync('live');
  s.island.refreshGeometry();
  fake.calls[0].done(null,JSON.stringify([builtIn,second]));
  s.point={x:649,y:4};
  s.island.poll(true);
  assert.equal(s.ignored,true);
  s.point.x=650;
  s.island.poll(true);
  assert.equal(s.ignored,false);
  s.point={x:-815,y:-895};
  for(s.now of [0,200]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,185);
  s.point.x=-814;
  s.island.poll(true);
  s.island.captureChanged(false);
  s.island.captureChanged(true);
  for(s.now of [500,619]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,185);
  s.now=620;
  s.island.poll(true);
  assert.equal(latest(s).coreWidth,160);
  assert.equal(s.ignored,false);
  s.island.captureChanged(false);
  s.island.poll(true);
  assert.equal(s.ignored,true);
  s.point={x:650,y:4};
  for(s.now of [1000,1400]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,160);
});

test('物理开槽按编号匹配，重排及跨屏不混用，折叠和跨屏热区跟随测量值',()=>{
  const fake=screens(),s=fixture(fake);
  s.island.sync('live');
  s.island.refreshGeometry();
  assert.equal(fake.calls.length,1);
  fake.calls[0].done(null,JSON.stringify([second,builtIn]));
  assert.equal(latest(s).coreWidth,185);
  assert.equal(Object.hasOwn(latest(s),'id'),false);
  s.point={x:611,y:4};
  s.island.poll(true);
  assert.equal(s.ignored,true);
  s.point.x=612;
  s.island.poll(true);
  assert.equal(s.ignored,false);
  s.island.visibleEars(false,true);
  s.island.poll(true);
  assert.equal(s.ignored,true);
  s.point={x:-570,y:-895}; // 在估算右耳内，已超出实测区域
  for(s.now of [0,150]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,185);
  s.point.x=-585;
  for(s.now of [200,330]) s.island.poll(true);
  assert.equal(latest(s).coreWidth,160);
  assert.equal(fake.calls.length,1);
  s.displays=[s.b,s.a];
  s.island.reflow();
  fake.calls[1].done(null,JSON.stringify([builtIn,second]));
  assert.equal(latest(s).coreWidth,160);
  s.displays=[s.a];
  s.island.reflow(s.b.id);
  fake.calls[2].done(null,JSON.stringify([second,builtIn]));
  assert.equal(s.detached,1);
  assert.equal(latest(s).coreWidth,185);
  assert.equal(s.island.mode,'live');
});

test('只接收最新一轮的结果，失效、重号、缺字段、无开槽和宽度不符均回退，退出后无回调',()=>{
  const fake=screens(),s=fixture(fake);
  s.island.refreshGeometry();
  s.island.reflow();
  assert.ok(fake.calls[0].cancelled);
  fake.calls[1].done(null,JSON.stringify([builtIn]));
  fake.calls[0].done(new Error('stale'));
  assert.equal(latest(s).coreWidth,185);
  for (const bad of [null,'{','{}','[]',JSON.stringify([builtIn,builtIn]),
    ...[{left:0},{right:null},{height:undefined},{id:'0'},{id:3},{left:756,right:756},
      {right:465},{width:1600,left:715,right:715}].map(diff=>JSON.stringify([{...builtIn,...diff}]))]) {
    s.island.reflow();
    fake.calls.at(-1).done(bad===null?new Error('unavailable'):null,bad);
    assert.equal(latest(s).coreWidth,200);
    s.island.reflow();
    fake.calls.at(-1).done(null,JSON.stringify([builtIn]));
    assert.equal(latest(s).coreWidth,185);
  }
  s.island.refreshGeometry();
  s.island.dispose();
  const count=s.events.length;
  assert.ok(fake.calls.at(-1).cancelled);
  fake.calls.at(-1).done(null,'[]');
  s.island.refreshGeometry();
  assert.equal(s.events.length,count);
  assert.ok(fake.calls.at(-1).cancelled);
});

test('非 macOS、隔离测试、缺失适配器不获取屏幕信息，调用失败保持估算',()=>{
  for (const options of [{platform:'linux'},{checking:true},{windowCheck:true},{queryGeometry:undefined}]) {
    const fake=screens(),s=fixture({...fake,...options});
    s.island.refreshGeometry();
    s.island.reflow();
    assert.equal(fake.calls.length,0);
    assert.equal(latest(s).coreWidth,200);
  }
  const s=fixture({platform:'darwin',queryGeometry(){throw Error('unavailable');}});
  s.island.refreshGeometry();
  assert.equal(latest(s).coreWidth,200);
});

test('快捷键直接转到负坐标屏，先同步移出再唤起，下一轮不再向空搜索发送移出', () => {
  for (const mode of ['live', 'peek']) {
    const s = fixture();
    s.island.sync(mode);
    s.island.poll(true);
    assert.deepEqual(s.events.at(-1), ['todo-now:hover', true]);
    s.events.length = 0;
    s.point = { x: -1300, y: -350 };
    assert.equal(s.island.reveal('clip'), true);
    assert.equal(s.reads, 2);
    const layout = getIslandLayout(s.b, 'peek');
    assert.deepEqual(s.events, [
      ['bounds', layout.bounds], ['todo-now:layout', layout.metrics],
      ['todo-now:hover', false], ['todo-now:show-tool', 'clip']
    ]);
    s.events.length = 0;
    for (s.now = 80; s.now <= 320; s.now += 80) s.island.poll(true);
    assert.deepEqual(s.events, []);
    assert.equal(s.detached, 0);
  }
});

test('跨屏停留必须连续，隐藏、锁屏、工作区变化和轮询间的展开都使旧计时失效', () => {
  for (const interrupt of [
    s => s.island.poll(false),
    s => s.island.reset(),
    s => { s.b.workArea.y = -867; s.island.reflow(); },
    s => { s.island.sync('peek'); s.island.sync('live'); }
  ]) {
    const s = fixture();
    s.island.sync('live');
    s.point = { x: -720, y: -891 };
    s.island.poll(true);
    interrupt(s);
    for (s.now of [2000, 2119]) {
      s.island.poll(true);
      assert.deepEqual(s.bounds, getIslandLayout(s.a, 'live').bounds);
    }
    s.now = 2120;
    s.island.poll(true);
    assert.deepEqual(s.bounds, getIslandLayout(s.b, 'live').bounds);
    assert.equal(s.ignored, false);
    assert.equal(s.detached, 0);
  }
});

test('工作区和主屏变化保留展开中的锚点，不遮盖页面或调用中断路径', () => {
  const s = fixture();
  s.point = { x: -720, y: -890 };
  s.island.reveal('clip');
  s.point = { x: 756, y: 10 };
  s.b.workArea.y = -862;
  s.island.reflow();
  assert.deepEqual(s.bounds, getIslandLayout(s.b, 'peek').bounds);
  s.primary = s.b;
  s.island.reflow(s.a.id);
  assert.deepEqual(s.bounds, getIslandLayout(s.b, 'peek').bounds);
  assert.equal(s.detached, 0);
});

test('锚点移除先遮盖再按收起尺寸迁移，兼容断开事件和屏幕列表先后到达', () => {
  for (const eventFirst of [true, false]) {
    const s = fixture();
    s.point = { x: -720, y: -890 };
    s.island.reveal('clip');
    s.events.length = 0;
    if (eventFirst) s.island.reflow(s.b.id);
    else { s.displays = [s.a]; s.island.reflow(); }
    const layout = getIslandLayout(s.a, 'live');
    assert.deepEqual(s.events, [
      ['todo-now:hover', false], ['conceal'], ['bounds', layout.bounds], ['todo-now:layout', layout.metrics]
    ]);
    assert.equal(s.island.mode, 'live');
    assert.equal(s.ignored, true);
    s.displays = [s.a];
    s.island.reflow(s.b.id);
    assert.equal(s.detached, 1);
  }
});

test('快捷键采样时目标屏或锚点刚消失，不在错误屏幕上打开剪贴板', () => {
  for (const lostAnchor of [true, false]) {
    const s = fixture();
    s.point = { x: -720, y: -890 };
    s.displays = [lostAnchor ? s.b : s.a];
    s.primary = s.displays[0];
    assert.equal(s.island.reveal('clip'), false);
    assert.equal(s.events.some(([event]) => event === 'todo-now:show-tool'), false);
    assert.equal(s.detached, Number(lostAnchor));
    if (lostAnchor) assert.equal(s.island.mode, 'live');
  }
});

test('隔离检查沿用主屏，不查询真实指针或接管鼠标', () => {
  const s = fixture({ checking: true, windowCheck: true });
  s.point = { x: -720, y: -890 };
  s.island.sync('live');
  s.island.poll(true);
  s.island.reveal('clip');
  assert.equal(s.reads, 0);
  assert.deepEqual(s.bounds, getIslandLayout(s.a, 'peek').bounds);
  assert.equal(s.ignored, true);
});
