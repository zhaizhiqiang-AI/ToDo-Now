'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {bindInputLifecycle}=require('../main/clipboard-capture');
const {createAccountQuery}=require('../main/account-query');

const interruptions=[
  ['power','lock-screen','unlock-screen'],
  ['power','suspend','resume'],
  ['power','user-did-resign-active','user-did-become-active'],
  ['power','shutdown'],
  ['win','unresponsive','responsive'],
  ['win','hide'],
  ['wc','did-start-loading']
];
const disposals=[['app','before-quit'],['app','will-quit'],['win','closed'],
  ['wc','render-process-gone'],['wc','destroyed']];

function fixture(report,platform='darwin',extra=[]) {
  const events={app:new EventEmitter(),win:new EventEmitter(),wc:new EventEmitter(),power:new EventEmitter()};
  const trace=[];
  const services=['balance','codex'].map(id=>({
    start(){ assert.fail('不允许自动恢复'); },
    stop(reason){ trace.push([id,reason]); },
    dispose(){ trace.push([id,'disposed']); }
  }));
  const lifecycle=bindInputLifecycle([...services,...extra],{
    ...events,platform,wake:()=>trace.push(['wake']),conceal:()=>trace.push(['conceal']),
    onInterrupt(...args){ trace.push(['cause',...args]); return report?.(); }
  });
  return {events,trace,lifecycle};
}

function visibleWindow(platform,extra) {
  const context=fixture(undefined,platform,extra);
  const {app,win,wc}=context.events;
  app.isHidden=()=>false;
  win.isVisible=()=>true;
  win.isMinimized=()=>false;
  win.isDestroyed=wc.isDestroyed=()=>false;
  return context;
}

const hiddenTrace=[['cause','hide'],['balance','interrupted'],['codex','interrupted'],['conceal']];

test('仅 macOS 仍可确认可见的 hide 保持会话，立即遮蔽预览，show 不重启服务',()=>{
  const {events,trace,lifecycle}=visibleWindow();
  lifecycle.observeVisibility(true);
  events.win.emit('blur');
  events.win.emit('hide');
  assert.deepEqual(trace,[['conceal']]);
  events.win.emit('show');
  lifecycle.observeVisibility(true);
  events.win.emit('focus');
  assert.deepEqual(trace,[['conceal']]);
  assert.equal(lifecycle.available,true);
  lifecycle.dispose();
});

test('真正隐藏、窗口或页面销毁、系统隐藏、最小化、状态缺失或异常均立即停用',()=>{
  const checks=[['win','isVisible',false],['win','isMinimized',true],['app','isHidden',true],
    ['win','isDestroyed',true],['wc','isDestroyed',true]];
  for (const [id,method,unsafe] of checks) {
    for (const value of [()=>unsafe,undefined,()=>null,()=>{throw Error('test');}]) {
      const {events,trace,lifecycle}=visibleWindow();
      events[id][method]=value;
      events.win.emit('hide');
      events.win.emit('show');
      assert.deepEqual(trace,hiddenTrace,method);
      lifecycle.dispose();
    }
  }
  for (const [platform,event] of [['linux','hide'],['win32','hide'],['darwin','minimize']]) {
    const {events,trace,lifecycle}=visibleWindow(platform);
    events.win.emit(event);
    events.win.emit('restore');
    assert.deepEqual(trace,hiddenTrace,platform);
    lifecycle.dispose();
  }
});

test('遮挡后真正隐藏即使没有第二个 hide 也会停用，每次从可见变为隐藏只处理一次',()=>{
  const {events,trace,lifecycle}=visibleWindow();
  lifecycle.observeVisibility(false);
  assert.deepEqual(trace,[]);
  events.win.emit('hide');
  events.win.isVisible=()=>false;
  lifecycle.observeVisibility(false);
  lifecycle.observeVisibility(false);
  assert.deepEqual(trace,[['conceal'],...hiddenTrace]);
  events.win.emit('show');
  lifecycle.observeVisibility(false);
  assert.deepEqual(trace,[['conceal'],...hiddenTrace,...hiddenTrace]);
  lifecycle.dispose();
  lifecycle.observeVisibility(true);
  lifecycle.observeVisibility(false);
  assert.deepEqual(trace.slice(-2),[['balance','disposed'],['codex','disposed']]);
});

test('窗口仍可见时锁屏、休眠、切换用户、关机、无响应和页面重载照常停用',()=>{
  for (const [id,reason,resume] of interruptions) {
    if (reason==='hide') continue;
    const {events,trace,lifecycle}=visibleWindow();
    events.win.emit('hide');
    events[id].emit(reason);
    assert.deepEqual(trace.slice(0,4),[['conceal'],['cause',reason],['balance','interrupted'],['codex','interrupted']]);
    if (reason!=='did-start-loading') {
      assert.equal(lifecycle.available,false);
      events.win.emit('hide');
      assert.deepEqual(trace.slice(-4),hiddenTrace);
      if (resume) events[id].emit(resume);
    }
    events.win.emit('show');
    assert.equal(lifecycle.available,reason!=='shutdown');
    lifecycle.dispose();
  }
});

test('AIHubMix 合成查询在可见的 hide 后仍收到余额，真正隐藏会清空余额、取消刷新且显示后不重开',async()=>{
  const timers=new Set();
  let calls=0;
  const account=createAccountQuery({
    request(_url,_options,receive) {
      calls++;
      const req=new EventEmitter();
      req.destroy=()=>{};
      req.end=()=>queueMicrotask(()=>{
        const res=Object.assign(new EventEmitter(),{statusCode:200,complete:true,
          headers:{'content-type':'application/json'},destroy(){}});
        receive(res);
        res.emit('data',Buffer.from('{"success":true,"data":{"quota":1250000}}'));
        res.emit('end');
      });
      return req;
    },
    changed(){},now:()=>1800000000000,
    later(fn){ timers.add(fn); return fn; },clear:fn=>timers.delete(fn)
  });
  const {events,lifecycle}=visibleWindow('darwin',[account]);
  account.start('synthetic-key',true);
  events.win.emit('hide');
  assert.equal(account.sample().state,'pending');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(account.sample().quota,1250000);
  assert.equal(account.sample().next,1800000300000);
  const queued=[...timers];
  events.app.isHidden=()=>true;
  events.win.emit('hide');
  assert.deepEqual(account.sample(),{state:'off'});
  assert.equal(timers.size,0);
  events.app.isHidden=()=>false;
  events.win.emit('show');
  for (const fn of queued) fn();
  assert.equal(calls,1);
  assert.deepEqual(account.sample(),{state:'off'});
  lifecycle.dispose();
});

test('只在停用之前报告固定原因，不传事件对象、路径或其他参数，保持原有唤醒和遮蔽行为',()=>{
  for (const [id,reason,resume] of interruptions) {
    const {events,trace,lifecycle}=fixture();
    events[id].emit(reason,{name:'synthetic-payload'},'private synthetic field');
    const expected=[['cause',reason],['balance','interrupted'],['codex','interrupted']];
    if (reason!=='did-start-loading') expected.push(['conceal']);
    assert.deepEqual(trace,expected);
    assert.equal(lifecycle.available,reason==='hide' || reason==='did-start-loading');
    if (resume) {
      events[id].emit(resume);
      if (id==='power') expected.push(['wake']);
      assert.deepEqual(trace,expected);
      assert.equal(lifecycle.available,true);
    }
    lifecycle.dispose();
  }
});

test('普通失焦、获得焦点、显示、二次启动、页面加载完成均不触发中断',()=>{
  const {events,trace,lifecycle}=fixture();
  events.win.emit('blur');
  events.win.emit('focus');
  events.win.emit('show');
  events.app.emit('second-instance',{},{},null,{tool:'quota'});
  events.wc.emit('did-finish-load');
  assert.deepEqual(trace,[]);
  assert.equal(lifecycle.available,true);
  lifecycle.dispose();
});

test('诊断同步抛错或异步拒绝均不能妨碍立即停用、遮蔽或锁屏与休眠的叠加保护',async()=>{
  for (const report of [()=>{throw Error('test');},async()=>{throw Error('test');}]) {
    const {events,trace,lifecycle}=fixture(report);
    events.power.emit('lock-screen');
    events.power.emit('suspend');
    assert.deepEqual(trace,['lock-screen','suspend'].flatMap(reason=>
      [['cause',reason],['balance','interrupted'],['codex','interrupted'],['conceal']]));
    events.power.emit('resume');
    assert.equal(lifecycle.available,false);
    events.power.emit('unlock-screen');
    assert.equal(lifecycle.available,true);
    lifecycle.dispose();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(trace.length,12);
  }
});

test('每种退出事件只销毁一次，全部解绑后不再报告原因或接收唤醒事件',()=>{
  for (const [id,event] of disposals) {
    const {events,trace,lifecycle}=fixture();
    events[id].emit(event,{reason:'synthetic'});
    lifecycle.dispose();
    for (const source of Object.values(events)) assert.deepEqual(source.eventNames(),[]);
    for (const [target,reason,resume] of interruptions) {
      events[target].emit(reason);
      if (resume) events[target].emit(resume);
    }
    assert.equal(lifecycle.available,false);
    assert.deepEqual(trace,[['balance','disposed'],['codex','disposed']]);
  }
});
