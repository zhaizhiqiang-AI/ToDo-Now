'use strict';
// 仅由独立检查装配。全局回调无参数，只处理这个组合；结束、超时或失焦即释放。
// 用户仅负责一次全局组合。后续 Esc 只投递至本测试窗口，不向系统注入。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {setTimeout:sleep}=require('node:timers/promises');
const path=require('node:path');
const combo='CommandOrControl+Alt+Shift+V';

function onePress(registry,{available,confirmed,ready,deadline,now=()=>performance.now(),after,log=()=>{},halt=()=>{}}) {
  let attempted=false,held=false,done=false;
  function owns(key) { assert.equal(key,combo);return registry.isRegistered(combo); }
  function release() {
    done=true;
    if (held) {
      registry.unregister(combo);
      assert.equal(owns(combo),false);
      held=false;
      log('released');
    }
  }
  return {
    release,
    isRegistered:owns,
    register(key,fn) {
      assert.equal(key,combo);
      if (attempted || done || !confirmed() || !available() || !(now()<deadline()) || owns(key)) return false;
      attempted=true;
      try {
        held=registry.register(key,()=>{
          if (!held || done) return;
          log('callback');
          const rejected=!ready()?'early':!available()?'focus-lost':!(now()<deadline())?'late':null;
          try { release(); }
          catch { log('release-failed');return halt(); }
          if (rejected) { log(rejected);return halt(); }
          fn();
          after();
        })===true;
      } catch {
        held=owns(combo);
        release();
        return false;
      }
      return held;
    },
    unregister(key) { assert.equal(key,combo);release(); }
  };
}

module.exports=async({app,win,fixture,profile,faults,focusIsland,revealTool})=>{
  const mode=process.env.TODO_NOW_DELIVERY;
  const real=mode==='physical';
  const wc=win.webContents;
  assert.ok((real || mode==='rehearse') && !app.isPackaged && !win.isVisible() && !win.isFocused());
  assert.ok(process.argv.includes('--adapters-check') && process.cwd()===process.env.HOME);
  assert.equal(app.getPath('userData'),profile);
  assert.equal(app.getPath('sessionData'),profile);
  assert.equal(wc.session.getStoragePath(),null);
  assert.equal(path.dirname(process.cwd()),path.resolve(__dirname,'../..'));
  const run=js=>wc.executeJavaScript(js,true);
  let peer,ended,focused=false,ready=false,active=true,accepted=false,esc=false;
  let confirmed=false,deadline=0;
  const log=label=>fs.writeSync(1,'step '+label+'\n');
  const electron=require('electron');
  const power=electron.powerMonitor;
  const hooks=['lock-screen','suspend','shutdown','user-did-resign-active'];
  const registry=real ? electron.globalShortcut : {...fixture.adapters.shortcuts};
  const guard=onePress(registry,{
    available:()=>active && focused && !win.isFocused() && !app.isActive(),
    deadline:()=>deadline,confirmed:()=>confirmed,ready:()=>ready,log,
    halt(){ active=false; },
    after(){ accepted=true; }
  });
  function stop() { active=false;guard.release(); }
  async function wait(fn,ms=3500) {
    const end=performance.now()+ms;
    while(active && performance.now()<end) {
      if (await fn()) return;
      await sleep(35);
    }
    log(active?'timeout':'interrupted');
    throw Error('试按中断、冲突或超时');
  }
  try {
    for(const event of hooks) power.once(event,stop);
    app.once('before-quit',stop);
    Object.assign(fixture.adapters.shortcuts,guard);
    win.setFocusable(true);
    win.setIgnoreMouseEvents(true);
    wc.on('before-input-event',(event,input)=>{
      if (!esc || input.key!=='Escape') event.preventDefault();
    });
    revealTool('clip');
    wc.send('todo-now:hover',true);
    await wait(()=>run('document.querySelector("#island").classList.contains("is-open")'));
    await run('document.querySelector("#shortcut-toggle").click()');
    await sleep(400);
    const pt=await run(`(()=>{
      const button=document.querySelector('[data-combo="option"]'),box=button.getBoundingClientRect();
      const x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
      return button.contains(document.elementFromPoint(x,y))?{x,y}:null;
    })()`);
    assert.ok(pt);
    peer=spawn(path.join(__dirname,'shortcut-peer'),['--focus-only'],{
      env:{HOME:process.env.HOME,TMPDIR:process.env.TMPDIR},stdio:['pipe','pipe','ignore']});
    ended=new Promise(resolve=>{
      peer.once('error',()=>{stop();resolve(false);});
      peer.once('close',(code,signal)=>{stop();resolve(code===0&&!signal);});
    });
    peer.stdin.on('error',stop);
    createInterface({input:peer.stdout}).on('line',event=>{
      if (event==='confirmed' && focused) confirmed=true;
      if (event==='ready' && confirmed) ready=true;
      if (event==='focused') focused=true;
      if (event==='blurred') { focused=false;if (!accepted) stop(); }
    });
    await wait(()=>focused && !app.isActive());
    log('focus');
    peer.stdin.write(real?'S':'D');
    await wait(()=>confirmed,35000);
    log('confirmed');
    deadline=performance.now()+35000;
    for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({...pt,type,button:'left',clickCount:1});
    log('register');
    await wait(()=>run('document.querySelector("#shortcut-result").textContent.includes("已注册")'));
    assert.ok(guard.isRegistered(combo));
    await run('document.querySelector("#fold").click()');
    const folded=()=>run('document.querySelector("#island").dataset.mode==="live"');
    await wait(folded);
    peer.stdin.write(real?'T':'R');
    await wait(()=>ready);
    deadline=performance.now()+30000;
    assert.ok(active && (accepted || guard.isRegistered(combo)));
    log('armed');
    if (!real) fixture.bindings.get(combo)();
    await wait(()=>accepted,30000);
    assert.equal(guard.isRegistered(combo),false);
    // 先等正式服务给出收到按键的回执，再为隔离测试窗口补上正式模式的聚焦动作。
    // 若页面未接收事件，不因系统回调而强行聚焦或报告送达。
    await wait(()=>run(`document.querySelector('#shortcut-result').textContent.includes('已收到按键') &&
      !document.querySelector('#clip').hidden`));
    assert.ok(active && focused && !app.isActive());
    log('delivered');
    focusIsland();
    win.setIgnoreMouseEvents(true);
    await wait(()=>!focused && win.isFocused() && wc.isFocused());
    log('focused');
    await wait(()=>run(`document.querySelector('#shortcut-result').textContent.includes('已收到按键') &&
      document.hasFocus() && !document.querySelector('#clip').hidden && document.activeElement.id==='entry'`));
    log('search');
    await sleep(420);
    esc=true;
    for (const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Escape'});
    await wait(folded);
    esc=false;
    await wait(()=>focused && !win.isFocused());
    log('return');
    assert.equal(fixture.launches.length+fixture.copies.length+fixture.board.reads+fixture.board.checks+
      fixture.transport.calls.length+fixture.bindings.size+faults.length,0);
  } finally {
    stop();
    for (const event of hooks) power.removeListener(event,stop);
    if (peer) { peer.stdin.end();assert.ok(await ended); }
  }
  console.log('PASS '+mode);
};
module.exports.onePress=onePress;
