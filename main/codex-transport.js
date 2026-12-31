'use strict';

// 只在用户发起查询时检查固定安装位置。既不从 PATH 寻找 CLI，也不运行随包 shell 脚本。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { privateProfile } = require('./private-profile');
const candidates = [
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  '/Applications/Codex.app/Contents/Resources/codex'
];
const requirement = 'anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and identifier ';
const maxLine = 64 * 1024;
const record = value => value != null && typeof value === 'object' && !Array.isArray(value);
const identity = st => [st.dev,st.ino,st.size,st.ctimeMs,st.mode,st.uid,st.nlink].join('/');

function inspect(file) {
  let current = '/Applications';
  for (const part of file.slice(current.length + 1).split('/')) {
    current = path.join(current,part);
    const info = fs.lstatSync(current,{throwIfNoEntry:false});
    if (!info) return null;
    if (![0,process.getuid()].includes(info.uid) || (info.mode & 0o022) ||
        (current === file ? !info.isFile() || info.nlink !== 1 || !(info.mode & 0o111) :
          !info.isDirectory())) throw Error('unsafe');
  }
  if (fs.realpathSync(file) !== file) throw Error('unsafe');
  const fd = fs.openSync(file,fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const before = fs.fstatSync(fd);
    const header = Buffer.alloc(16);
    if (!before.isFile() || fs.readSync(fd,header,0,header.length,0) !== header.length ||
        header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c ||
        header.readUInt32LE(12) !== 2 || identity(before) !== identity(fs.lstatSync(file))) throw Error('unsafe');
    return identity(before);
  } finally { fs.closeSync(fd); }
}

function rpcError(error) {
  if (!record(error) || !Number.isInteger(error.code)) return 'format';
  // 部分版本只在 message 提供原因。只做本地分类，绝不转交原文、堆栈或 data。
  const status = error.data?.httpStatusCode ?? error.data?.statusCode ?? error.code;
  const message = typeof error.message === 'string' ? error.message.slice(0,1024) : '';
  if (status === 401 || status === 403 ||
      /\b(401|403|unauthorized|forbidden|authentication|login|logged in|sign in)\b/i.test(message)) return 'auth';
  if (status === 429 || error.code === -32001 || /\b(429|too many requests)\b/i.test(message)) return 'rate';
  if (status === 408 || status === 504 || /\b(timeout|timed out)\b/i.test(message)) return 'timeout';
  if (/\b(network|connect|connection|dns|offline|sending request)\b/i.test(message)) return 'network';
  return 'unavailable';
}

// 只处理两条有 id 的应答。未请求的通知不作额度依据，绝不执行服务器发来的工具请求。
function exchange(child, finish, allowed) {
  let id = 1, bytes = 0, pending = Buffer.alloc(0), done = false;
  const stop = (value,answered=false) => {
    if (done) return;
    done = true;
    finish(value,answered);
  };
  const invalid = () => stop({error:'format'});
  const disconnected = () => stop({error:'unavailable'});
  function send(frame) {
    if (done || !allowed()) return;
    try { child.stdin.write(JSON.stringify(frame)+'\n'); }
    catch { disconnected(); }
  }
  function accept(frame) {
    if (!record(frame) || ('jsonrpc' in frame && frame.jsonrpc !== '2.0')) return invalid();
    if ('method' in frame) {
      if ('id' in frame) return stop({error:'blocked'});
      if (typeof frame.method !== 'string' || 'error' in frame || 'result' in frame) invalid();
      return;
    }
    if (frame.id !== id || ('error' in frame) === ('result' in frame)) return invalid();
    if ('error' in frame) {
      const error = rpcError(frame.error);
      return stop({error},error !== 'format');
    }
    if (!record(frame.result)) return invalid();
    if (id === 2) return stop({result:frame.result},true);
    id = 2;
    send({method:'initialized'});
    send({id,method:'account/rateLimits/read'});
  }
  child.stdin.on('error',disconnected);
  child.stdout.on('error',disconnected);
  child.stdout.on('data',chunk=>{
    if (done || !allowed()) return;
    bytes += chunk.length;
    if (bytes > maxLine * 2) return invalid();
    pending = Buffer.concat([pending,chunk]);
    let end;
    while (!done && (end=pending.indexOf(10)) !== -1) {
      if (end > maxLine) return invalid();
      const line = pending.subarray(0,end);
      pending = pending.subarray(end+1);
      try { accept(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line))); }
      catch { return invalid(); }
    }
    if (pending.length > maxLine) invalid();
  });
  send({id,method:'initialize',params:{clientInfo:{
    name:'todo_now',title:'ToDo Now',version:require('../package.json').version
  }}});
}

function createCodexReader({profile,home}) {
  let busy = false;
  return async function read(signal) {
    if (signal?.aborted) return {error:'cancelled'};
    if (busy || !(signal instanceof AbortSignal)) return {error:'blocked'};
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return {error:'unavailable'};
    const deadline = performance.now()+12000;
    let file, original, cwd;
    try {
      privateProfile(profile);
      const info = fs.lstatSync(home);
      if (home === '/' || !info.isDirectory() || info.uid !== process.getuid() ||
          (info.mode & 0o022) || fs.realpathSync(home) !== home) throw Error('home');
      for (const candidate of candidates) {
        original = inspect(candidate);
        if (original) { file = candidate; break; }
      }
      if (!file) return {error:'missing'};
      cwd = fs.mkdtempSync(path.join(profile,'codex-query-'));
    } catch { return {error:'unsafe'}; }
    busy = true;
    return new Promise(resolve=>{
      let active, closing, timer, finished = false;
      const abort = () => finish({error:'cancelled'});
      // 文件检查、两次验签和 RPC 共用同一截止点。事件循环拥堵时，I/O 回调可能先于定时器到达。
      function allowed() {
        if (finished || closing) return false;
        if (signal.aborted) abort();
        else if (performance.now() >= deadline) finish({error:'timeout'});
        return !finished;
      }
      function arm(due) {
        clearTimeout(timer);
        const wake = setTimeout(()=>{
          if (finished || timer !== wake) return;
          if (performance.now() < due) return arm(due);
          finish(closing || {error:'timeout'});
        },Math.max(1,Math.ceil(due-performance.now())));
        timer = wake;
      }
      function finish(value,answered=false) {
        if (finished) return;
        const now = performance.now();
        if (!closing && value.error !== 'cancelled' && now >= deadline) {
          value = {error:'timeout'};
          answered = false;
        }
        // 收到 RPC 应答后先正常关闭输入，让官方进程有机会完成退出清理。
        if (answered) {
          closing = value;
          arm(Math.min(deadline,now+1000));
          try { active.stdin.end(); return; } catch {}
        }
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener('abort',abort);
        process.removeListener('exit',abort);
        // detached 只为单独的进程组。查询、验签、取消和退出都不能留下后台任务。
        if (active && active.exitCode == null && active.signalCode == null) {
          active.stdout?.removeAllListeners('data');
          active.stdin?.destroy();
          active.stdout?.destroy();
          try {
            if (Number.isSafeInteger(active.pid) && active.pid > 1) process.kill(-active.pid,'SIGKILL');
          } catch { try { active.kill('SIGKILL'); } catch {} }
        }
        try { fs.rmdirSync(cwd); } catch {} // 只尝试移除本次创建的空目录。
        busy = false;
        resolve(value);
      }
      signal.addEventListener('abort',abort,{once:true});
      process.once('exit',abort);
      arm(deadline);
      const app = file.slice(0,file.indexOf('.app/')+4);
      const checks = [[app,'com.openai.codex'],[file,'codex']];
      function next() {
        if (!allowed()) return;
        const check = checks.shift();
        const fail = () => finish({error:check ? 'unsafe' : 'unavailable'});
        if (!check) {
          try {
            privateProfile(profile);
            if (inspect(file) !== original || fs.realpathSync(cwd) !== cwd) throw Error('changed');
          } catch { return finish({error:'unsafe'}); }
          if (!allowed()) return;
        }
        try {
          // 登录由官方 CLI 自己判断。只保留默认 HOME，不继承 API key、代理、替代服务地址或调试选项。
          const child = active = spawn(check ? '/usr/bin/codesign' : file,check ?
            ['--verify','--strict','-R='+requirement+'"'+check[1]+'"',check[0]] :
            ['app-server','--listen','stdio://','-c','analytics.enabled=false','-c','check_for_update_on_startup=false'],{
            cwd, detached:true, shell:false, stdio:check ? 'ignore' : ['pipe','pipe','ignore'],
            env:{PATH:'/usr/bin:/bin',HOME:check ? cwd : home,TMPDIR:cwd+'/'}
          });
          child.once('error',fail);
          child.once('close',code=>{
            if (finished || active !== child) return;
            active = null;
            if (closing) finish(closing);
            else if (check && code === 0) next();
            else fail();
          });
          if (!check) exchange(child,finish,allowed);
        } catch { fail(); }
      }
      next();
    });
  };
}

module.exports = { createCodexReader };
