'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createCodexAccount,createCodexReporter}=require('../main/codex-account');
const {bindInputLifecycle}=require('../main/clipboard-capture');
const {snapshot}=require('../main/usage');

const base=1800000000000, period=300000, TTL=900000;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const row=(usedPercent=0,seconds=7200)=>({usedPercent,resetsAt:base/1000+seconds,windowDurationMins:300});
const bucket=()=>({limitId:'codex',primary:row()});
const response=(rateLimits=bucket())=>({result:{rateLimits}});

// 只使用带手动应答的替身和合成时钟。测试过程无真实上游、文件或网络传输。
function harness() {
  const calls=[],timers=new Map(),changes=[];
  let time=base,offset=0,skew=0,serial=0;
  const account=createCodexAccount({
    read:signal=>new Promise((resolve,reject)=>calls.push({signal,resolve,reject})),
    changed:()=>changes.push(account.sample()), now:()=>time+offset, monotonic:()=>time-base+skew,
    later(fn,delay) { timers.set(++serial,{at:time+delay,fn}); return serial; },
    clear:id=>timers.delete(id)
  });
  async function advance(delta) {
    const end=time+delta;
    let wakes=0;
    while (timers.size) {
      assert.ok(++wakes<50,'短时间内不应反复唤醒');
      const [id,{at,fn}]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if (at>end) break;
      timers.delete(id);
      time=at;
      fn();
      await tick();
    }
    time=end;
  }
  return {account,calls,changes,timers,advance,jump:delta=>{time+=delta;},
    adjustWall:delta=>{offset+=delta;},adjustElapsed:delta=>{skew+=delta;}};
}

test('墙钟向前校正时，提前唤醒的周期重置不能提前发起五分钟查询',async()=>{
  const {account,calls,changes,timers,advance,adjustWall}=harness();
  account.start(true);
  calls[0].resolve(response({limitId:'codex',primary:row(95,60),secondary:row(30,420)}));
  await tick();
  adjustWall(240000);
  await advance(60000);
  assert.equal(calls.length,1);
  assert.equal(timers.size,1);
  assert.equal([...timers.values()][0].at,base+180000);
  assert.equal(changes.at(-1).next,base+540000);
  assert.deepEqual(Object.keys(account.sample().data.codex),['secondary']);
  await advance(120000);
  assert.deepEqual(account.sample(),{state:'expired',next:base+540000});
  assert.equal([...timers.values()][0].at,base+period);
  await advance(120000-1);
  assert.equal(calls.length,1);
  await advance(1);
  assert.equal(calls.length,2);
  assert.deepEqual(account.sample(),{state:'pending'});
  calls[1].resolve(response());
  await tick();
  assert.equal(account.sample().next,base+540000+period);
  account.dispose();
});

test('主动取样同步刷新时间并重新安排更近的到期点，校时后停用不会由旧回调恢复',async()=>{
  const {account,calls,timers,advance,adjustWall}=harness();
  account.start(true);
  calls[0].resolve(response({...bucket(),primary:row(99,450)}));
  await tick();
  const old=[...timers.values()][0].fn;
  await advance(30000);
  adjustWall(350000);
  const current=account.sample();
  assert.equal(current.next,base+650000);
  assert.equal(current.updatedAt,base);
  assert.equal(timers.size,1);
  assert.equal([...timers.values()][0].at,base+100000);
  await advance(70000);
  assert.deepEqual(account.sample(),{state:'expired',next:base+650000});
  const queued=[...timers.values()][0].fn;
  account.stop('interrupted');
  old();
  queued();
  await advance(TTL);
  assert.equal(calls.length,1);
  assert.equal(timers.size,0);
  assert.deepEqual(account.sample(),{state:'off'});
});

test('跨重置点的迟到应答也从收到时计满五分钟，校时不得延长原样本有效期',async()=>{
  for(const offset of [200000,310000]){
    const {account,calls,timers,advance,adjustWall}=harness();
    const previous=response({...bucket(),primary:row(95,301)});
    account.start(true);
    calls[0].resolve(previous);
    await tick();
    await advance(period+2000);
    calls[1].resolve(previous);
    await tick();
    adjustWall(offset);
    if(offset===200000) {
      assert.deepEqual(account.sample(),{state:'expired',next:base+802000});
      await advance(period-1);
      assert.equal(calls.length,2);
      await advance(1);
      assert.equal(calls.length,3);
    } else {
      account.sample();
      await advance(period);
      assert.equal(calls.length,2);
      assert.deepEqual(account.sample(),{state:'expired'});
      assert.equal(timers.size,0);
    }
    account.dispose();
  }
});

test('毫秒取整不抖动下次刷新时间，尚差半毫秒也不能提前派发，异常计时不会恢复',async()=>{
  for(const skew of [-0.5,-1001,NaN,Infinity]){
    const {account,calls,timers,advance,adjustElapsed,changes}=harness();
    account.start(true);
    calls[0].resolve(response());
    await tick();
    const count=changes.length;
    await advance(1000);
    adjustElapsed(skew);
    if (skew===-0.5) {
      assert.equal(account.sample().next,base+period);
      assert.equal(changes.length,count);
      await advance(period-1000);
      assert.equal(calls.length,1);
      assert.equal([...timers.values()][0].at,base+period+1);
      await advance(1);
      assert.equal(calls.length,2);
    } else {
      assert.deepEqual(account.sample(),{state:'expired'});
      assert.equal(timers.size,0);
      await advance(period);
      assert.equal(calls.length,1);
    }
    account.dispose();
  }
});

test('启动回执跳过单周期撤下、短暂过期与跨重置迟到，只报告首查和首次有效刷新',async()=>{
  for (const crossed of [false,true]) {
    const {account,calls,changes,advance}=harness(), outputs=[];
    const report=createCodexReporter((...args)=>outputs.push(args));
    const old=response({limitId:'codex',primary:row(93,60),secondary:row(40,crossed?301:120)});
    account.start(true);
    calls[0].resolve(old);
    await tick();
    await advance(period);
    if (crossed) {
      await advance(2000);
      calls[1].resolve(old);
      await tick();
      await advance(period);
    }
    assert.ok(changes.some(value=>value.state==='expired' && value.next));
    for (const status of changes) assert.equal(report(status),true);
    assert.deepEqual(outputs,[['ready-live']]);
    assert.equal(calls.length,crossed?3:2);
    calls.at(-1).resolve(response());
    await tick();
    assert.equal(report(account.sample()),false);
    await advance(period);
    calls.at(-1).resolve(response());
    await tick();
    assert.equal(report(account.sample()),false);
    account.stop();
    assert.equal(report(account.sample()),false);
    assert.deepEqual(outputs,[['ready-live'],['refreshed']]);
  }
});

test('短暂过期后真停用、认证失败或终止过期各报告一次，不吞掉结束状态',async()=>{
  for (const end of ['stopped','auth','expired']) {
    const {account,calls,changes,advance}=harness(), outputs=[];
    const report=createCodexReporter(label=>outputs.push(label));
    const old=response({...bucket(),primary:row(25,60)});
    account.start(true);
    calls[0].resolve(old);
    await tick();
    await advance(60000);
    if (end==='stopped') account.stop();
    else {
      await advance(period-60000);
      calls[1].resolve(end==='auth'?{error:'auth'}:old);
      await tick();
    }
    assert.deepEqual(changes.map(report),[...Array(changes.length-1).fill(true),false]);
    assert.equal(report(account.sample()),false);
    assert.deepEqual(outputs,['ready-live',end]);
  }
});

test('单次查询与失败仅交付一个白名单标签，未知错误正文和快照不会外传',async()=>{
  const {account,calls}=harness();
  account.start(false);
  calls[0].resolve(response());
  await tick();
  for (const [status,label] of [[account.sample(),'ready-once'],
    [{state:'failed',error:'cancelled'},'failed'],[{state:'failed',error:'synthetic text'},'failed'],
    [{state:'failed',error:'blocked',extra:'synthetic text'},'blocked']]) {
    const outputs=[], report=createCodexReporter((...args)=>outputs.push(args));
    assert.equal(report(status),false);
    assert.equal(report({state:'off'}),false);
    assert.deepEqual(outputs,[[label]]);
  }
  account.stop();
});

test('中断保留已结束的固定失败或过期状态，待刷新状态仍须立即停止',async()=>{
  for (const kind of ['failed','expired','waiting','ready']) {
    const {account,calls,timers,advance}=harness();
    account.start(kind!=='expired');
    calls[0].resolve(kind==='failed'?{error:'auth'}:response({
      limitId:'codex',primary:row(20,kind==='ready'?7200:10)
    }));
    await tick();
    await advance(10000);
    const ongoing=kind==='waiting' || kind==='ready';
    assert.equal(account.active,ongoing);
    account.stop('interrupted');
    account.stop('interrupted');
    await advance(TTL);
    assert.deepEqual(account.sample(),ongoing ? {state:'off'} :
      kind==='failed' ? {state:'failed',error:'auth'} : {state:'expired'});
    assert.equal(account.active,false);
    assert.equal(calls.length,1);
    assert.equal(timers.size,0);
    account.stop();
    assert.deepEqual(account.sample(),{state:'off'});
  }
});

test('显式启动后优先使用 codex 桶，隔离敏感字段，只保留本次快照，十五分钟撤下',async()=>{
  const {account,calls,changes,timers,advance}=harness();
  assert.deepEqual(account.sample(),{state:'off'});
  for (const bad of [undefined,null,1,'false',{}]) assert.equal(account.start(bad),false);
  assert.equal(calls.length,0);
  assert.equal(account.start(false),true);
  assert.equal(account.start(true),false);
  assert.deepEqual(account.sample(),{state:'pending'});
  assert.equal(calls.length,1);
  const secret='synthetic-private-text';
  const codex={primary:{...row(0),title:secret},secondary:{...row(100),windowDurationMins:10080},credits:secret};
  const result={rateLimits:{...bucket(),primary:row(48)},rateLimitsByLimitId:{codex,other:bucket()},email:secret};
  await advance(12);
  calls[0].resolve({result});
  await tick();
  const updatedAt=base+12,expiresAt=updatedAt+TTL;
  const data={updatedAt,codex:{
    primary:{used_percent:0,resets_at:base+7200000,window_minutes:300},
    secondary:{used_percent:100,resets_at:base+7200000,window_minutes:10080}
  }};
  const expected={state:'ready',updatedAt,expiresAt,data};
  assert.deepEqual(snapshot(data,updatedAt,{live:true}),{state:'ready',data});
  assert.deepEqual(account.sample(),expected);
  codex.primary.usedPercent=87;
  account.sample().data.codex.secondary.used_percent=99;
  assert.deepEqual(account.sample(),expected);
  assert.equal(JSON.stringify(changes).includes(secret),false);
  assert.equal(account.start(false),false);
  await advance(TTL-1);
  assert.deepEqual(account.sample(),expected);
  await advance(1);
  assert.deepEqual(account.sample(),{state:'expired'});
  assert.equal(timers.size,0);
  assert.equal(calls.length,1);
});

test('旧单桶仅在映射缺省或 null 时兼容，缺失周期不补齐，已重置的值不可用',async()=>{
  for (const extra of [{},{rateLimitsByLimitId:null}]) {
    const {account,calls,timers}=harness();
    account.start(false);
    const secondary={...row(85.5),windowDurationMins:null};
    calls[0].resolve({result:{...extra,rateLimits:{limitId:'codex',primary:row(98,0),secondary}}});
    await tick();
    assert.deepEqual(account.sample().data,{updatedAt:base,codex:{
      secondary:{used_percent:85.5,resets_at:base+7200000}
    }});
    account.stop();
    account.start(true);
    calls[1].resolve(response({limitId:'codex',primary:row(100,-1),secondary:null}));
    await tick();
    assert.deepEqual(account.sample(),{state:'expired'});
    assert.equal(timers.size,0);
  }
});

test('映射有歧义、缺失标识、非 Codex、畸形窗口、错误单位和超范围值不会回退或误报',async()=>{
  const good=response();
  const badMaps=[{},[],false,{'other':bucket()},{codex:null},{codex:{...bucket(),limitId:'other'}},
    Object.create({codex:bucket()})];
  const badRows=[null,[],{},row(null),row('90'),row(NaN),row(-1),row(101),{...row(),resetsAt:null},
    {...row(),resetsAt:base},{...row(),resetsAt:1.2},{...row(),windowDurationMins:0}];
  for (const reply of [null,[],{}, {result:{}},response(null),response({primary:row()}),
    response({...bucket(),limitId:'other'}),...badMaps.map(rateLimitsByLimitId=>({result:{...good.result,rateLimitsByLimitId}})),
    ...badRows.map(primary=>response({limitId:'codex',primary}))]) {
    const {account,calls,timers}=harness();
    account.start(true);
    calls[0].resolve(reply);
    await tick();
    assert.deepEqual(account.sample(),{state:'failed',error:'format'});
    assert.equal(timers.size,0);
  }
});

test('只有本次启用后的有效自动回包才标记已刷新，重置、取样、请求中和重新开启不能冒充',async()=>{
  const {account,calls,advance}=harness();
  account.start(true);
  calls[0].resolve(response({limitId:'codex',primary:row(50,3),secondary:row(40)}));
  await tick();
  assert.equal(account.sample().refreshed,undefined);
  await advance(3000);
  assert.equal(account.sample().refreshed,undefined);
  await advance(period-3000);
  assert.equal(calls.length,2);
  assert.equal(account.sample().refreshed,undefined);
  calls[1].resolve(response());
  await tick();
  assert.equal(account.sample().refreshed,true);
  assert.equal(account.sample().updatedAt,base+period);
  account.stop('interrupted');
  assert.deepEqual(account.sample(),{state:'off'});
  for(const repeat of [false,true]) {
    account.start(repeat);
    calls.at(-1).resolve(response());
    await tick();
    assert.equal(account.sample().refreshed,undefined);
    account.stop();
  }
  account.dispose();
});

test('每个周期独立重置，全部提前重置先清空数值，并在五分钟时单路刷新',async()=>{
  const {account,calls,changes,timers,advance}=harness();
  account.start(true);
  calls[0].resolve(response({limitId:'codex',primary:row(25,60),secondary:row(40,120)}));
  await tick();
  assert.equal(account.sample().expiresAt,base+120000);
  await advance(60000);
  assert.equal(account.sample().data.codex.primary,undefined);
  assert.equal(account.sample().data.codex.secondary.used_percent,40);
  await advance(60000);
  assert.deepEqual(account.sample(),{state:'expired',next:base+period});
  assert.equal(account.start(true),false);
  await advance(period-120001);
  assert.equal(calls.length,1);
  await advance(1);
  assert.equal(calls.length,2);
  assert.equal(account.sample().state,'pending');
  calls[1].resolve(response());
  await tick();
  assert.equal(account.sample().next,base+period*2);
  assert.equal(account.sample().data.updatedAt,base+period);
  assert.equal(account.sample().refreshed,true);
  assert.ok(changes.some(s=>s.state==='expired' && s.next));
  await advance(period);
  calls[2].resolve({error:'rate'});
  await tick();
  assert.deepEqual(account.sample(),{state:'failed',error:'rate'});
  assert.equal(timers.size,0);
  await advance(TTL);
  assert.equal(calls.length,3);
});

test('刷新跨过最后一个重置点时清空数值，五分钟后再查，不立即补查或重放旧值',async()=>{
  const {account,calls,timers,advance}=harness();
  const old=response({limitId:'codex',primary:row(95,110),secondary:{...row(24,301),windowDurationMins:10080}});
  account.start(true);
  calls[0].resolve(old);
  await tick();
  await advance(110000);
  assert.deepEqual(Object.keys(account.sample().data.codex),['secondary']);
  await advance(period-110000);
  assert.equal(calls.length,2);
  await advance(2000);
  assert.deepEqual(account.sample(),{state:'pending'});
  calls[1].resolve(old);
  await tick();
  assert.deepEqual(account.sample(),{state:'expired',next:base+2*period+2000});
  assert.equal(timers.size,1);
  await advance(period-1);
  assert.equal(calls.length,2);
  await advance(1);
  assert.equal(calls.length,3);
  assert.deepEqual(account.sample(),{state:'pending'});
  calls[2].resolve(response());
  await tick();
  assert.equal(account.sample().state,'ready');
  assert.equal(account.sample().next,base+3*period+2000);
  assert.equal(account.sample().refreshed,true);
  assert.deepEqual(Object.keys(account.sample().data.codex),['primary']);
  account.stop();
});

test('跨重置点待刷新仍受停用、原样本时效及旧回包限制，首次或单次查询不续查',async()=>{
  for (const mode of ['once','first','old','stop','ttl','failure']) {
    const {account,calls,timers,advance}=harness();
    account.start(mode!=='once');
    const first=mode==='once' || mode==='first';
    if (!first) {
      calls[0].resolve(response({...bucket(),primary:row(20,301)}));
      await tick();
      await advance(period);
    }
    await advance(2000);
    const reset=first?1:mode==='old'?300:301;
    calls.at(-1).resolve(response({...bucket(),primary:row(95,reset)}));
    await tick();
    if (mode==='stop' || mode==='ttl' || mode==='failure') {
      assert.deepEqual(account.sample(),{state:'expired',next:base+2*period+2000});
      if (mode==='stop') account.stop();
      else {
        await advance(period+2000);
        assert.equal(calls.length,3);
        // 第二次也跨过重置点。下次刷新将超过原成功样本的十五分钟上限。
        calls[2].resolve(mode==='failure'?{error:'network'}:response({...bucket(),primary:row(99,603)}));
        await tick();
      }
    }
    assert.deepEqual(account.sample(),mode==='stop'?{state:'off'}:
      mode==='failure'?{state:'failed',error:'network'}:{state:'expired'},mode);
    assert.equal(timers.size,0);
    const count=calls.length;
    await advance(TTL);
    assert.equal(calls.length,count);
  }
});

test('传输失败仅透出规定的错误，失败停刷，异常文本不返回，无传输时拒绝查询',async()=>{
  for (const error of ['auth','missing','unsafe','network','format','timeout','unavailable','cancelled','rate','blocked',
    'synthetic-message',new Error('synthetic-message')]) {
    const {account,calls,timers,changes}=harness();
    account.start(true);
    if (error instanceof Error) calls[0].reject(error);
    else calls[0].resolve({error,...response(),detail:'synthetic-message'});
    await tick();
    const expected=error instanceof Error || error==='synthetic-message' ? 'unavailable' : error;
    assert.deepEqual(account.sample(),{state:'failed',error:expected});
    assert.doesNotMatch(JSON.stringify(changes),/synthetic-message/);
    assert.equal(timers.size,0);
    assert.equal(account.start(true),false);
    account.stop();
    assert.deepEqual(account.sample(),{state:'off'});
  }
  const blocked=createCodexAccount({changed(){},now:()=>base});
  blocked.start(false);
  assert.deepEqual(blocked.sample(),{state:'failed',error:'blocked'});
});

test('持续刷新逐次计时，服务响应前不重叠，停用后清空旧值和排队中的刷新',async()=>{
  const {account,calls,timers,advance}=harness();
  account.start(true);
  for (let i=0;i<13;i++) {
    assert.equal(calls.length,i+1);
    assert.equal(account.start(false),false);
    await advance(500);
    calls[i].resolve(response());
    await tick();
    assert.equal(account.sample().next,base+(i+1)*(period+500));
    await advance(period-1);
    assert.equal(calls.length,i+1);
    if (i<12) await advance(1);
  }
  const queued=[...timers.values()][0].fn;
  account.stop();
  queued();
  await advance(period);
  assert.deepEqual(account.sample(),{state:'off'});
  assert.equal(calls.length,13);
  assert.equal(timers.size,0);
});

test('超时、时钟跳变和迟到回包均清理状态，旧定时器不影响新读取',async()=>{
  const {account,calls,timers,advance,jump}=harness();
  account.start(true);
  const old=[...timers.values()][0].fn;
  await advance(15000);
  assert.equal(calls[0].signal.aborted,true);
  assert.deepEqual(account.sample(),{state:'failed',error:'timeout'});
  account.stop();
  account.start(false);
  old();
  calls[0].resolve(response());
  await tick();
  assert.deepEqual(account.sample(),{state:'pending'});
  jump(15000);
  calls[1].resolve(response());
  await tick();
  assert.deepEqual(account.sample(),{state:'failed',error:'timeout'});
  account.stop();
  account.start(true);
  jump(-100);
  calls[2].resolve(response());
  await tick();
  assert.deepEqual(account.sample(),{state:'expired'});
  account.stop();
  account.start(true);
  calls[3].resolve(response());
  await tick();
  jump(TTL);
  assert.deepEqual(account.sample(),{state:'expired'});
  assert.equal(timers.size,0);
  assert.equal(calls.length,4);
});

test('手动取消、锁屏、休眠、退出时中止，迟到结果不恢复，销毁后不再接受启动',async()=>{
  const {account,calls,timers,advance}=harness();
  const app=new EventEmitter(),power=new EventEmitter(),win=new EventEmitter(),wc=new EventEmitter();
  bindInputLifecycle([account],{app,power,win,wc});
  account.start(true);
  account.stop();
  assert.equal(calls[0].signal.aborted,true);
  for (const [event,name,resume] of [[power,'lock-screen','unlock-screen'],[power,'suspend','resume'],
    [win,'hide'],[wc,'did-start-loading'],[app,'before-quit']]) {
    assert.equal(account.start(true),true);
    const call=calls.at(-1);
    event.emit(name);
    if (resume) event.emit(resume);
    assert.equal(call.signal.aborted,true);
    call.resolve(response());
    await tick();
    assert.deepEqual(account.sample(),{state:'off'});
    assert.equal(timers.size,0);
    const count=calls.length;
    await advance(period);
    assert.equal(calls.length,count);
  }
  assert.equal(account.start(false),false);
});

test('macOS 收起不中断三个五分钟周期，真正隐藏中止在途查询且重显不恢复',async()=>{
  const {account,calls,timers,advance}=harness();
  let visible=true;
  const win=Object.assign(new EventEmitter(),{
    isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false
  });
  const app=Object.assign(new EventEmitter(),{isHidden:()=>false});
  const wc=Object.assign(new EventEmitter(),{isDestroyed:()=>false});
  const lifecycle=bindInputLifecycle([account],{platform:'darwin',app,win,wc,power:new EventEmitter()});
  function fold() {
    win.emit('blur');
    win.emit('hide');
    lifecycle.observeVisibility(true);
    win.emit('show');
  }
  assert.equal(account.start(true),true);
  for (let i=0;i<=3;i++) {
    assert.equal(calls.length,i+1);
    fold();
    assert.equal(calls[i].signal.aborted,false);
    calls[i].resolve(response({limitId:'codex',primary:row(i*10)}));
    await tick();
    const current=account.sample();
    assert.equal(current.data.codex.primary.used_percent,i*10);
    assert.equal(current.next,base+(i+1)*period);
    await advance(period-1);
    fold();
    assert.deepEqual(account.sample(),current);
    assert.equal(calls.length,i+1);
    assert.equal(timers.size,1);
    await advance(1);
  }
  assert.equal(calls.length,5);
  visible=false;
  win.emit('hide');
  assert.equal(calls[4].signal.aborted,true);
  calls[4].resolve(response());
  visible=true;
  win.emit('show');
  await tick();
  await advance(2*period);
  assert.deepEqual(account.sample(),{state:'off'});
  assert.equal(timers.size,0);
  assert.equal(calls.length,5);
  lifecycle.dispose();
});
