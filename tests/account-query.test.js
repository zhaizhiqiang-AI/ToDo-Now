'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createAccountQuery,query,validKey}=require('../main/account-query');
const {bindInputLifecycle}=require('../main/clipboard-capture');
const {balanceAt,balanceAlerts}=require('../renderer/model.mjs');
const key='synthetic-secret';
const sample=quota=>JSON.stringify({success:true,data:{quota,username:'exclude-me',token:'exclude-me'}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// 请求替身只接受本测试内存中的事件，没有网络回退。
function harness() {
  const calls=[],changes=[],timers=new Map();
  let time=1800000000000,serial=0;
  function request(url,options,receive) {
    const req=new EventEmitter();
    req.end=()=>calls.push({url,options,req,respond(body=sample(1),{code=200,headers={},complete=true}={}){
      const res=Object.assign(new EventEmitter(),{
        complete,statusCode:code,headers:{'content-type':'application/json; charset=utf-8',...headers},
        destroy(){this.destroyed=true;}
      });
      receive(res);
      for (const chunk of (Array.isArray(body)?body:[body])) res.emit('data',Buffer.from(chunk));
      res.emit('end');
      return res;
    }});
    req.destroy=()=>{req.destroyed=true;};
    return req;
  }
  const account=createAccountQuery({request,changed:()=>changes.push(account.sample()),now:()=>time,
    later(fn,ms){timers.set(++serial,{at:time+ms,fn});return serial;},clear:id=>timers.delete(id)});
  async function advance(ms) {
    const end=time+ms;
    while (timers.size) {
      const [id,{at,fn}]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if (at>end) break;
      time=at;
      timers.delete(id);
      fn();
      await tick();
    }
    time=end;
  }
  return {calls,account,request,timers,changes,advance,now:()=>time};
}

test('显式确认才查固定官方 HTTPS 接口，单次采样只返回余额和时间，定时器到期撤下',async()=>{
  const {account,calls,changes,now,advance,timers}=harness();
  assert.deepEqual(account.sample(),{state:'off'});
  for(const bad of [undefined,null,23,'','Bearer abc','x\r\nX-Injected: 1','值','x'.repeat(513),'bad\n']) {
    assert.equal(validKey(bad),false);
    assert.equal(account.start(bad,false),false);
  }
  assert.equal(account.start(key,'false'),false);
  assert.equal(calls.length,0);
  assert.equal(account.start(key,false),true);
  assert.equal(account.start(key,true),false);
  assert.equal(account.sample().state,'pending');
  assert.equal(calls.length,1);
  const [c]=calls;
  assert.equal(c.url,'https://aihubmix.com/api/user/self');
  assert.deepEqual(c.options,{method:'GET',agent:false,rejectUnauthorized:true,
    headers:{Authorization:key,'Content-Type':'application/json',Accept:'application/json',
      'Cache-Control':'no-store','Accept-Encoding':'identity'}});
  const body=sample(0);
  c.respond([body.slice(0,10),body.slice(10)]);
  await tick();
  const value=account.sample();
  assert.deepEqual(value,{online:true,state:'ready',updatedAt:now(),checkedAt:now(),expiresAt:now()+900000,quota:0});
  assert.deepEqual(balanceAlerts()(value,now(),'both'),[{id:'aihubmix',band:0}]);
  assert.doesNotMatch(JSON.stringify(changes),/secret|exclude-me|username|token/);
  assert.equal(balanceAt(value,now()+900000).online,true);
  await advance(900000);
  assert.deepEqual(account.sample(),{online:true,state:'expired'});
  assert.equal(calls.length,1);
  assert.equal(timers.size,0);
});

test('拒绝跳转、鉴权或限流失败、非 JSON、错误单位、超长、截断和伪造成功，不返回服务异常正文',async()=>{
  for(const [error,options,body] of [
    ['redirect',{code:307,headers:{location:'https://ignored.invalid'}}],
    ['auth',{code:401}],['auth',{code:403}],['rate',{code:429}],['http',{code:503}],
    ['format',{headers:{'content-type':'text/html'}}],['format',{headers:{'content-length':'65537'}}],
    ['format',{},[' '.repeat(65536),sample(1)]],['format',{},Buffer.from([0xff])],
    ['network',{complete:false}],['rejected',{},'{"success":false,"message":"secret"}'],
    ['format',{},'{"success":true,"data":{"remain_quota":0}}'],['format',{},'{"data":{"quota":0}}'],
    ...[null,'100',-1,0.5,2**53].map(n=>['format',{},sample(n)])
  ]) {
    const {calls,account,timers,advance}=harness();
    account.start(key,true);
    calls[0].respond(body,options);
    await tick();
    assert.equal(account.sample().error,error);
    assert.equal(account.sample().quota,undefined);
    assert.equal(timers.size,0);
    await advance(3600000);
    assert.equal(calls.length,1);
  }
  assert.deepEqual(await query(()=>{throw Error(key);},key,new AbortController().signal),{error:'network'});
});

test('定时模式单路执行，最多十二次，一小时后结束，重复点击不叠加',async()=>{
  const {calls,account,now,timers,advance}=harness();
  account.start(key,true);
  for(let n=0;n<12;n++) {
    assert.equal(calls.length,n+1);
    assert.equal(account.start(key,false),false);
    calls[n].respond(sample(500000+n));
    await tick();
    assert.equal(account.sample().quota,500000+n);
    assert.equal(account.sample().next,n===11?undefined:now()+300000);
    await advance(299999);
    assert.equal(calls.length,n+1);
    await advance(1);
  }
  assert.equal(calls.length,12);
  assert.equal(timers.size,0);
  assert.deepEqual(account.sample(),{online:true,state:'expired'});
});

test('续查超时取消请求，旧余额失效，忽略迟到数据和传输异常中的密钥',async()=>{
  const {calls,account,timers,advance,changes}=harness();
  account.start(key,true);
  calls[0].respond();
  await tick();
  await advance(300000);
  assert.equal(calls.length,2);
  await advance(10000);
  assert.equal(calls[1].req.destroyed,true);
  calls[1].respond(sample(0));
  await tick();
  assert.equal(account.sample().error,'timeout');
  assert.equal(account.sample().quota,undefined);
  account.stop();
  account.start(key,true);
  calls[2].req.emit('error',Error(key));
  await tick();
  assert.equal(account.sample().error,'network');
  assert.doesNotMatch(JSON.stringify(changes),/secret/);
  assert.equal(timers.size,0);
});

test('停用、锁屏、休眠、隐藏与销毁中断查询，旧请求不能覆盖新会话',async()=>{
  const {calls,account,timers,advance}=harness();
  const win=new EventEmitter(),app=new EventEmitter(),wc=new EventEmitter(),power=new EventEmitter();
  bindInputLifecycle([account],{win,app,wc,power});
  account.start(key,true);
  account.stop();
  account.start(key,false);
  calls[0].respond(sample(200));
  calls[1].respond(sample(12));
  await tick();
  assert.equal(account.sample().quota,12);
  account.stop();
  for(const [source,event,wake] of [[power,'lock-screen','unlock-screen'],[power,'suspend','resume'],
    [win,'hide'],[wc,'did-start-loading'],[app,'before-quit']]) {
    assert.equal(account.start(key,true),true);
    const call=calls.at(-1);
    source.emit(event);
    if(wake) source.emit(wake);
    assert.equal(call.req.destroyed,true);
    call.respond();
    await tick();
    assert.deepEqual(account.sample(),{state:'off'});
    assert.equal(timers.size,0);
    const count=calls.length;
    await advance(3600000);
    assert.equal(calls.length,count);
  }
  assert.equal(account.start(key,false),false);
});
