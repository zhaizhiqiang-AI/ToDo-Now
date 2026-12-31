'use strict';

// 仅供 check-codex-period.js 的临时 Electron 窗口使用。不替换时钟，不写用量文件。
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');

module.exports=async ({app,win,profile,faults,fixture,revealTool,startCodex})=>{
  const wc=win.webContents;
  assert.equal(app.isPackaged,false);
  assert.equal(app.getPath('userData'),profile);
  assert.equal(app.getPath('sessionData'),profile);
  assert.equal(wc.session.getStoragePath(),null);
  assert.equal(win.isVisible(),false);
  assert.equal(win.isFocused(),false);
  const calls=[];
  // 用本次合成快照核对与启动入口相同的状态报告器，不启用真实启动参数或传输。
  const labels=[];
  const report=require('../main/codex-account').createCodexReporter(label=>labels.push(label));
  const extended=require('../package.json').minutes===21;
  let resetAt,delivered;
  fixture.codexRequest=signal=>{
    const at=Date.now();
    calls.push({at,elapsed:performance.now()});
    if (signal.aborted || calls.length>(extended?4:2)) return {error:'blocked'};
    const row=(usedPercent,windowDurationMins,after)=>({
      usedPercent,windowDurationMins,resetsAt:Math.ceil(at/1000)+after
    });
    const response=periods=>({result:{rateLimits:{limitId:'codex',...periods}}});
    if(calls.length===1) return response({primary:row(61,300,7),secondary:row(32,10080,15)});
    if(calls.length===2) {
      const primary=row(10,300,extended?307:1800);
      resetAt=primary.resetsAt*1000;
      return response({primary});
    }
    if(calls.length===3) {
      // 第三次请求时仍有效。故意让同一周期的结果在重置半秒后才返回。
      if(at>=resetAt) return {error:'timeout'};
      return sleep(resetAt-at+500).then(()=>{
        delivered=Date.now();
        return response({primary:{usedPercent:10,windowDurationMins:300,resetsAt:resetAt/1000}});
      });
    }
    return response({primary:row(28,300,1800)});
  };
  const read=()=>wc.executeJavaScript(`(async()=>{
    const usage=await window.islandAPI.usage();
    const $=s=>document.querySelector(s);
    const reset=Number($('#ear-codex').dataset.reset||0);
    const clock=Array.from(document.querySelectorAll('#meters time[data-reset]')).find(t=>Number(t.dataset.reset)===reset);
    return {usage,account:usage.codexAccount,state:$('#codex-state').dataset.state,
      amount:$('#ear-codex .ear-value').textContent,title:$('#ear-codex').title,
      hidden:!clock,clock:clock?.textContent||'',reset,
      at:$('#codex-at').textContent,label:$('#codex-at-label').textContent,
      next:$('#codex-next').textContent,info:$('#codex-info').textContent,
      card:$('#meters').textContent,
      rows:Array.from(document.querySelectorAll('#meters .quota-row'),row=>({
        value:row.querySelector('strong').textContent,time:row.querySelector('time').textContent
      }))};
  })()`);
  async function until(label,accept,limit=3500) {
    const end=performance.now()+limit;
    do {
      const sample=await read();
      if (accept(sample)) return sample;
      await sleep(120);
    } while(performance.now()<end);
    assert.fail(label);
  }
  function ready(sample,amounts) {
    assert.equal(sample.usage.sources.codex.kind,'account');
    assert.equal(sample.account.state,'ready');
    assert.equal(sample.account.next-sample.account.updatedAt,300000);
    assert.equal(sample.amount,amounts[0]);
    assert.equal(sample.hidden,false);
    assert.match(sample.title,/后重置/);
    assert.deepEqual(sample.rows.map(row=>row.value),amounts.map(n=>'剩余 '+n));
    assert.ok(sample.rows.every(row=>row.time.endsWith('后重置')));
    assert.equal(sample.rows[0].time,sample.clock);
    assert.ok(sample.title.includes(sample.rows[0].time));
  }
  function cleared(sample) {
    assert.equal(sample.at,'—');
    assert.equal(sample.label,'最近查询');
    assert.equal(sample.usage.data,undefined);
    assert.equal(sample.amount,'—');
    assert.equal(sample.clock,'');
    assert.equal(sample.hidden,true);
    assert.equal(sample.reset,0);
    assert.equal(sample.rows.length,0);
    assert.doesNotMatch(sample.card+sample.title,/%|后重置/);
  }
  revealTool('quota');
  wc.send('todo-now:hover',true);
  await sleep(500);
  assert.equal((await read()).account.state,'off');
  assert.equal(calls.length,0);
  assert.equal(startCodex(true),true);
  const first=await until('双周期未显示',s=>s.state==='ready' && s.amount==='39%');
  ready(first,['39%','68%']);
  assert.equal(first.label,'首次查询');
  assert.equal(report(first.account),true);
  assert.deepEqual(labels,['ready-live']);
  const {primary,secondary}=first.usage.data.codex;
  assert.equal(first.reset,primary.resets_at);
  assert.match(first.title,/最低剩余 39%/);
  assert.match(first.clock,/^\d+秒后重置$/);
  assert.notEqual(first.next,'—');
  const tick=await until('首周期倒计时不变',s=>s.reset===first.reset && s.clock!==first.clock);
  assert.ok(parseInt(tick.clock,10)<parseInt(first.clock,10));
  const single=await until('首周期重置后未切换到剩余周期',s=>s.amount==='68%' && s.rows.length===1,10000);
  ready(single,['68%']);
  assert.equal(single.label,'首次查询');
  assert.match(single.title,/单周期剩余 68%/);
  assert.equal(single.usage.data.codex.primary,undefined);
  assert.equal(single.reset,secondary.resets_at);
  assert.deepEqual(single.account,first.account);
  assert.equal(report(single.account),true);
  assert.equal(single.next,first.next);
  assert.equal(calls.length,1);
  console.log('PASS 首周期倒计时递减，到期从双周期切换到单周期，未追加查询');

  function waiting(sample) {
    cleared(sample);
    assert.deepEqual(sample.account,{state:'expired',next:first.account.next});
    assert.equal(sample.state,'expired');
    assert.equal(sample.next,first.next);
    assert.match(sample.info,/等待下次自动更新/);
    assert.match(sample.card,/等待自动刷新/);
    assert.equal(report(sample.account),true);
    assert.deepEqual(labels,['ready-live']);
    assert.equal(calls.length,1);
  }
  waiting(await until('两个周期到期后未撤下旧额度',s=>s.state==='expired' && s.amount==='—',11500));
  // 直到计划刷新前一秒都检查旧值未复现。读取状态不会触发查询。
  let samples=1;
  while (first.account.next-Date.now()>1000) {
    await sleep(Math.min(15000,first.account.next-Date.now()-1000));
    if (Date.now()>=first.account.next) break;
    waiting(await read());
    samples++;
  }
  console.log('PASS 两周期重置后保留下次刷新，等待期间无旧值或提前请求',samples,'次观察');
  const fresh=await until('未收到自然刷新后的新额度',s=>s.state==='ready' && s.amount==='90%',16000);
  ready(fresh,['90%']);
  assert.equal(fresh.account.refreshed,true);
  assert.equal(fresh.label,'最近自动刷新');
  assert.notEqual(fresh.at,first.at);
  assert.notEqual(fresh.at,'—');
  console.log('PASS 详情从首次查询切换为最近自动刷新，实时时间已更新');
  assert.equal(report(fresh.account),false);
  assert.deepEqual(labels,['ready-live','refreshed']);
  console.log('PASS 报告器跨过两个重置点，首次有效刷新前未误报终止');
  assert.equal(calls.length,2);
  assert.ok(calls[1].at>=first.account.next && calls[1].at<=first.account.next+15000);
  const elapsed=Math.round(calls[1].elapsed-calls[0].elapsed);
  assert.ok(elapsed>=299500 && elapsed<=315000,'刷新未经过真实五分钟');
  assert.ok(fresh.account.updatedAt>=first.account.next);
  assert.equal(fresh.reset,fresh.usage.data.codex.primary.resets_at);
  assert.equal(fresh.usage.data.codex.secondary,undefined);
  assert.notEqual(fresh.next,first.next);
  console.log('PASS 生产时钟自然刷新一次，合成请求间隔',elapsed,'毫秒');

  let final=fresh;
  if(extended) {
    wc.send('todo-now:hover',false);
    await wc.executeJavaScript('document.querySelector("#fold").click()');
    const folded=()=>wc.executeJavaScript('document.querySelector("#island").dataset.mode==="live"');
    await sleep(1000);
    assert.ok(await folded());
    const pauseUntil=async at=>{ while(Date.now()<at) await sleep(at-Date.now()); };
    await pauseUntil(fresh.account.next-2000);
    assert.equal(calls.length,2);
    const before=await read();
    assert.equal(before.amount,'90%');
    assert.ok(before.clock && before.clock!==fresh.clock);
    assert.equal(before.reset,resetAt);
    const expired=await until('跨过重置点后刷新计划丢失',
      s=>delivered && s.state==='expired' && s.account.next && s.amount==='—',23000);
    cleared(expired);
    assert.equal(calls.length,3);
    assert.ok(calls[2].at>=fresh.account.next && calls[2].at<resetAt);
    assert.ok(delivered>resetAt && delivered-calls[2].at<15000);
    assert.ok(expired.account.next>=delivered+300000 && expired.account.next<delivered+301000);
    assert.ok(await folded());
    console.log('PASS 收起后重置前发出刷新，旧回包晚于重置',delivered-resetAt,'毫秒，旧值撤下');
    await pauseUntil(expired.account.next-2000);
    const still=await read();
    cleared(still);
    assert.deepEqual(still.account,expired.account);
    assert.equal(calls.length,3);
    final=await until('迟到回包后的下轮没有恢复',s=>s.state==='ready' && s.amount==='72%',18000);
    ready(final,['72%']);
    assert.equal(calls.length,4);
    assert.ok(calls[3].at>=expired.account.next && calls[3].at<=expired.account.next+15000);
    assert.ok(await folded());
    console.log('PASS 按计划恢复，距离迟到回包',calls[3].at-delivered,'毫秒');
  }
  fixture.power.emit('lock-screen');
  const stopped=await until('模拟锁屏未停止查询',s=>s.state==='off' && s.account.state==='off');
  cleared(stopped);
  assert.equal(stopped.usage.interruptions.codex,'lock-screen');
  fixture.power.emit('unlock-screen');
  await sleep(extended ? final.account.next-Date.now()+3500 : 3500);
  const restored=await read();
  cleared(restored);
  assert.deepEqual(restored.account,{state:'off'});
  assert.equal(restored.state,'off');
  assert.equal(restored.next,'—');
  assert.equal(calls.length,extended?4:2);
  assert.deepEqual(faults,[]);
  assert.equal(win.isVisible(),false);
  if(extended) {
    assert.ok(Date.now()>final.account.next);
    console.log('PASS 收起状态跨重置恢复，锁屏后跨过下一次刷新未发出请求');
  }
  console.log('PASS Codex 双周期到期、自然刷新与锁屏停用');
};
