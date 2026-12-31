'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const {snapshot,createBalanceSource,readUsage,readFile,providers}=require('../main/usage');
const {project,publish,ingest}=require('../main/usage-input');
const {mapEvent,deliver}=require('../main/usage-hook');
const {createUsageFeed}=require('../main/usage-feed');
const {openReader,openWriter}=require('../main/usage-pipe');
const {quotaMessage,currentNotices,balanceAt,accountText,balanceAlerts}=require('../renderer/model.mjs');

const time=1880000000000;
const hidden='EXCLUDED';
const retired=['claude','claude-api','claude-auto'];
function isolate(){
  const root=path.resolve(__dirname,'../.runtime');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  assert.equal(fs.realpathSync(root),root);
  return fs.mkdtempSync(path.join(root,'check-'));
}

test('退役入口在读取输入之前拒绝，不创建管道、不发布快照、不返回接收状态',async()=>{
  const dir=isolate();
  let reads=0,opens=0;
  const stream={async *[Symbol.asyncIterator](){reads++;yield Buffer.from(hidden);}};
  const feed=createUsageFeed({profile:dir,changed(){},open(){opens++;throw Error('unexpected');}});
  assert.deepEqual(providers,['codex']);
  for (const id of retired) {
    feed.select(id,true);
    assert.throws(()=>openWriter(dir,id));
    assert.throws(()=>openReader(dir,id));
    assert.throws(()=>mapEvent(id,{context_window:{used_percentage:15}},time));
    assert.throws(()=>project(id,{updatedAt:time,context:5},time));
    assert.throws(()=>publish(dir,id,{updatedAt:time,context:5},time));
    assert.equal(await deliver(dir,id,stream),'inactive');
    await assert.rejects(ingest(dir,id,stream));
  }
  assert.equal(reads+opens,0);
  assert.deepEqual(Object.keys(feed.samples()),['codex']);
  assert.deepEqual(fs.readdirSync(dir),[]);
  feed.dispose();
});

test('旧版命令行参数均在 Node 入口拒绝，无回显或落盘',()=>{
  const dir=isolate();
  for(const name of ['usage-input','usage-hook']) for(const id of retired) {
    const result=spawnSync(process.execPath,[require.resolve('../main/'+name),id],{
      cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:''},input:hidden,encoding:'utf8',timeout:4000
    });
    assert.equal(result.status,2);
    assert.equal(result.stdout,'');
    assert.doesNotMatch(result.stderr,/EXCLUDED|claude/i);
  }
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('历史合并文件只投影 Codex，独立旧文件不探测，不读取旧实时对象，不扩展新快照和实时帧',t=>{
  const dir=isolate();
  const old=path.join(dir,'usage-claude.json');
  const base=path.join(dir,'usage.json');
  const data={updatedAt:time,codex:{context:17}};
  const combined={...data,claude:{ignored:hidden}};
  fs.writeFileSync(old,hidden);
  fs.writeFileSync(base,JSON.stringify(combined));
  let accesses=0;
  for(const name of ['lstatSync','openSync','readFileSync','statSync']) {
    const original=fs[name];
    t.mock.method(fs,name,(file,...args)=>{
      if(file===old) accesses++;
      return original(file,...args);
    });
  }
  const feeds={get claude(){accesses++;throw Error(hidden);}};
  assert.deepEqual(readFile(dir,'usage-claude.json',time),{state:'invalid'});
  assert.deepEqual(readFile(dir,'usage.json',time),{state:'ready',data});
  const sample=readUsage(dir,time,feeds);
  assert.deepEqual(sample.data,data);
  assert.deepEqual(Object.keys(sample.sources),['codex']);
  assert.deepEqual(sample.feeds,{});
  assert.doesNotMatch(JSON.stringify(sample),/EXCLUDED|claude/i);
  assert.deepEqual(readFile(dir,'usage.json',time+900000),{state:'expired',expired:['codex']});
  assert.equal(accesses,0);
  assert.throws(()=>snapshot(combined,time));
  assert.throws(()=>snapshot(combined,time,{live:true}));
  fs.writeFileSync(path.join(dir,'usage-codex.json'),JSON.stringify(combined));
  assert.equal(readFile(dir,'usage-codex.json',time).state,'invalid');
  fs.writeFileSync(base,JSON.stringify({updatedAt:time,claude:{context:17}}));
  assert.deepEqual(readFile(dir,'usage.json',time),{state:'missing'});
  for(const change of [{other:1},{codex:{context:-1}},{codex:{context:7,extra:hidden}}]) {
    fs.writeFileSync(base,JSON.stringify({...combined,...change}));
    assert.deepEqual(readFile(dir,'usage.json',time),{state:'invalid'});
  }
});

test('其他服务商只读独立私有快照，微美元与 AIHubMix 单位不混用，切换时不保留旧提醒和错误',()=>{
  const dir=isolate(), balance=createBalanceSource(dir,()=>{});
  const input={updatedAt:time,success:true,usdMicros:4999999};
  publish(dir,'provider',input,time);
  publish(dir,'aihubmix',{updatedAt:time,success:true,data:{quota:4999999}},time);
  assert.equal(fs.statSync(path.join(dir,'usage-provider.json')).mode&0o777,0o600);
  assert.equal(readUsage(dir,time).state,'missing');
  balance.start('other');
  assert.equal(balance.enabled,false);
  balance.start('provider');
  balance.start('aihubmix');
  const state=balance.sample(time);
  assert.equal(accountText(state),'$4.999999');
  const alert=balanceAlerts()(state,time,'both');
  assert.deepEqual(alert,[{id:'provider',band:5}]);
  assert.equal(quotaMessage(alert),'服务商 余额低于 $5');
  assert.equal(balanceAt(state,time+900000).provider,'provider');
  assert.equal(balanceAt(state,time+900000).state,'expired');
  assert.throws(()=>publish(dir,'provider',{...input,usdMicros:0},time));
  for (const extra of [{quota:3},{currency:'USD'},{url:hidden},{secret:hidden},{usdMicros:-1},{usdMicros:'12'},{usdMicros:1.1}])
    assert.throws(()=>project('provider',{...input,...extra},time));
  publish(dir,'provider',{updatedAt:time+1,success:false},time+1);
  assert.equal(balance.sample(time+1).state,'failed');
  balance.stop();balance.start();
  assert.equal(accountText(balance.sample(time+1)),'$9.999998');
  assert.deepEqual(currentNotices(alert,[],time+1,{provider:'both'},balance.sample(time+1)),[]);
  balance.stop();
  publish(dir,'provider',{...input,usdMicros:1,updatedAt:time+2},time+2);
  balance.start('provider');
  assert.equal(accountText(balance.sample(time+2)),'$0.000001');
});
