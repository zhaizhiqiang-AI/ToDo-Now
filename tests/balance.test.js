'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {Readable} = require('node:stream');
const {createBalanceSource, readUsage, readFile} = require('../main/usage');
const {project,publish,ingest} = require('../main/usage-input');
const {balanceText,balanceAt,balanceAlerts,currentNotices,quotaMessage,liveSample} = require('../renderer/model.mjs');
const now = 1800000000000, name='usage-aihubmix.json';
const ok=(quota,updatedAt=now)=>({updatedAt,success:true,data:{quota}});
const ready=quota=>({state:'ready',quota,updatedAt:now,checkedAt:now,expiresAt:now+900000});
function fixture(){
  const root=path.resolve(__dirname,'../.runtime');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  assert.equal(root,fs.realpathSync(root));
  const dir=fs.mkdtempSync(path.join(root,'check-'));
  return {dir,file:path.join(dir,name)};
}

test('AIHubMix 接收原采样时间和账户额度，拒绝 Key 余额、凭据、身份、错误单位和过期快照',()=>{
  assert.deepEqual(project('aihubmix',ok(0),now),{updatedAt:now,aihubmix:{quota:0}});
  assert.deepEqual(project('aihubmix',{updatedAt:now,success:false},now),{updatedAt:now,aihubmix:{failed:true}});
  for (const item of [undefined,{},null,ok('0'),ok(-1),ok(0.5),ok(2**53),ok(NaN),ok(null),ok(1,now+1),
    ok(1,now-900000),ok(1,now/1000),{...ok(0),success:1},{...ok(1),success:false},
    {...ok(1),token:'EXCLUDED'}, {...ok(1),data:{quota:1,username:'EXCLUDED'}},
    {...ok(1),data:{remain_quota:0}},{...ok(1),balance:0},{...ok(1),data:{used_quota:4}}]) {
    assert.throws(()=>project('aihubmix',item,now));
  }
  for(const id of ['codex','provider','unknown','../aihubmix']) assert.throws(()=>project(id,ok(1),now));
});

test('显式读取才打开独立快照，停用、销毁、失效和错误不保留余额，不影响订阅',()=>{
  const {dir,file}=fixture();
  let checks=0,changes=0;
  const service=createBalanceSource(dir,()=>changes++,(...args)=>{checks++;return readFile(...args);});
  assert.equal(service.sample(now).state,'off');
  assert.equal(checks,0);
  service.start(); service.start();
  assert.equal(changes,1);
  assert.equal(service.sample(now).state,'missing');
  publish(dir,'aihubmix',ok(2500000),now);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.deepEqual(service.sample(now),ready(2500000));
  assert.equal(service.sample(now+25).updatedAt,now);
  assert.equal(service.sample(now+25).checkedAt,now+25);
  assert.equal(readUsage(dir,now).state,'missing');
  assert.equal(liveSample({...readUsage(dir,now),balance:ready(0)},now).withQuota,0);
  const hidden=liveSample({display:{codex:false},balance:service.sample(now)},now);
  assert.deepEqual(hidden.tools,[]);
  assert.equal(balanceAt(service.sample(now),now).quota,2500000);
  assert.throws(()=>publish(dir,'aihubmix',ok(1,now-1),now));
  assert.throws(()=>publish(dir,'aihubmix',ok(1,now),now));
  assert.equal(service.sample(now).quota,2500000);
  publish(dir,'aihubmix',{success:false,updatedAt:now+1},now+1);
  assert.equal(service.sample(now+1).state,'failed');
  assert.equal(service.sample(now+1).quota,undefined);
  publish(dir,'aihubmix',ok(0,now+2),now+2);
  assert.equal(service.sample(now+2).quota,0);
  assert.equal(service.sample(now+900002).state,'expired');
  assert.equal(service.sample(now+900002).quota,undefined);
  service.stop();
  const before=checks;
  assert.equal(service.sample(now).state,'off');
  assert.equal(checks,before);
  service.start(); service.dispose(); service.start();
  assert.equal(service.sample(now).state,'off');
  assert.equal(checks,before);
  assert.deepEqual(fs.readdirSync(dir),[name]);
});

test('拒绝同名链接、宽权限、超长、截断、附带额外字段及回滚的账户快照',async()=>{
  const {dir,file}=fixture();
  await assert.rejects(ingest(dir,'aihubmix',Readable.from([Buffer.alloc(4097)])));
  assert.equal(fs.existsSync(file),false);
  const service=createBalanceSource(dir,()=>{});
  service.start();
  publish(dir,'aihubmix',ok(10),now);
  assert.equal(service.sample(now).quota,10);
  for (const data of ['{','x'.repeat(4097),JSON.stringify({updatedAt:now,aihubmix:{quota:2,extra:1}}),
    JSON.stringify({updatedAt:now-1,aihubmix:{quota:0}}),JSON.stringify({updatedAt:now,aihubmix:{quota:1}})]) {
    fs.writeFileSync(file,data);
    assert.equal(service.sample(now).state,'invalid');
    assert.equal(service.sample(now).quota,undefined);
  }
  const other=path.join(dir,'synthetic');
  fs.renameSync(file,other); fs.symlinkSync(other,file);
  assert.equal(service.sample(now).state,'invalid');
  assert.throws(()=>publish(dir,'aihubmix',ok(1),now));
  const alt=fixture();
  fs.writeFileSync(alt.file,JSON.stringify({updatedAt:now,aihubmix:{quota:42}}),{mode:0o644,flag:'wx'});
  if ((fs.statSync(alt.file).mode&0o777)!==0o600) assert.equal(readFile(alt.dir,name,now).state,'invalid');
  fs.linkSync(alt.file,path.join(alt.dir,'synthetic'));
  assert.equal(readFile(alt.dir,name,now).state,'invalid');
});

test('美元显示按五十万额度换算，零、六位小数、整额及边界不因舍入混淆',()=>{
  for(const [quota,text] of [[undefined,'—'],[0,'$0.00'],[1,'$0.000002'],[499999,'$0.999998'],
    [500000,'$1.00'],[2499999,'$4.999998'],[2500000,'$5.00'],[667550000,'$1,335.10']])
    assert.equal(balanceText(quota),text);
  assert.equal(balanceAt(ready(0),now+900000).state,'expired');
  assert.equal(balanceAt(ready(0),now-1).state,'invalid');
});

test('双档严格低于才提醒，跨档去重、回升重置、失败不推断恢复，静音有效',()=>{
  const next=balanceAlerts();
  const bands=(value,pref='both')=>next(typeof value==='number'?ready(value):value,now,pref).map(x=>x.band);
  assert.deepEqual(bands(2500000),[]);
  assert.deepEqual(bands(2499999),[5]);
  assert.deepEqual(bands({state:'failed'}),[]);
  assert.deepEqual(bands(500000),[]);
  assert.deepEqual(bands(499999),[1]);
  assert.deepEqual(bands(499998),[]);
  assert.deepEqual(bands(0),[0]);
  assert.deepEqual(bands(0),[]);
  assert.deepEqual(bands(530000),[]);
  assert.deepEqual(bands(1),[1]);
  assert.deepEqual(bands(0,-1),[]);
  assert.deepEqual(bands(900000,1),[]);
  assert.deepEqual(bands(0,1),[0]);
  assert.deepEqual(bands({state:'off'}),[]);
  assert.deepEqual(bands(0),[0]);
});

test('排队中的余额提醒在失效、静音、回升、停用时撤下，和订阅提醒保持各自单位',()=>{
  const alerts=balanceAlerts()(ready(400000),now,'both');
  const pending=(balance,at=now,preference='both')=>currentNotices(alerts,[],at,{aihubmix:preference},balance);
  assert.equal(quotaMessage(pending(ready(400000))),'AIHubMix 余额低于 $1');
  for(const s of [{state:'off'},{state:'invalid'},ready(500000),ready(0)]) assert.deepEqual(pending(s),[]);
  assert.deepEqual(pending(ready(10),now,-1),[]);
  assert.deepEqual(pending(ready(10),now+900000),[]);
  assert.match(quotaMessage([...alerts,{id:'codex',provider:'Codex',left:7}]),/AIHubMix.*\$1.*Codex.*7%/);
});
