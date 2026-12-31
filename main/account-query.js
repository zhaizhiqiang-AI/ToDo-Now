'use strict';

// 只有主进程传入传输函数。自检不提供系统传输，失败也不回退。
// https://docs.aihubmix.com/cn/api/Cli 账户接口用原始管理密钥，不加 Bearer。
const endpoint = 'https://aihubmix.com/api/user/self';
const limit = 64 * 1024;
const period = 5 * 60000;
const maxDuration = 60 * 60000;
const validKey = key => typeof key === 'string' && /^[\x21-\x7e]{1,512}$/.test(key);

function query(request, key, signal) {
  return new Promise(resolve => {
    if (!validKey(key) || signal.aborted || typeof request !== 'function') return resolve({error:'blocked'});
    let req, response, done = false;
    function finish(result) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      if (result.error) {
        response?.destroy();
        req?.destroy();
      }
      resolve(result);
    }
    function abort() { finish({error:'cancelled'}); }
    function invalid() { finish({error:'format'}); }
    function disconnected() { finish({error:'network'}); }
    signal.addEventListener('abort', abort, {once:true});
    try {
      req = request(endpoint, {
        method:'GET', agent:false, rejectUnauthorized:true,
        headers:{Authorization:key, 'Content-Type':'application/json', Accept:'application/json',
          'Cache-Control':'no-store', 'Accept-Encoding':'identity'}
      }, res => {
        response = res;
        res.on('error',disconnected);
        if (done) return res.destroy();
        const code = res.statusCode;
        // node:https 不跟随重定向。不读取错误响应中的文字或账户资料。
        if (code !== 200) return finish({error:code===401 || code===403 ? 'auth' :
          code===429 ? 'rate' : code>=300 && code<400 ? 'redirect' : 'http'});
        if (!/^application\/json(?:\s*;|$)/i.test(res.headers['content-type'] || '') ||
            Number(res.headers['content-length']) > limit) return invalid();
        const parts=[];
        let bytes=0;
        res.on('data',chunk=>{
          if (done) return;
          bytes+=chunk.length;
          if (bytes>limit) return invalid();
          parts.push(chunk);
        });
        res.once('aborted', disconnected);
        res.once('close', () => { if (!res.complete) disconnected(); });
        res.once('end',()=>{
          if (done) return;
          if (!res.complete) return disconnected();
          try {
            const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
            if (body?.success===false) return finish({error:'rejected'});
            const quota=body?.data?.quota;
            if (body?.success!==true || !Number.isSafeInteger(quota) || quota<0) return invalid();
            finish({quota});
          } catch { invalid(); }
        });
      });
      req.on('error',disconnected);
      req.end();
    } catch { disconnected(); }
  });
}

// 单次查询不保留凭证。用户单独勾选后才按五分钟间隔继续，失败即停。
function createAccountQuery({request, changed, now=Date.now, later=setTimeout, clear=clearTimeout}) {
  let current, closed=false, state={state:'off'};
  const show = value => { state={online:true,...value}; changed(); };
  function release() {
    const old=current;
    current=null;
    if (!old) return;
    old.key=null;
    clear(old.timer);
    clear(old.deadline);
    old.controller?.abort();
  }
  function stop() {
    release();
    if (state.state!=='off') {
      state={state:'off'};
      if (!closed) changed();
    }
  }
  function fail(error) {
    release();
    show({state:'failed',error,checkedAt:now()});
  }
  function expire() {
    release();
    show({state:'expired'});
  }
  async function run(session) {
    if (current!==session) return;
    const start=now();
    if (start>=session.end || start<session.last) return expire();
    session.last=start;
    session.controller=new AbortController();
    session.timer=later(()=>{ if (current===session) fail('timeout'); },10000);
    const work=query(request,session.key,session.controller.signal);
    if (!session.repeat) session.key=null;
    const result=await work;
    if (current!==session) return;
    clear(session.timer);
    session.controller=null;
    const checkedAt=now();
    if (checkedAt<start || checkedAt>=session.end) return expire();
    if (checkedAt-start>=10000) return fail('timeout');
    if (result.error) return fail(result.error);
    const next=checkedAt+period;
    const repeat=session.repeat && next<session.end;
    const expiresAt=Math.min(session.end,checkedAt+15*60000);
    if (repeat) session.timer=later(()=>run(session),period);
    else session.key=null;
    show({state:'ready',quota:result.quota,updatedAt:checkedAt,checkedAt,expiresAt,
      ...(repeat ? {next} : {})});
  }
  return {
    unavailable() {
      if (!closed && state.state==='off') fail('blocked');
    },
    start(key,repeat) {
      if (closed || state.state!=='off' || !validKey(key) || typeof repeat!=='boolean') return false;
      const last=now(), lifetime=repeat ? maxDuration : 15*60000;
      const session=current={key,repeat,last,end:last+lifetime};
      session.deadline=later(()=>{ if(current===session) expire(); },lifetime);
      show({state:'pending'});
      void run(session);
      return true;
    },
    sample:()=>({...state}),
    stop, dispose() { closed=true; stop(); }
  };
}
module.exports={createAccountQuery,query,validKey};
