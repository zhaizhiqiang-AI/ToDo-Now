'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { inspectHelper, spec, hash, resource, manifest, source, imageIssue } = require('../main/music-helper');
const { createNativeTransport } = require('../main/music-native');
const { createMusicControl, createMusicDeadline } = require('../main/music-control');

const root = path.resolve(__dirname, '..');
const mac = { platform: 'darwin', arch: 'arm64', systemVersion: '13.0' };
function profile() {
  const runtime = path.join(root,'.runtime');
  fs.mkdirSync(runtime,{recursive:true,mode:0o700});
  assert.equal(fs.realpathSync(runtime),runtime);
  return fs.mkdtempSync(path.join(runtime,'check-'));
}

// 只有待检查的字段和版本标记，没有机器指令。所有投递均传入进程替身。
function image() {
  const bytes = Buffer.alloc(256);
  const header = [0xfeedfacf,0x0100000c,0,2,2,48,0,0, 0x32,24,1,13 << 16,0,0, 0x80000028,24,128,0,0,0];
  header.forEach((word,i) => bytes.writeUInt32LE(word,4*i));
  bytes.write('todo-now.music-send/1.0.0\0',160);
  return bytes;
}

function write(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive:true, mode:0o700 });
  fs.writeFileSync(file,data,{ flag:'wx', mode });
}
function rig({ packaged = false, archive = false, data = image(), mode = 0o700, changes = {}, missing = '' } = {}) {
  const dir = profile();
  const resourcesPath = path.join(dir,'合成 环境.app/Contents/Resources');
  const appRoot = packaged ? path.join(resourcesPath,archive ? 'app.asar' : 'app') : path.join(dir,'合成 项目');
  const file = path.join(packaged ? resourcesPath : appRoot,resource);
  const config = path.join(appRoot,manifest);
  const info = { ...spec, size:data.length, sha256:hash(data), sourceSha256:hash('synthetic'), ...changes };
  if (missing !== 'config') write(config,JSON.stringify(info));
  if (missing !== 'binary') write(file,data,mode);
  const location = { ...mac, packaged, resourcesPath, appRoot };
  const calls = [];
  const fake = async (...args) => { calls.push(args); return {stdout:'acknowledged\n',stderr:''}; };
  const driver = createNativeTransport(dir, location, fake);
  const signal = new AbortController().signal;
  return { dir, location, driver, signal, file, config, calls, info,
    check: (options = {}) => inspectHelper({...location,...options}),
    send: () => driver.send('apple','next',signal) };
}

test('开发路径和模拟应用资源路径严格分开，随附资源映射与构建声明一致', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.build.files.includes(manifest),true);
  assert.deepEqual(pkg.build.extraResources,[{from:resource,to:resource}]);
  assert.equal(pkg.scripts.start,'node launch.js');
  assert.equal(pkg.scripts.prestart,undefined);
  assert.equal(pkg.scripts.postinstall,undefined);
  assert.equal(spec.version,'1.0.0');
  assert.equal(spec.appVersion,pkg.version);
  for (const packaged of [false,true]) {
    const {check,file,location} = rig({packaged});
    assert.equal(check().file,file);
    assert.equal(check({packaged:!packaged}).status,'helper-missing');
    assert.equal(check({packaged:true,resourcesPath:undefined}).status,'helper-unsafe');
    assert.equal(check({packaged:true,resourcesPath:'relative'}).status,'helper-unsafe');
    if (packaged) {
      // 外部资源目录即使另带一份清单也不能替换应用内的校验值。
      write(path.join(location.resourcesPath,manifest),'{}');
      assert.equal(check().status,'ready');
    }
  }
});

test('模拟 app.asar 目录只提供清单，资源缺失时拒绝归档内和工作目录的同名文件', () => {
  // 仅验证资源布局，不创建实际归档，不执行替身文件。
  const { location,dir,check } = rig({ packaged:true,archive:true,missing:'binary' });
  write(path.join(location.appRoot,resource),image(),0o700);
  write(path.join(dir,'music-send'),image(),0o700);
  assert.equal(check().status,'helper-missing');
  const file = path.join(location.resourcesPath,resource);
  write(file,image(),0o700);
  assert.equal(check().file,file);
  assert.equal(check({appRoot:path.join(dir,'app.asar')}).status,'helper-unsafe');
  const redirected = path.join(dir,'redirected');
  fs.symlinkSync(location.resourcesPath,redirected);
  assert.equal(check({resourcesPath:redirected}).status,'helper-unsafe');
});

test('构建工具不可用时在写入前报告错误，已附助手与清单仍可离线校验', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64'
}, async t => {
  const { available, build } = require('../native/build-music-helper');
  const before = inspectHelper({checkSource:true});
  assert.equal(before.status,'ready');
  const access = fs.accessSync;
  t.mock.method(fs,'accessSync',(file,...args) => {
    if (file === '/Library/Developer/CommandLineTools/usr/bin/clang') {
      throw Object.assign(Error('模拟构建工具未安装'),{code:'ENOENT'});
    }
    return access(file,...args);
  });
  const create = t.mock.method(fs,'mkdtempSync',()=>assert.fail('不应创建构建目录'));
  assert.equal(available(),false);
  await assert.rejects(build(),/缺少 Apple Command Line Tools 或 macOS SDK，未尝试安装/);
  assert.equal(create.mock.callCount(),0);
  assert.deepEqual(inspectHelper({checkSource:true}),before);
});

test('首次构建和更新在清单写入失败时分别撤回新文件、恢复旧文件，不执行任何助手', {
  skip: !require('../native/build-music-helper').available(), timeout: 60000
}, async t => {
  // 仅在隔离的最小工程副本故障注入，不移动工程内的真实产物。
  const work = path.join(profile(),'构建 测试');
  const script = 'native/build-music-helper.js';
  for (const relative of [script,'main/private-profile.js','main/music-helper.js',source,'package.json']) {
    write(path.join(work,relative),fs.readFileSync(path.join(root,relative)));
  }
  const { build } = require(path.join(work,script));
  const file = path.join(work,resource), config = path.join(work,manifest);
  const rename = fs.renameSync;
  let failures = 0;
  t.mock.method(fs,'renameSync',(from,to) => {
    assert.ok(from.startsWith(work + path.sep) && to.startsWith(work + path.sep));
    if (to === config && path.basename(from) === 'music-helper.json') {
      assert.equal(imageIssue(fs.readFileSync(file)),null);
      failures++;
      throw Error('模拟清单写入失败');
    }
    return rename(from,to);
  });
  await assert.rejects(build(),/模拟清单写入失败/);
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.existsSync(config),false);
  write(file,'old binary',0o700);
  write(config,'old manifest');
  const ids = [file,config].map(p => fs.statSync(p).ino);
  await assert.rejects(build(),/模拟清单写入失败/);
  assert.equal(failures,2);
  assert.equal(fs.readFileSync(file,'utf8'),'old binary');
  assert.equal(fs.readFileSync(config,'utf8'),'old manifest');
  assert.deepEqual([file,config].map(p => fs.statSync(p).ino),ids);
});

test('平台、最低系统、进程架构和版本必须相符，不以目录名代替 Mach-O 校验', () => {
  const { check } = rig();
  assert.equal(check({platform:'linux'}).status,'helper-platform');
  assert.equal(check({systemVersion:'12.7.6'}).status,'helper-platform');
  assert.equal(check({systemVersion:'invalid'}).status,'helper-platform');
  assert.equal(check({arch:'x64'}).status,'helper-arch');
  assert.equal(check({arch:'arm64',systemVersion:'27.2.1'}).status,'ready');
  for (const [changes,reason] of [
    [{arch:'x64'},'helper-arch'], [{platform:'linux'},'helper-platform'], [{minMacOS:12},'helper-platform'],
    [{version:'0.9.0'},'helper-version'], [{appVersion:'0.0.1'},'helper-version'],
    [{name:'other'},'helper-invalid'], [{size:500},'helper-invalid'],
    [{sourceSha256:1},'helper-invalid'], [{sha256:'a'.repeat(64)},'helper-invalid']
  ]) assert.equal(rig({changes}).check().status,reason);
  for (const [index,value,reason] of [
    [0,0,'helper-invalid'],[4,0x01000007,'helper-arch'],[8,2,'helper-arch'],[12,6,'helper-invalid'],
    [16,400,'helper-invalid'],[20,5000,'helper-invalid'],[36,0,'helper-invalid'],[40,2,'helper-platform'],
    [44,15 << 16,'helper-platform'],[56,0,'helper-invalid'],[64,300,'helper-invalid'],[160,0,'helper-version']
  ]) {
    const data = image();
    data.writeUInt32LE(value,index);
    assert.equal(rig({data}).check().status,reason);
  }
  assert.equal(imageIssue(Buffer.alloc(0)),'helper-invalid');
  assert.equal(imageIssue(Buffer.from('#!/bin/sh\nexit 0')),'helper-invalid');
});

test('缺失、损坏、无执行权、清单过大或变形时禁止发送，构建核查能识别过期源码', async () => {
  for (const [options,reason] of [
    [{missing:'config'},'helper-missing'], [{missing:'binary'},'helper-missing'],
    [{mode:0o600},'helper-unsafe'], [{data:Buffer.alloc(0)},'helper-invalid'],
    [{data:Buffer.from('not an executable')},'helper-invalid']
  ]) {
    const { driver, signal, send, calls } = rig(options);
    assert.equal(await driver.prepare(signal),reason);
    assert.equal(await send(),'invalid');
    assert.deepEqual(calls,[]);
  }
  for (const text of ['{','null','x'.repeat(4097)]) {
    const {config,check}=rig({missing:'config'});
    write(config,text);
    assert.equal(check().status,'helper-invalid');
  }
  const { location,check }=rig();
  write(path.join(location.appRoot,source),'synthetic');
  assert.equal(check({checkSource:true}).status,'ready');
  fs.writeFileSync(path.join(location.appRoot,source),'different');
  assert.equal(check({checkSource:true}).status,'helper-version');
});

test('拒绝文件或父目录链接、额外硬链接、目录冒充和不安全的可写模式', t => {
  for (const type of ['binary','config','parent','hard','directory','writable','owner']) {
    const { file,config,dir,check }=rig();
    const target = type==='parent' ? path.dirname(file) : type==='config' ? config : file;
    const saved = path.join(dir,'替身');
    if (type==='hard') fs.linkSync(target,saved);
    else if (type==='writable'||type==='owner') {
      const lstat = fs.lstatSync;
      const stub = t.mock.method(fs,'lstatSync',(name,...args)=>{
        const st=lstat(name,...args);
        if (name===target) {
          if (type==='writable') st.mode |= 0o022;
          else st.uid = process.getuid()+1;
        }
        return st;
      });
      assert.equal(check().status,'helper-unsafe',type);
      stub.mock.restore();
      continue;
    } else {
      fs.renameSync(target,saved);
      if (type==='directory') fs.mkdirSync(target);
      else fs.symlinkSync(saved,target);
    }
    assert.equal(check().status,'helper-unsafe',type);
  }
});

test('准备阶段不启动助手，显式动作才会把固定参数交给替身，工作目录和环境与资源分离', async () => {
  for (const packaged of [false,true]) {
    const {signal,send,driver,calls,file,dir} = rig({packaged});
    assert.equal(await send(),'invalid');
    assert.equal(await driver.prepare(signal),'ready');
    assert.equal(await driver.send('apple','volume',signal),'invalid');
    assert.equal(await driver.send('unknown','toggle',signal),'invalid');
    assert.deepEqual(calls,[]);
    assert.equal(await send(),'acknowledged');
    assert.equal(calls.length,1);
    const [exe,args,options]=calls[0];
    assert.equal(exe,file);
    assert.deepEqual(args,['apple','next']);
    assert.equal(options.cwd,dir);
    assert.deepEqual(options.env,{ PATH:'/usr/bin:/bin', HOME:dir, TMPDIR:dir+'/' });
    assert.equal(options.signal,signal);
    assert.equal(await driver.prepare(AbortSignal.abort()),'cancelled');
    assert.equal(await send(),'invalid');
    assert.equal(calls.length,1);
  }
});

test('启用后文件被移动、同内容调换、篡改或清单换版，发送前停用且无进程启动', async () => {
  for (const [change,expected] of [['moved','helper-missing'],['replaced','helper-changed'],
    ['tampered','helper-invalid'],['version','helper-version']]) {
    const {driver,calls,file,config,info} = rig();
    const reports=[];
    const control=createMusicControl({driver,report:r=>reports.push(r)});
    await control.enable('apple');
    assert.equal(reports.at(-1).result,'ready');
    if (change==='version') fs.writeFileSync(config,JSON.stringify({...info,version:'wrong'}));
    else {
      fs.renameSync(file,file+'.old');
      if (change!=='moved') {
        const bytes=image();
        if (change==='tampered') bytes[208] = 12;
        write(file,bytes,0o700);
      }
    }
    await control.run('apple','toggle');
    assert.deepEqual(reports.at(-1),{player:null,busy:false,result:expected});
    await control.run('apple','next');
    assert.deepEqual(calls,[]);
    control.dispose();
  }
});

test('助手首次校验与投递前同步复核各受三秒上限约束，超时不派生进程', async () => {
  for (const stage of ['prepare', 'send']) {
    const { driver, location, calls, signal } = rig();
    let at = 0, slow = stage === 'prepare';
    // 只让合成助手位置的字段访问消耗虚拟时间，事件循环不会收到超时回调。
    Object.defineProperty(location, 'systemVersion', {
      get() { if (slow) at += 3000; return mac.systemVersion; }
    });
    const reports = [];
    const control = createMusicControl({ driver, now: () => at, report: e => reports.push(e) });
    try {
      await control.enable('apple');
      if (stage === 'send') {
        assert.equal(reports.at(-1).result, 'ready');
        slow = true;
        await control.run('apple', 'toggle');
      }
      assert.deepEqual(reports.at(-1), { player: null, busy: false, result: 'helper-timeout' });
      await control.run('apple', 'next');
      if (stage === 'prepare') assert.equal(await driver.send('apple', 'next', signal), 'invalid');
      assert.deepEqual(calls, []);
    } finally { control.dispose(); }
  }
});

test('投递只使用剩余预算，原生替身回执与异常在子进程截止点均不得当作有效响应', async () => {
  const { dir, location, signal } = rig();
  let at = 0, inspectMs = 0, runtime = 0, reject = false;
  const limits = [];
  Object.defineProperty(location, 'systemVersion', {
    get() { at += inspectMs; return mac.systemVersion; }
  });
  const driver = createNativeTransport(dir, location, async (_file, _args, options) => {
    limits.push(options.timeout);
    at += runtime;
    if (reject) throw { code: 'ENOENT' };
    return { stdout: 'acknowledged\n' };
  });
  const limit = () => createMusicDeadline(4000, 3000, () => at);
  const send = () => driver.send('spotify', 'previous', signal, limit());
  assert.equal(await driver.prepare(signal, limit()), 'ready');
  inspectMs = 1500;
  runtime = 2499;
  assert.equal(await send(), 'acknowledged');
  runtime = 2500;
  assert.equal(await send(), 'timeout');
  inspectMs = 0;
  runtime = 3500;
  assert.equal(await send(), 'timeout');
  reject = true;
  assert.equal(await send(), 'timeout');
  assert.deepEqual(limits, [2500,2500,3500,3500]);
});

test('运行失败、不可信回执、取消及超时不得显示播放器已应答', async () => {
  const {dir,location,signal}=rig();
  for (const [response,expected] of [
    [{stdout:''},'failed'], [{stdout:'ready'},'failed'], [{stdout:'acknowledged\nunknown'},'failed'],
    [{stdout:'acknowledged\n',stderr:'diagnostic'},'failed'], [{stdout:'denied\n'},'denied'],
    [{code:'ENOENT'},'helper-missing'], [{code:'EACCES'},'helper-unsafe'],
    [{code:'ELOOP'},'helper-unsafe'], [{code:'EPERM'},'helper-unsafe'],
    [{code:'EBADARCH'},'helper-arch'], [{code:'ENOEXEC'},'helper-invalid'],
    [{killed:true},'timeout'], [{code:5},'failed']
  ]) {
    const driver=createNativeTransport(dir,location,async()=>{ if (!('stdout' in response)) throw response; return response; });
    assert.equal(await driver.prepare(signal),'ready');
    assert.equal(await driver.send('spotify','previous',signal),expected);
  }
  const controller=new AbortController();
  const driver=createNativeTransport(dir,location,async()=>{
    controller.abort();
    return {stdout:'acknowledged\n'};
  });
  await driver.prepare(controller.signal);
  assert.equal(await driver.send('apple','toggle',controller.signal),'cancelled');
  const badProfile = createNativeTransport(path.join(dir,'..','other'),location,async()=>assert.fail());
  assert.equal(await badProfile.prepare(signal),'helper-unsafe');
});

test('无开发工具环境读取项目正式产物，禁止工具探测、编译和真实子进程', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64'
}, () => {
  const dir = profile();
  const result = spawnSync(process.execPath,[path.join(__dirname,'music-runtime-check.js')],{
    cwd:dir,timeout:5000,encoding:'utf8',env:{PATH:'',HOME:dir,TMPDIR:dir+'/'}
  });
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),'PASS no compiler');
});
