'use strict';

// 仅能在临时 HOME 的隐藏验证副本中加载。中断由父进程在就绪断言之后触发。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {setTimeout:sleep} = require('node:timers/promises');

module.exports = async ({app,wc,fixture,profile,feeds,phase,read,click,run,until,send,toggle,activate,faults}) => {
  assert.ok(['prepare','restart'].includes(phase),'同一目录出现第二个主窗口');
  assert.ok(app.hasSingleInstanceLock());
  const pipes = () => fs.readdirSync(profile).filter(f=>f.endsWith('.fifo')).sort();
  const initial = await run('window.islandAPI.usage()');
  assert.equal(initial.sources.codex.kind,'single');
  assert.equal(initial.data.codex.context,11);
  assert.deepEqual(Object.keys(initial.sources),['codex']);
  assert.ok(Object.values(feeds.samples()).every(x=>!x.enabled));
  assert.equal(await read('#capture-toggle','ariaPressed'),'false');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'),0);
  assert.equal(await read('#island','dataset.timing'),'idle');
  assert.equal(await read('#remote-actions','hidden'),true);
  assert.equal(fixture.board.reads+fixture.copies.length+fixture.transport.calls.length+fixture.bindings.size,0);
  assert.equal(pipes().length,phase==='prepare'?0:1);
  await click('#source-state');
  await click('#feed-config');
  for(const id of ['codex']) await toggle(id,true);
  assert.deepEqual(pipes(),['todo-now-codex.fifo']);
  assert.equal((await run('window.islandAPI.usage()')).sources.codex.kind,'single');
  const value = phase==='prepare'?23:47;
  send('hook','codex',{timestamp:Date.now(),type:'event_msg',payload:{type:'token_count',
    info:{model_context_window:100,last_token_usage:{total_tokens:value}}}});
  // 此处仅投递上下文，传输层 ready 不等于页面收到周期额度。
  await until('document.querySelector("#feed-codex").dataset.state==="context"','未显示上下文');
  const now = await run('window.islandAPI.usage()');
  for(const id of ['codex']) {
    assert.equal(now.feeds[id].state,'ready');
    assert.equal(await read('#feed-'+id),'仅上下文');
    assert.equal(now.sources[id].kind,'feed');
    assert.equal(now.data[id].context,value);
  }
  if(phase==='prepare') {
    await click('[data-tab="clip"]');
    await sleep(320);
    await click('#capture-toggle');
    await activate('#capture-confirm');
    await until('document.querySelector("#buffer").textContent.includes("仅记录新内容")','采集替身未开启');
    fixture.board.items=[new fixture.adapters.ClipboardItem({'text/plain':'合成中断测试条目'})];
    await until('document.querySelectorAll(".clip-item").length===1','未加入合成条目');
    await click('[data-tab="focus"]');
    await click('#toggle');
    assert.equal(await read('#island','dataset.timing'),'running');
    await click('[data-tab="music"]');
    await sleep(320);
    await click('#remote-open');
    await activate('[data-remote="apple"]');
    await until('document.querySelector("#remote-result").textContent.includes("已启用")','播放替身未准备好');
    assert.equal(fixture.transport.calls.length,0);
    assert.deepEqual(faults,[]);
    app.once('second-instance',()=>console.log('RECOVERY_HANDOFF'));
    console.log('RECOVERY_READY');
    // 不主动退出，父进程持有唯一的 ChildProcess 句柄。应用自身还有 90 秒保护。
    await new Promise(()=>{});
  } else {
    assert.deepEqual(faults,[]);
    assert.equal(fixture.board.reads+fixture.copies.length+fixture.transport.calls.length,0);
    assert.equal(wc.session.getStoragePath(),null);
    console.log('RECOVERY_RESTARTED');
  }
};
