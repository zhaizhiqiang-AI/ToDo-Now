'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const { compileFunction } = require('node:vm');

// 把生产代码装入只有进程、文件元数据和时钟替身的测试环境。永不调用系统验签或 Codex。
const load = compileFunction(fs.readFileSync(require.resolve('../main/codex-transport'),'utf8'),
  ['require','module','process','setTimeout','clearTimeout','performance']);
const home = '/synthetic/home';
const profile = home + '/profile';
const primary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const alternate = '/Applications/Codex.app/Contents/Resources/codex';
const init = {id:1,result:{userAgent:'synthetic'}};
const result = {rateLimits:{limitId:'codex',primary:{usedPercent:41}},rateLimitsByLimitId:null};
const line = obj => Buffer.from(JSON.stringify(obj)+'\n');

function rig(flags={}) {
  const calls=[], writes=[], kills=[], work=[], removed=[], timers=new Set();
  let time=0;
  const jump=ms=>{ time+=ms; };
  const proc = Object.assign(new EventEmitter(),{
    arch:'arm64',platform:'darwin',getuid:()=>123,
    env:{OPENAI_API_KEY:'synthetic',HTTPS_PROXY:'synthetic',CODEX_HOME:'synthetic'},
    kill:(pid,signal)=>kills.push([pid,signal])
  });
  function stat(name) {
    if ((flags.alternate && name === '/Applications/ChatGPT.app') || flags.missing && name.startsWith('/Applications/')) return;
    const isFile = [primary,alternate].includes(name);
    return {
      isDirectory:()=>!isFile && !(flags.parentLink && name.endsWith('/Contents')),
      isFile:()=>isFile && !flags.link, mode:flags.writable && isFile ? 0o775 : 0o755,
      uid:flags.foreign && isFile ? 456 : 123, nlink:flags.hardlink ? 2 : 1,
      ino:flags.changed ? 55 : 42, dev:1, size:1024, ctimeMs:1000
    };
  }
  const fakeFs = {
    constants:fs.constants, lstatSync:stat, fstatSync:stat,
    realpathSync:name=> flags.alias && name === primary ? '/alias' : name,
    openSync:name=>name, closeSync:()=>{},
    readSync(_file,buf) {
      jump(flags.readMs || 0);
      buf.writeUInt32LE(flags.wrapper ? 0x2123 : 0xfeedfacf,0);
      buf.writeUInt32LE(flags.x64 ? 0x01000007 : 0x0100000c,4);
      buf.writeUInt32LE(2,12);
      return buf.length;
    },
    mkdtempSync(prefix) { const dir=prefix+work.length; work.push(dir); return dir; },
    rmdirSync:dir=>removed.push(dir)
  };
  function spawn(file,args,options) {
    if (flags.failSpawn === file) throw Error('synthetic private detail');
    const child = Object.assign(new EventEmitter(),{pid:500+calls.length});
    calls.push({file,args,options,child});
    if (options.stdio !== 'ignore') {
      child.stdin = Object.assign(new EventEmitter(),{
        write(text) { assert.ok(text.endsWith('\n')); writes.push(JSON.parse(text)); },
        end() { this.ended=true; },
        destroy() { this.destroyed=true; }
      });
      child.stdout = Object.assign(new EventEmitter(),{destroy(){this.destroyed=true;}});
    }
    return child;
  }
  const modules = {
    'node:path':path,'node:fs':fakeFs,'node:child_process':{spawn},
    '../package.json':{version:'0.1.0'},
    './private-profile':{privateProfile(dir){ if (dir!==profile || flags.badProfile) throw Error('profile'); }}
  };
  const mod={};
  load(name=>modules[name],mod,proc,(fn,ms)=>{
    const timer={fn,ms};
    timers.add(timer);
    return timer;
  },timer=>timers.delete(timer),{now:()=>time});
  const read = mod.exports.createCodexReader({profile,home});
  const controller = new AbortController();
  const start = () => read(controller.signal);
  const close = (code=0) => calls.at(-1).child.emit('close',code);
  function launch() {
    const response=start();
    close(); close();
    return response;
  }
  const data = chunk=>calls.at(-1).child.stdout.emit('data',chunk);
  const frame = obj=>data(line(obj));
  function clean() {
    assert.deepEqual(work,removed);
    assert.equal(timers.size,0);
    assert.equal(proc.listenerCount('exit'),0);
  }
  return {read,start,close,launch,proc,controller,frame,data,clean,calls,writes,kills,work,timers,jump};
}

test('显式查询才验签，优先 ChatGPT，兼容原 Codex；每次重新验证两份签名并使用独立目录',async()=>{
  for (const alternateOnly of [false,true]) {
    const r=rig({alternate:alternateOnly});
    const file=alternateOnly ? alternate : primary;
    const app=alternateOnly ? '/Applications/Codex.app' : '/Applications/ChatGPT.app';
    assert.equal(r.calls.length,0);
    for (let n=0;n<2;n++) {
      const response=r.launch();
      assert.deepEqual(await r.start(),{error:'blocked'});
      const [outer,inner,server]=r.calls.slice(n*3);
      for (const [call,id,target] of [[outer,'com.openai.codex',app],[inner,'codex',file]]) {
        assert.equal(call.file,'/usr/bin/codesign');
        assert.deepEqual(call.args,['--verify','--strict',
          '-R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and identifier "'+id+'"',target]);
        assert.equal(call.options.stdio,'ignore');
        assert.equal(call.options.env.HOME,r.work[n]);
      }
      assert.equal(server.file,file);
      assert.deepEqual(server.args,['app-server','--listen','stdio://','-c','analytics.enabled=false','-c','check_for_update_on_startup=false']);
      assert.deepEqual(server.options,{cwd:r.work[n],detached:true,shell:false,stdio:['pipe','pipe','ignore'],
        env:{HOME:home,PATH:'/usr/bin:/bin',TMPDIR:r.work[n]+'/'}});
      assert.equal(path.dirname(r.work[n]),profile);
      assert.equal(r.writes.at(-1).method,'initialize');
      const packet=Buffer.concat([line({method:'account/rateLimits/updated',params:{note:'合成'}}),line(init)]);
      const split=packet.indexOf('合')+1;
      r.data(packet.subarray(0,split)); r.data(packet.subarray(split));
      assert.deepEqual(r.writes.slice(n*3),[
        {id:1,method:'initialize',params:{clientInfo:{name:'todo_now',title:'ToDo Now',version:'0.1.0'}}},
        {method:'initialized'},{id:2,method:'account/rateLimits/read'}
      ]);
      r.frame({jsonrpc:'2.0',id:2,result});
      assert.ok(server.child.stdin.ended);
      r.close();
      assert.deepEqual(await response,{result});
      assert.equal(r.kills.length,0);
      r.clean();
    }
    assert.notEqual(r.work[0],r.work[1]);
  }
});

test('拒绝非目标系统、无效目录、不安全的所有者和链接、脚本、非 arm64，禁止回退到 PATH',async()=>{
  for (const key of ['badProfile','alias','link','hardlink','parentLink','writable','foreign','wrapper','x64','missing','platform','arch']) {
    const r=rig({[key]:true});
    if (key==='platform' || key==='arch') r.proc[key]='other';
    const error=key==='missing' ? 'missing' : ['platform','arch'].includes(key) ? 'unavailable' : 'unsafe';
    assert.deepEqual(await r.start(),{error},key);
    assert.equal(r.calls.length,0,key);
    r.clean();
  }
});

test('验签失败、文件替换或派生失败均停止，不运行替代程序和脚本，不泄露错误信息',async()=>{
  for (const kind of ['outer','inner','changed','sign','server']) {
    const flags={failSpawn:kind==='server' ? primary : kind==='sign' ? '/usr/bin/codesign' : null};
    const r=rig(flags);
    const response=r.start();
    if (kind!=='sign') {
      r.close(kind==='outer' ? 1 : 0);
      if (kind!=='outer') {
        flags.changed=kind==='changed';
        r.close(kind==='inner' ? 1 : 0);
      }
    }
    assert.deepEqual(await response,{error:kind==='server' ? 'unavailable' : 'unsafe'});
    assert.ok(r.calls.every(x=>x.file==='/usr/bin/codesign'));
    r.clean();
  }
});

test('协议错误、请求工具、错序、非 UTF-8、行超长和大量通知均拒绝，拒收后续伪成功',async()=>{
  for (const [chunk,error='format'] of [
    [line({id:1,method:'item/tool/call'}),'blocked'],[line({id:2,result})],[line({id:1,result:null})],
    [line({id:1,result,error:{code:401}})],[line({id:1,error:'private'})],[line({...init,jsonrpc:'1.0'})],
    [Buffer.from('bad\n')],[Buffer.from([0xff,10])],[Buffer.alloc(65537)],
    [Buffer.concat([Buffer.alloc(65537),Buffer.from('\n')])],
    [Buffer.concat(Array(3).fill(line({method:'notice',params:'x'.repeat(45000)})))]
  ]) {
    const r=rig(), response=r.launch();
    r.data(chunk);
    r.frame(init); r.frame({id:2,result});
    assert.deepEqual(await response,{error});
    assert.equal(r.writes.length,1);
    assert.equal(r.kills.length,1);
    r.clean();
  }
});

test('RPC 失败仅暴露原因枚举，通知和错误正文不会充当额度',async()=>{
  for (const [input,error] of [
    [{code:401},'auth'],[{code:-1,data:{httpStatusCode:403}},'auth'],
    [{code:-32600,message:'ChatGPT authentication required'},'auth'],
    [{code:-32001},'rate'],[{code:429},'rate'],[{code:-1,message:'error sending request'},'network'],
    [{code:-1,message:'timed out'},'timeout'],[{code:-32601},'unavailable']
  ]) {
    const r=rig(), response=r.launch();
    r.frame(init);
    r.frame({method:'account/rateLimits/updated',params:result});
    r.frame({id:2,error:{message:'synthetic secret',...input}});
    assert.ok(r.calls.at(-1).child.stdin.ended);
    r.close();
    assert.deepEqual(await response,{error});
    r.clean();
  }
});

test('已应答但进程未退出时先等待一秒，取消优先，超时才强制结束本次进程组',async()=>{
  for (const cancel of [false,true]) {
    const r=rig(), response=r.launch();
    r.frame(init); r.frame({id:2,result});
    const server=r.calls.at(-1).child;
    assert.ok(server.stdin.ended);
    assert.equal(r.kills.length,0);
    if (cancel) r.controller.abort();
    else { r.jump(1000); [...r.timers].find(timer=>timer.ms===1000).fn(); }
    assert.deepEqual(await response,cancel ? {error:'cancelled'} : {result});
    assert.deepEqual(r.kills,[[-server.pid,'SIGKILL']]);
    assert.ok(server.stdin.destroyed && server.stdout.destroyed);
    r.clean();
  }
});

test('定时器延迟时，同步检查或验签已用完十二秒就不能再派生后续进程',async()=>{
  for (const step of ['inspect','outer','inner','recheck']) {
    const flags={readMs:step==='inspect'?12000:0};
    const r=rig(flags), response=r.start();
    if (step==='inner' || step==='recheck') r.close();
    if (step==='recheck') flags.readMs=12000;
    else r.jump(12001);
    if (step!=='inspect') r.close();
    assert.equal(r.calls.length,step==='inspect'?0:step==='outer'?1:2,step);
    assert.equal(r.writes.length,0);
    assert.deepEqual(await response,{error:'timeout'});
    r.clean();
  }
});

test('超时的初始化响应不触发读取，迟到的成功或失败均不覆盖超时，后续可手动再查',async()=>{
  for (const step of ['init','success','error']) {
    const r=rig(), response=r.launch();
    if (step!=='init') r.frame(init);
    r.jump(step==='init'?12000:12100);
    if (step==='init') r.frame(init);
    else r.frame(step==='success'?{id:2,result}:{id:2,error:{code:401}});
    assert.equal(r.writes.length,step==='init'?1:3);
    assert.equal(r.kills.length,1);
    r.close();
    assert.deepEqual(await response,{error:'timeout'});
    r.clean();
    const retry=r.launch();
    r.frame(init); r.frame({id:2,result}); r.close();
    assert.deepEqual(await retry,{result});
    r.clean();
  }
});

test('截止与退出定时器早到只补足剩余时间，有效回包的退出宽限不突破原截止点',async()=>{
  for (const action of ['wait','cancel','closed']) {
    const r=rig(), response=r.launch();
    r.frame(init);
    const [first]=r.timers;
    r.jump(11920); first.fn();
    const [second]=r.timers;
    assert.equal(second.ms,80);
    assert.equal(r.kills.length,0);
    r.frame({id:2,result});
    const [grace]=r.timers;
    assert.equal(grace.ms,80);
    assert.equal(r.timers.size,1);
    assert.ok(r.calls.at(-1).child.stdin.ended);
    r.jump(79.5); grace.fn();
    const [last]=r.timers;
    assert.equal(last.ms,1);
    r.jump(1);
    first.fn(); second.fn(); grace.fn();
    assert.equal(r.kills.length,0);
    if (action==='wait') last.fn();
    else if (action==='cancel') r.controller.abort();
    else r.close();
    assert.deepEqual(await response,action==='cancel'?{error:'cancelled'}:{result});
    assert.equal(r.kills.length,action==='closed'?0:1);
    r.clean();
  }
});

test('验签和查询共用 12 秒截止时间，取消、退出和异常断流都清理进程与监听器',async()=>{
  const disabled=rig();
  assert.deepEqual(await disabled.read(AbortSignal.abort()),{error:'cancelled'});
  assert.deepEqual(await disabled.read(),{error:'blocked'});
  assert.equal(disabled.calls.length,0);
  for (const kind of ['cancel','exit','timeout','sign-cancel','sign-timeout','close','error','stdin','stdout']) {
    const r=rig(), response=kind.startsWith('sign-') ? r.start() : r.launch();
    const child=r.calls.at(-1).child;
    assert.equal(r.timers.size,1);
    const [timer]=r.timers;
    assert.equal(timer.ms,12000);
    if (kind.endsWith('cancel')) r.controller.abort();
    else if (kind.endsWith('timeout')) { r.jump(12000); timer.fn(); }
    else if (kind==='exit') r.proc.emit('exit');
    else if (kind==='close') r.close();
    else (kind==='error' ? child : child[kind]).emit('error',Error('synthetic detail'));
    const error=kind.endsWith('timeout') ? 'timeout' :
      kind.endsWith('cancel') || kind==='exit' ? 'cancelled' : 'unavailable';
    assert.deepEqual(await response,{error});
    assert.equal(r.kills.length,kind==='close' ? 0 : 1);
    r.close();
    assert.equal(r.calls.length,kind.startsWith('sign-') ? 1 : 3);
    r.clean();
  }
});
