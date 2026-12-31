'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {accountRemainder,limitingPeriod,resetCountdown,demoTools,liveSample,localQuotaGap,
  quotaAlerts,quotaMessage,currentNotices}=require('../renderer/model.mjs');

const now=1800000000000;
test('倒计时使用重置时刻，最后一小时每秒变化，过期后不显示零或负数',()=>{
  const delta=ms=>resetCountdown(now+ms,now);
  for (const [ms,expected] of [
    [1,'1秒'],[61000,'1分1秒'],[60000,'1分0秒'],[3599000,'59分59秒'],
    [3600000,'1时'],[3660000,'1时1分'],[86340000,'23时59分'],
    [6*86400000+3620000,'6天1时1分'],[604800000,'7天'],[100*86400000,'100天']
  ]) assert.equal(delta(ms),expected+'后重置');
  for (const at of [undefined,null,NaN,Infinity,now-10,now]) assert.equal(resetCountdown(at,now),null);
  const at=now+60000;
  assert.equal(resetCountdown(at,now+44000),'16秒后重置');
  assert.equal(resetCountdown(at,at+1),null);
});

test('刘海百分比与倒计时指向同一个周期，余量相同取先重置者，失效后切换',()=>{
  const primary={usedPercent:18,resetsAt:now+12000};
  const secondary={usedPercent:97,resetsAt:now+48000};
  const tool={quota:{primary,secondary}};
  assert.equal(limitingPeriod(tool,now),secondary);
  assert.equal(accountRemainder(tool,now).left,3);
  primary.usedPercent=97;
  assert.equal(limitingPeriod(tool,now),primary);
  primary.usedPercent=100;
  assert.equal(limitingPeriod(tool,now),primary);
  assert.equal(limitingPeriod(tool,primary.resetsAt),secondary);
  assert.equal(limitingPeriod(tool,secondary.resetsAt),null);
  assert.equal(limitingPeriod({},now),null);
  assert.equal(limitingPeriod({quota:{secondary}},now),secondary);
});

test('同长度周期先后重置，保留的低额度不重报，位置交换、耗尽与新一轮仍可识别',()=>{
  const notify=quotaAlerts();
  const primary={windowMinutes:300,resetsAt:now+10000,usedPercent:5};
  const secondary={windowMinutes:300,resetsAt:now+100000,usedPercent:98};
  const tools=[{id:'codex',name:'Codex',quota:{primary,secondary}}];
  const original=notify(tools,now);
  assert.deepEqual(original.map(x=>x.left),[2]);
  const after=now+10000;
  delete tools[0].quota.primary;
  assert.deepEqual(notify(tools,after),[]);
  tools[0].quota={primary:secondary};
  assert.deepEqual(notify(tools,after),[]);
  assert.deepEqual(currentNotices(original,tools,after,{}),original);
  secondary.usedPercent=100;
  assert.deepEqual(notify(tools,after).map(x=>x.level),['empty']);
  assert.deepEqual(currentNotices(original,tools,after,{}),[]);
  secondary.resetsAt+=100000;
  assert.equal(notify(tools,now+100000).length,1);
});

test('相同长度且同时重置的两项分别提醒，不合并身份',()=>{
  const notify=quotaAlerts();
  const primary={windowMinutes:300,resetsAt:now+10000,usedPercent:92};
  const secondary={...primary,usedPercent:98};
  const tools=[{id:'codex',name:'Codex',quota:{primary,secondary}}];
  const events=notify(tools,now);
  assert.deepEqual(events.map(x=>x.cycle),['primary','secondary']);
  assert.deepEqual(notify(tools,now+1),[]);
  assert.deepEqual(currentNotices(events,tools,now+1,{}).map(x=>x.left),[2,8]);
  primary.usedPercent=100;
  assert.deepEqual(notify(tools,now+2).map(x=>x.cycle),['primary']);
  assert.deepEqual(currentNotices(events,tools,now+10000,{}),[]);
});

test('同长同刻双周期暂缺一项又恢复时不重报，保留项升级只提醒一次',()=>{
  const notify=quotaAlerts(),prefs={codex:'both'};
  const primary={windowMinutes:300,resetsAt:now+10000,usedPercent:86};
  const secondary={...primary,usedPercent:92};
  const tools=[{id:'codex',name:'Codex',quota:{primary,secondary}}];
  const events=notify(tools,now,prefs);
  assert.deepEqual(events.map(x=>x.cycle),['primary','secondary']);
  tools[0].quota={secondary};
  assert.deepEqual(notify(tools,now+1,prefs),[]);
  assert.deepEqual(currentNotices(events,tools,now+1,prefs),[events[1]]);
  tools[0].quota={primary,secondary};
  assert.deepEqual(notify(tools,now+2,prefs),[]);
  tools[0].quota={secondary};
  secondary.usedPercent=96;
  const severe=notify(tools,now+3,prefs);
  assert.deepEqual(severe.map(x=>[x.cycle,x.band]),[['secondary',5]]);
  tools[0].quota={primary,secondary};
  assert.deepEqual(notify(tools,now+4,prefs),[]);
  assert.deepEqual(currentNotices([...events,...severe],tools,now+4,prefs),[severe[0],events[0]]);
  secondary.usedPercent=100;
  assert.deepEqual(notify(tools,now+5,prefs).map(x=>[x.cycle,x.band]),[['secondary',0]]);
  assert.deepEqual(currentNotices(severe,tools,now+5,prefs),[]);
  assert.deepEqual(notify(tools,now+6,prefs),[]);
});

test('单周期变为同长同刻双周期，仅新增位置提醒，排队消息不套用另一个周期',()=>{
  const notify=quotaAlerts();
  const secondary={windowMinutes:300,resetsAt:now+10000,usedPercent:87};
  const primary={...secondary,usedPercent:97};
  const tools=[{id:'codex',name:'Codex',quota:{secondary}}];
  const original=notify(tools,now);
  tools[0].quota={primary,secondary};
  const added=notify(tools,now+1);
  assert.deepEqual(added.map(x=>x.cycle),['primary']);
  assert.deepEqual(currentNotices([...original,...added],tools,now+1,{}).map(x=>x.left),[3,13]);
  tools[0].quota={primary:{...primary,windowMinutes:10080}};
  assert.deepEqual(currentNotices(added,tools,now+2,{}),[]);
  assert.deepEqual(notify(tools,now+2).map(x=>x.cycle),[10080]);
  tools[0].quota={primary,secondary};
  assert.deepEqual(notify(tools,now+3),[]);
  for (const row of [primary,secondary]) row.resetsAt+=10000;
  assert.deepEqual(notify(tools,now+10000).map(x=>x.cycle),['primary','secondary']);
});

test('额度状态区分周期重置、上下文、任务状态与过期，过重置点不冒充上下文',()=>{
  function sample(codex,at=now,kind='feed') {
    return liveSample({data:{codex},
      sources:{codex:{state:'ready',kind,updatedAt:now,expiresAt:now+15000}},
      feeds:{codex:{enabled:true,state:'ready',expiresAt:now+15000}}},at);
  }
  const data={primary:{used_percent:97,resets_at:now+1000},secondary:{used_percent:33,resets_at:now+2000}};
  assert.equal(localQuotaGap(sample(data)),null);
  assert.equal(localQuotaGap(sample(data,now+1000)),null);
  for (const input of [data,{...data,context:0}]) {
    const reset=sample(input,now+2000);
    assert.equal(reset.feedStates.codex,'reset');
    assert.deepEqual(localQuotaGap(reset),{state:'reset',text:'周期已重置 · 等待新上报'});
    assert.equal(localQuotaGap(sample(input,now+2000,'single')).text,'周期已重置 · 等待新快照');
    assert.equal(localQuotaGap(sample(input,now+15000)),null);
  }
  assert.deepEqual(localQuotaGap(sample({context:0})),{state:'context',text:'仅收到上下文 · 查看来源'});
  assert.deepEqual(localQuotaGap(sample({taskState:2},now,'single')),{state:'task',text:'仅收到任务状态 · 查看来源'});
  assert.equal(localQuotaGap(sample({context:12,taskState:3},now,'single')).text,'上下文和任务状态 · 查看来源');
});

test('所有演示仅生成 Codex 卡片，旧来源和已排队的旧提醒不会出现在界面',()=>{
  for (const stage of [0,1,2,3]) assert.deepEqual(demoTools(stage,now).map(t=>t.id),['codex']);
  const unknown={...demoTools(2,now)[0],id:'other',name:'other'};
  const current=liveSample({data:{other:unknown},sources:{other:{state:'ready'}},feeds:{other:{enabled:true}}},now);
  assert.deepEqual(current.sources,{});
  assert.deepEqual(current.feedStates,{codex:'off'});
  assert.equal(current.tools.length,1);
  assert.equal(current.tools[0].quota,null);
  assert.deepEqual(quotaAlerts()([unknown],now),[]);
  assert.equal(quotaMessage([{id:'other',provider:'other',left:0}]),'');
});

test('采样过期或关闭 Codex 时同时撤下旧倒计时和上下文数值',()=>{
  const source={state:'ready',updatedAt:now,expiresAt:now+1000};
  const data={codex:{context:23,primary:{used_percent:13,resets_at:now+30000}}};
  const sample={data,sources:{codex:source}};
  const current=liveSample(sample,now);
  assert.equal(current.tools[0].context,23);
  assert.equal(limitingPeriod(current.tools[0],now).resetsAt,now+30000);
  const expired=liveSample(sample,now+1000);
  assert.equal(limitingPeriod(expired.tools[0],now+1000),null);
  assert.equal(expired.tools[0].context,null);
  assert.deepEqual(liveSample({...sample,display:{codex:false}},now).tools,[]);
});
