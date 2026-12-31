'use strict';
// 只比较两个隔离进程的临时注册，不发送任何系统按键，不处理用户按键。
// 组合固定使用四个修饰键和 F19。绝不尝试占用产品或日常粘贴组合。
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const chord='Command+Control+Alt+Shift+F19';

async function worker(){
  const {app,globalShortcut}=require('electron');
  const home=process.env.HOME, profile=path.join(home,'profile');
  assert.equal(path.resolve(__dirname,'../.runtime'),path.dirname(path.dirname(home)));
  assert.match(path.basename(home),/^home-[a-zA-Z0-9]{6}$/);
  assert.equal(app.getPath('userData'),profile);
  assert.equal(app.isPackaged,false);
  app.setPath('appData',profile);
  app.setPath('sessionData',profile);
  app.setPath('crashDumps',profile);
  app.setAppLogsPath(path.join(home,'logs'));
  await app.whenReady();
  app.setActivationPolicy('prohibited');
  const {createClipShortcut}=require('../main/clip-shortcut');
  const map=combo=>{
    assert.equal(combo,'CommandOrControl+Shift+V');
    return chord;
  };
  const registry={
    isRegistered:key=>globalShortcut.isRegistered(map(key)),
    register:key=>globalShortcut.register(map(key),()=>{}),
    unregister:key=>globalShortcut.unregister(map(key))
  };
  let deadline, result;
  const service=createClipShortcut({registry,reveal:()=>{},send:state=>{result=state.result;}});
  function done(code){
    clearTimeout(deadline);
    service.dispose();
    app.exit(code);
  }
  setTimeout(()=>done(3),15000).unref();
  const commands=createInterface({input:process.stdin,terminal:false});
  commands.on('close',()=>done(0));
  commands.on('line',cmd=>{
    if(cmd!=='shift' && cmd!=='off') return done(2);
    result='';
    service.select(cmd);
    if(result==='registered') deadline=setTimeout(()=>done(4),850);
    if(result==='disabled') clearTimeout(deadline);
    process.stdout.write(result+'\n');
  });
  process.stdout.write('ready\n');
}

async function check(){
  assert.deepEqual(process.argv.slice(2),['--temporary-f19']);
  assert.ok(process.platform==='darwin' && process.arch==='arm64');
  const runtime=require('./check-staging-ui').checkedRuntime();
  const stage=require('./mac-preview').makeStage();
  const peers=[];
  function start() {
    const {env,home}=require('./check-usage').isolate(stage);
    const profile=path.join(home,'profile');
    fs.mkdirSync(profile,{mode:0o700});
    const proc=spawn(runtime,['--user-data-dir='+profile,'--disable-background-networking',
      '--disable-component-update',__filename],{cwd:home,env:{...env,TODO_NOW_SHORTCUT_TRIAL:'isolated'},
      stdio:['pipe','pipe','ignore']});
    const exited=new Promise(resolve=>{
      proc.on('error',()=>resolve(false));
      proc.on('close',(code,signal)=>resolve(code===0 && !signal));
    });
    proc.stdin.on('error',()=>{});
    const replies=createInterface({input:proc.stdout,terminal:false})[Symbol.asyncIterator]();
    async function expect(cmd,state) {
      if(cmd) proc.stdin.write(cmd+'\n');
      const line=await replies.next();
      if(line.done || ![state].flat().includes(line.value)) {
        const observed=['registered','received','disabled','conflict','failed','blocked','release-failed'].includes(line.value)
          ? line.value : 'unavailable';
        throw Error('预期 '+state+'，实际 '+observed+'，已停止且不更换组合');
      }
      return line.value;
    }
    peers.push({proc,exited,profile});
    return expect;
  }
  console.log('临时快捷键隔离目录',stage);
  try {
    const first=start(), second=start();
    await Promise.all([first(null,'ready'),second(null,'ready')]);
    const begin=Date.now();
    await first('shift','registered');
    // 系统可以返回冲突，也可能允许两个进程注册。两种情况都不能误报实际收到按键。
    const concurrent=await second('shift',['registered','conflict']);
    if(concurrent==='registered') await second('off','disabled');
    await first('off','disabled');
    await second('shift','registered');
    await second('off','disabled');
    console.log('PASS 临时四修饰键 F19 双进程',concurrent==='registered'?'允许同组注册':'拒绝重复注册',
      '未误报按键，释放、重用、停用，往返',Date.now()-begin,'ms');
  } finally {
    for (const {proc} of peers) proc.stdin.end();
    const clean=await Promise.all(peers.map(p=>p.exited));
    assert.ok(clean.every(Boolean));
    for (const {profile} of peers) assert.ok(!fs.readdirSync(profile).some(f=>/^Singleton/.test(f)));
  }
  console.log('PASS 两个测试进程均已退出，未使用产品预置组合或投递按键');
}
if(process.versions.electron && process.env.TODO_NOW_SHORTCUT_TRIAL==='isolated'){
  worker().catch(()=>require('electron').app.exit(2));
} else if(require.main===module) {
  check().catch(error=>{console.error(error.message);process.exitCode=1;});
}
