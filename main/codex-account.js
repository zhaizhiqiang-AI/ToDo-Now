'use strict';

const {snapshot}=require('./usage');
const interval=5*60000, timeout=15000, TTL=15*60000;
const errors=new Set(['auth','missing','unsafe','network','format','timeout','unavailable','cancelled','rate','blocked']);
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);

// 这里只消费本次读取的 result。其他额度桶、账户资料、订阅名称和原始应答均不进入快照。
function project(result,updatedAt) {
  if (!object(result)) throw Error('result');
  const map=result.rateLimitsByLimitId;
  const mapped=map!=null;
  if (mapped && (!object(map) || !Object.hasOwn(map,'codex'))) throw Error('bucket');
  const bucket=mapped ? map.codex : result.rateLimits;
  if (!object(bucket) || (bucket.limitId!=='codex' && (!mapped || bucket.limitId!=null))) throw Error('bucket');
  const codex={};
  for (const key of ['primary','secondary']) {
    const row=bucket[key];
    if (row==null) continue;
    if (!object(row)) throw Error('window');
    const {usedPercent,resetsAt,windowDurationMins}=row;
    // App Server 的重置时刻以秒为单位。没有截止时间时不能推算何时重置。
    if (resetsAt==null) continue;
    if (!Number.isSafeInteger(resetsAt) || resetsAt<1e9 || resetsAt>=1e10) throw Error('time');
    codex[key]={used_percent:usedPercent,resets_at:resetsAt*1000};
    if (windowDurationMins!=null) codex[key].window_minutes=windowDurationMins;
  }
  return snapshot({updatedAt,codex},updatedAt,{live:true}).data;
}

// 即使一个窗口提前重置，另一个仍按自己的重置点和原采样时间显示。
function prune(data,at) {
  for (const [key,row] of Object.entries(data.codex)) {
    if (row.resets_at<=at) delete data.codex[key];
  }
  return Object.values(data.codex).map(row=>row.resets_at);
}

// 只报告显式启动的首查及首次刷新。临时撤下周期和同次采样的变化不算新的回执。
function createCodexReporter(write) {
  let listening=true, firstReading;
  function emit(label,more=false) {
    listening=more;
    try { write(label); } catch { listening=false; }
    return listening;
  }
  return function report(status) {
    if (!listening) return false;
    const {state,updatedAt,next,error}=status || {};
    const scheduled=Number.isSafeInteger(next) && next>0;
    if (state==='pending' || (state==='expired' && scheduled)) return true;
    if (state==='ready' && Number.isSafeInteger(updatedAt)) {
      if (firstReading!==undefined && updatedAt<=firstReading) return true;
      if (!scheduled) return emit('ready-once');
      if (firstReading!==undefined) return emit('refreshed');
      firstReading=updatedAt;
      return emit('ready-live',true);
    }
    if (state==='expired') return emit('expired');
    if (state==='off') return emit('stopped');
    // 只向输出端交付一个固定标签。取消及未知错误不传递任何附加信息。
    return emit(state==='failed' && errors.has(error) && error!=='cancelled' ? error : 'failed');
  };
}

// 正常运行时使用独立的单调时钟。仅注入合成 now 的测试沿用同一时钟。
function createCodexAccount({read,changed,now=Date.now,later=setTimeout,clear=clearTimeout,
  monotonic=now===Date.now ? ()=>performance.now() : now}) {
  let active=null, closed=false, state={state:'off'};
  function show(value) {
    state=value;
    if (!closed) {
      try { changed(); } catch { dispose(); }
    }
  }
  function finish(value) {
    const old=active;
    active=null;
    if (old) {
      clear(old.timer);
      old.controller?.abort();
    }
    show(value);
  }
  function stop(reason) {
    // 已结束的失败和过期状态不含数值，不应被后来的锁屏、休眠等改写。
    // 手动清除、切换演示、停用显示和退出仍会清空。
    if (reason==='interrupted' && !active) return;
    if (active || state.state!=='off') finish({state:'off'});
  }
  function dispose() { closed=true; stop(); }
  function fail(error) {
    finish({state:'failed',error:errors.has(error) ? error : 'unavailable'});
  }
  // 同时检查样本时效、单次总超时及系统时钟回拨。延迟执行的定时器不能补发旧请求。
  function check(session,polling=false) {
    const at=now(),elapsed=monotonic();
    if (!Number.isSafeInteger(at) || at<session.last || at>=session.limit ||
        !Number.isFinite(elapsed) || elapsed<session.elapsed) {
      finish({state:'expired'});
    } else if (at>=session.deadline) {
      fail('timeout');
    } else {
      session.last=at;
      session.elapsed=elapsed;
      // 额度重置点取决于系统时间，五分钟的最小请求间隔只看实际经过的时间。
      // 校时后同步界面上的下次刷新。忽略墙钟取整误差，真正发送时仍严格检查。
      let shifted=false;
      if (Number.isFinite(session.next) && elapsed<session.notBefore) {
        const projected=at+Math.ceil(session.notBefore-elapsed);
        if (projected>session.next+2) {
          // 校时后若下次刷新已赶不上上份样本的失效时间，沿用过期停用规则。
          if (projected>=session.limit) {
            finish({state:'expired'});
            return null;
          }
          state.next=session.next=projected;
          shifted=true;
        }
      }
      if (state.data && at>=session.reset) {
        const times=prune(state.data,at);
        session.reset=Math.min(...times);
        if (times.length) show(state);
        else if (!session.repeat) finish({state:'expired'});
        else show(session.controller ? {state:'pending'} : {state:'expired',next:session.next});
      } else if (shifted) show(state);
      // 主动取样可能先于旧定时器发现校时，重排变近的重置点和样本失效时间。
      if (polling && shifted && active===session) schedule(session,at);
      if (active===session) return at;
    }
    return null;
  }
  function schedule(session,at) {
    clear(session.timer);
    const refresh=Math.max(session.next,at+Math.ceil(session.notBefore-session.elapsed));
    const due=Math.min(refresh,session.reset,session.limit,session.deadline);
    const wake=()=>{
      if (active!==session || session.wake!==wake) return;
      const time=check(session);
      if (time===null) return;
      if (time>=session.next && session.elapsed>=session.notBefore) void run(session,time);
      else schedule(session,time);
    };
    session.wake=wake;
    session.timer=later(wake,Math.max(1,due-at));
  }
  async function run(session,at) {
    if (typeof read!=='function') return fail('blocked');
    session.controller=new AbortController();
    session.deadline=at+timeout;
    session.next=session.notBefore=Infinity;
    schedule(session,at);
    // 刷新期间可以继续显示未过期的值。查询失败则立即清除并停止刷新。
    if (!state.data) show({state:'pending'});
    if (active!==session) return;
    let reply;
    try { reply=await read(session.controller.signal); }
    catch { reply={error:'unavailable'}; }
    if (active!==session) return;
    const updatedAt=check(session);
    if (updatedAt===null) return;
    session.controller=null;
    session.deadline=Infinity;
    let data;
    try {
      if (!object(reply)) return fail('format');
      if (Object.hasOwn(reply,'error')) return fail(reply.error);
      data=project(reply.result,updatedAt);
    } catch { return fail('format'); }
    const inFlightReset=Object.values(data.codex).some(row=>row.resets_at>at && row.resets_at<=updatedAt);
    const times=prune(data,updatedAt);
    if (!times.length) {
      // 已经成功启动的自动查询恰好跨过重置点。撤下全部数值，按原频率再查，
      // 不把迟到的窗口算作成功采样，也不延长上一份有效样本的十五分钟上限。
      const next=updatedAt+interval;
      if (!session.repeat || !Number.isFinite(session.limit) || !inFlightReset || next>=session.limit)
        return finish({state:'expired'});
      session.next=next;
      session.notBefore=session.elapsed+interval;
      session.reset=Infinity;
      schedule(session,updatedAt);
      return show({state:'expired',next});
    }
    session.limit=updatedAt+TTL;
    session.reset=Math.min(...times);
    if (session.repeat) {
      session.next=updatedAt+interval;
      session.notBefore=session.elapsed+interval;
    }
    schedule(session,updatedAt);
    // 同一会话内，只有再次收到仍有效的额度才能证明自动刷新成功。
    // 单个周期到期、校时、重新展开或刷新中的旧值都不能生成这个标记。
    const refreshed=session.hasReading;
    session.hasReading=true;
    show({state:'ready',updatedAt,expiresAt:Math.min(session.limit,Math.max(...times)),data,
      ...(refreshed && {refreshed:true}),
      ...(session.repeat && {next:session.next})});
  }
  return {
    get active() { return active!==null; },
    start(repeat) {
      if (closed || state.state!=='off' || typeof repeat!=='boolean') return false;
      const session=active={repeat,last:1e12,elapsed:-Infinity,limit:Infinity,reset:Infinity,deadline:Infinity};
      const at=check(session);
      if (at!==null) void run(session,at);
      return true;
    },
    sample() {
      if (active) check(active,true);
      return structuredClone(state);
    },
    stop,dispose
  };
}
module.exports={createCodexAccount,createCodexReporter};
