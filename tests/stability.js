'use strict';

// 一次启动、同一个隐藏窗口和渲染进程。用真实经过时间，不快进计时器。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {minutes,restMinutes} = require('../package.json');
const {pngFixture} = require('./clipboard-fixtures');

module.exports = async ({app,win,profile,faults,fixture,revealTool,feeds,wc,run,read,click,
  until,send,activate,toggle}) => {
  const stage = path.dirname(process.env.HOME);
  const {board,power,transport,adapters:{ClipboardItem}} = fixture;
  const renderer = wc.getOSProcessId();
  const state = {minutes,events:0,cycles:0,folds:0,maxPreviewMs:0,interruptions:0,samples:[]};
  const data = path.join(stage,'heartbeat.jsonl');
  const pipes = () => fs.readdirSync(profile).filter(f=>f.endsWith('.fifo'));
  const text = value => { board.items=[new ClipboardItem({'text/plain':value})]; };
  const image = () => { board.items=[new ClipboardItem({'image/png':new Blob([pngFixture()],{type:'image/png'})})]; };
  const show = async page => {
    revealTool(page);
    await until(`!document.querySelector('#${page}').hidden && document.querySelector('#island').classList.contains('is-open')`,'展开失败 '+page);
    await sleep(350);
  };
  async function startInputs() {
    await show('quota');
    await click('#source-state');
    await click('#feed-config');
    await toggle('codex',true);
    assert.equal(pipes().length,1);
    await show('clip');
    text('合成基线');
    await click('#capture-toggle');
    await activate('#capture-confirm');
    await until('document.querySelector("#buffer").textContent.includes("仅记录新内容")','采集未启动');
  }
  async function event() {
    const used = 25 + state.events%30;
    const id='codex';
    const at = Date.now();
    const rate = {used_percent:used,resets_at:at+600000};
    send('hook',id,{type:'event_msg',timestamp:at,payload:{type:'token_count',
      rate_limits:{primary:rate,secondary:rate}}});
    await until(`document.querySelector('#ear-${id} .ear-value').textContent==='${100-used}%'`,'用量未更新');
    assert.equal(feeds.samples()[id].data.updatedAt,at);
    state.events++;
  }
  async function heartbeat() {
    assert.deepEqual(faults,[]);
    assert.equal(wc.getOSProcessId(),renderer);
    assert.ok(!win.isVisible() && !win.isFocused());
    assert.equal(pipes().length,1);
    assert.equal(await read('#island','dataset.capturing'),'true');
    const start = performance.now();
    const rows = await run('document.querySelectorAll(".clip-item").length');
    const latencyMs = Math.ceil(performance.now()-start);
    assert.ok(rows<=101);
    const sample = {elapsedMs:elapsed(),cycles:state.cycles,events:state.events,rows,reads:board.reads,
      latencyMs,mainRss:process.memoryUsage.rss(),rendererKiB:app.getAppMetrics().find(x=>x.pid===renderer)?.memory.workingSetSize};
    state.samples.push(sample);
    fs.appendFileSync(data,JSON.stringify(sample)+'\n',{mode:0o600});
  }

  await startInputs();
  await show('focus');
  if(restMinutes) {
    assert.equal(await read('#digits'),'25:00');
    assert.equal(await read('#auto-rest','ariaPressed'),'false');
    await click('#auto-rest');
    assert.equal(await read('#auto-rest','ariaPressed'),'true');
  } else {
    await run('document.querySelector("#minutes").value="'+minutes+'"');
    await click('#apply-time');
  }
  const started=performance.now(), elapsed=()=>Math.round(performance.now()-started);
  await click('#toggle');
  assert.equal(await read('#island','dataset.timing'),'running');
  await show('music');
  await click('#remote-open');
  await activate('[data-remote="apple"]');
  await until('document.querySelector("#remote-result").textContent.includes("已启用")','播放替身未准备好');
  const idleStart = performance.now();
  await activate('[data-command="toggle"]');
  await until('document.querySelector("#remote-result").textContent.includes("已应答")','播放替身未应答');
  let tick=0;
  while(performance.now()-idleStart<119400) {
    text('合成输入 '+tick++);
    if(tick%4===1) { await event(); await heartbeat(); }
    assert.equal(await read('#remote-actions','hidden'),false);
    await sleep(2000);
  }
  await until('document.querySelector("#remote-result").textContent.includes("闲置")','两分钟未停用控制');
  state.idleMs=Math.round(performance.now()-idleStart);
  assert.equal(await read('#remote-actions','hidden'),true);
  assert.equal(transport.calls.length,1);
  console.log('PASS 播放替身闲置停用',state.idleMs,'ms');

  await show('clip');
  assert.ok(await run('document.querySelectorAll(".clip-item").length>10'));
  const stopAt = minutes*60000-7000;
  let nextEvent=elapsed();
  while(elapsed()<stopAt) {
    const i=state.cycles;
    if(elapsed()>=nextEvent) {
      await event();
      await heartbeat();
      nextEvent=elapsed()+8000;
    }
    text('稳定性样本 '+i);
    await until(`document.querySelector('.take span')?.textContent==='稳定性样本 ${i}'`,'新文字未入库');
    image();
    await until(`document.querySelector('.clip-item')?.dataset.kind==='image' &&
      document.querySelector('.thumbnail')?.naturalWidth===32`,'PNG 未入库');
    if(!i) await click('.clip-item [aria-label="收藏"]');
    assert.equal(await read('.clip-item [aria-pressed]','ariaPressed'),'true');
    assert.equal(await run('document.querySelectorAll(".clip-item[data-kind=image]").length'),1);
    if(i%4===0) for(let n=0;n<3;n++) await click('#clip-filter');
    await run(`document.querySelector('#entry').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`);
    assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
    const start=performance.now();
    await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}))`);
    await until(`document.querySelector('#clip-content canvas')?.height===24`,'PNG 未显示 '+i);
    assert.equal(await read('#clip-content canvas','width'),32);
    state.maxPreviewMs=Math.max(state.maxPreviewMs,Math.ceil(performance.now()-start));
    await run(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
    assert.equal(await read('#clip-content','childElementCount'),0);
    if(i%4===0) await click('#clip-filter');
    state.cycles++;
    if(i%20===9 && elapsed()+4000<stopAt) {
      wc.send('todo-now:hover',false);
      await until('document.querySelector("#island").dataset.mode==="live"','移出未收起');
      wc.send('todo-now:hover',true);
      await until('document.querySelector("#island").classList.contains("is-open")','悬停未展开');
      assert.equal(await read('#clip','hidden'),true);
      await show('clip');
      state.folds++;
    }
    if(i%80===15 && elapsed()+5000<stopAt) {
      power.emit('lock-screen');
      power.emit('suspend');
      power.emit('resume');
      await until('document.querySelector("#island").dataset.mode==="live"','中断未收起');
      assert.equal(pipes().length,0);
      const reads=board.reads;
      revealTool('clip');
      await sleep(160);
      assert.equal(await read('#clip','hidden'),true);
      power.emit('unlock-screen');
      await sleep(300);
      assert.equal(board.reads,reads);
      assert.equal(pipes().length,0);
      await startInputs();
      state.interruptions++;
    }
    await sleep(100);
  }
  await heartbeat();
  await click('#fold');
  await until('document.querySelector("#island").dataset.mode==="live"','计时末段未收起');
  await until('document.querySelector("#island").dataset.mode==="alert"','到时未提醒',12000);
  state.focusMs=state.elapsedMs=elapsed();
  assert.match(await read('#island-alert span'),/专注完成/);
  assert.match(await read('#rounds'),/已完成 1 轮/);
  if(restMinutes) {
    assert.match(await read('#island-alert span'),/开始休息 5 分钟/);
    assert.equal(await read('#phase'),'休息中');
    assert.equal(await read('#island','dataset.timing'),'running');
    wc.send('todo-now:hover',false);
    await until('document.querySelector("#island").dataset.mode==="live"','专注提醒未自动收起',7000);
    // 自动休息沿用原专注截止时间。保留采样，不操作 UI，也不推进测试时钟。
    const end=(minutes+restMinutes)*60000;
    state.restSamples=0;
    while(elapsed()<end-6000) {
      assert.equal(await read('#phase'),'休息中');
      assert.equal(await read('#island','dataset.mode'),'live');
      await heartbeat();
      state.restSamples++;
      await sleep(Math.min(8000,Math.max(1,end-6000-elapsed())));
    }
    await until('document.querySelector("#island").dataset.mode==="alert"','休息结束未提醒',12000);
    state.elapsedMs=elapsed();
    assert.match(await read('#island-alert span'),/休息结束，准备下一轮/);
    assert.equal(await read('#phase'),'休息结束');
    assert.equal(await read('#island','dataset.timing'),'idle');
    assert.equal(await read('#toggle'),'开始专注');
    assert.match(await read('#rounds'),/已完成 1 轮/);
    assert.equal(await read('#digits'),'00:00');
    wc.send('todo-now:hover',true);
    await click('#island-alert');
    await until('document.querySelector("#island").dataset.mode==="peek" && !document.querySelector("#focus").hidden',
      '点按休息结束提醒未回到专注');
    await click('#toggle');
    assert.equal(await read('#phase'),'专注中');
    assert.equal(await read('#digits'),'25:00');
    await click('#reset');
    assert.equal(await read('#island','dataset.timing'),'idle');
    assert.match(await read('#rounds'),/已完成 1 轮/);
    state.nextRoundReady=true;
    console.log('PASS 专注、自动休息、两次提醒、点按返回及下一轮启动重置',state.focusMs,state.elapsedMs);
  } else {
    assert.equal(await read('#digits'),'00:00');
  }
  assert.equal(transport.calls.length,1);
  assert.equal(fixture.launches.length+fixture.copies.length+fixture.bindings.size,0);
  assert.deepEqual(faults,[]);
  assert.equal(wc.getOSProcessId(),renderer);
  state.completed=true;
  fs.writeFileSync(path.join(stage,'stability.json'),JSON.stringify(state,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('PASS 隐藏界面收尾',state.elapsedMs,'ms',state.cycles,'轮 PNG',state.events,'次用量',state.interruptions,'次模拟中断');
};
