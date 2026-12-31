'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {makeStage} = require('../scripts/mac-preview');
const {isolate} = require('../scripts/check-usage');
const {soakWatchdog,hiddenArgs,runPlan} = require('../scripts/check-staging-ui');
const {report,readReport} = require('../scripts/stability-report');
const {helperDiagnostics} = require('../scripts/helper-diagnostics');
const {evidence} = require('../scripts/check-recovery');
const {previousBuild} = require('../scripts/previous-builds');
const {portable,stagingUsage,outputDir,stagingDir} = require('../scripts/mac-preview');

test('持续测试只延长隔离副本的检查时限，拒绝越界分钟和无法唯一匹配的入口',()=>{
  const main=fs.readFileSync(path.resolve(__dirname,'../main.js'),'utf8');
  for(const n of [5,25,60]) {
    const changed=soakWatchdog(main,n);
    const limit='smoke ? '+(n*60000+60000)+' : 15000';
    assert.ok(changed.includes(limit));
    assert.equal(changed.replace(limit,'smoke ? 90000 : 15000'),main);
  }
  for(const n of [0,-1,4,5.5,61,Infinity,'5',null]) assert.throws(()=>soakWatchdog(main,n));
  for(const source of ['',main+main]) assert.throws(()=>soakWatchdog(source,5));
});

test('25 分钟加自动休息与单段负载互斥，保留普通验证与标签',()=>{
  const dir=stagingDir(stagingUsage.label);
  assert.deepEqual(runPlan([]),{dir,minutes:0,restMinutes:0});
  assert.deepEqual(runPlan(['--pomodoro']),{dir,minutes:25,restMinutes:5});
  assert.deepEqual(runPlan(['--soak','25']),{dir,minutes:25,restMinutes:0});
  assert.deepEqual(runPlan(['--soak','60','staging-arm64-test']),
    {dir:stagingDir('staging-arm64-test'),minutes:60,restMinutes:0});
  for(const args of [['--soak'],['--pomodoro','--soak'],['--pomodoro','25'],['--soak','60','../out'],
    ['--pomodoro','staging-arm64-test','extra'],['--soak','61'],['--soak','0']]) assert.throws(()=>runPlan(args));
});

function observations(rest=false) {
  const samples=Array.from({length:36},(_,i)=>({elapsedMs:500+i*8320,cycles:Math.max(0,i-16),events:Math.min(i+1,35),
    rows:Math.min(101,i*4),reads:i*60,latencyMs:1,mainRss:64*1048576,rendererKiB:72*1024}));
  const data={minutes:5,elapsedMs:300010,completed:true,idleMs:120010,events:35,cycles:19,samples};
  if(rest) {
    Object.assign(data,{minutes:25,focusMs:1500020,elapsedMs:1800040,nextRoundReady:true,restSamples:1});
    samples.push({...samples.at(-1),elapsedMs:1505000});
  }
  return data;
}

test('心跳逐行对照，报告采样空档及内存单位，不把缺测值写成零',()=>{
  const data=observations();
  const summary=report(data,structuredClone(data.samples));
  assert.equal(summary.gapsOver16s,0);
  assert.equal(summary.maxGapMs,8320);
  assert.equal(summary.mainRss.peakMiB,64);
  assert.equal(summary.rendererWorkingSet.lastRecordedMiB,72);
  assert.throws(()=>report(data,data.samples.slice(1)),/不一致/);
  for(const row of data.samples) delete row.rendererKiB;
  assert.deepEqual(report(data,data.samples).rendererWorkingSet,{recorded:0});
  const rest=observations(true);
  assert.equal(report(rest,rest.samples).gapsOver16s,2);
  rest.nextRoundReady=false;
  assert.throws(()=>report(rest,rest.samples),/自动休息/);
});

test('缺少收尾、时长不足、采样倒序、计数异常和列表越界都不能通过',()=>{
  const data=observations();
  for(const change of [{elapsedMs:299999},{completed:false},{idleMs:1},{cycles:20},{events:36},{restSamples:1}])
    assert.throws(()=>report({...data,...change},data.samples));
  for(const change of [{elapsedMs:1},{cycles:0},{reads:0},{rows:102},{latencyMs:-1},{events:29}]) {
    const updated=observations();
    Object.assign(updated.samples[25],change);
    assert.throws(()=>report(updated,updated.samples));
  }
});

test('摘要入口仅接受指定隔离目录，不沿链接读取心跳或接受截断明细',()=>{
  const stage=makeStage(),id=path.basename(stage),data=observations();
  const file=path.join(stage,'heartbeat.jsonl');
  fs.writeFileSync(path.join(stage,'stability.json'),JSON.stringify(data),{flag:'wx'});
  const lines=data.samples.map(x=>JSON.stringify(x)).join('\n')+'\n';
  fs.writeFileSync(file,lines,{flag:'wx'});
  assert.equal(readReport(id).cycles,19);
  for(const arg of ['../'+id,id+'/home','preview',stage]) assert.throws(()=>readReport(arg),/目录名/);
  fs.appendFileSync(file,'{');
  assert.throws(()=>readReport(id),SyntaxError);
  fs.renameSync(file,file+'.test');
  fs.symlinkSync(file+'.test',file);
  assert.throws(()=>readReport(id),/文件不安全/);
});

test('持续、恢复和非法参数检查都不能在受限环境启动 GUI 或调用系统适配器',()=>{
  const ctx=isolate(makeStage());
  const env={...ctx.env,CODEX_SANDBOX:'seatbelt'};
  for(const [file,args] of [['check-recovery',[]],['check-staging-ui',['--soak','5']],
    ['check-staging-ui',['--pomodoro']],
    ['check-staging-ui',['--soak','600']],['check-staging-ui',['--soak','--inspect']]]) {
    const proc=spawnSync(process.execPath,[path.resolve(__dirname,'../scripts/'+file+'.js'),...args],
      {cwd:ctx.home,encoding:'utf8',env,timeout:3000});
    assert.equal(proc.status,1);
    assert.match(proc.stderr,/受限环境|macOS arm64|分钟数/);
    assert.equal(proc.stdout,'');
  }
  assert.equal(fs.existsSync(ctx.root),false);
  assert.deepEqual(hiddenArgs('hidden',ctx.preview),['--user-data-dir='+ctx.preview,'--disable-background-networking',
    '--disable-component-update','hidden','--adapters-check']);
});

test('异常恢复证据只统计锁，拒绝普通文件、替换的管道和快照链接',()=>{
  const ctx=isolate(makeStage());
  const dir=ctx.startProfile({isPackaged:true});
  const snapshot=path.join(dir,'usage-codex.json');
  fs.writeFileSync(snapshot,'{}',{flag:'wx',mode:0o600});
  const before=evidence(ctx);
  assert.equal(before.pipes+before.locks,0);
  fs.symlinkSync('synthetic-lock',path.join(dir,'SingletonLock'));
  assert.deepEqual(evidence(ctx),{...before,locks:1});
  const pipe=path.join(dir,'todo-now-codex.fifo');
  fs.writeFileSync(pipe,'synthetic',{flag:'wx'});
  assert.throws(()=>evidence(ctx),/端点/);
  fs.renameSync(pipe,pipe+'.saved');
  fs.symlinkSync(snapshot,pipe);
  assert.throws(()=>evidence(ctx),/端点/);
  fs.renameSync(pipe,pipe+'.link');
  fs.renameSync(snapshot,snapshot+'.saved');
  fs.symlinkSync(snapshot+'.saved',snapshot);
  assert.throws(()=>evidence(ctx),/文件不安全/);
});

test('Helper 警告区分宿主、目标目录是否存在和未知来源，不记录日志里的路径',()=>{
  const app=path.join(makeStage(),'合成.app/Contents');
  const bin=path.join(app,'MacOS/ToDo Now');
  const res=path.join(app,'Frameworks/ToDo Now Helper.app/Contents/Resources');
  const line=dir=>'sandbox_extension_issue_file failed for '+dir+': 1 (Operation not permitted)';
  const log=[line(res),line(res),line('/synthetic/EXCLUDED'),line(res+'/../EXCLUDED')].join('\n');
  assert.deepEqual(helperDiagnostics(log,bin),{'ToDo Now Helper / Resources / missing / 1':2,unclassified:2});
  fs.mkdirSync(res,{recursive:true,mode:0o700});
  assert.deepEqual(helperDiagnostics(log,bin),{'ToDo Now Helper / Resources / present / 1':2,unclassified:2});
  assert.deepEqual(helperDiagnostics('PASS',bin),{});
});

test('历史包记录只匹配原应用树和原位置，新构建及标签必须比对现有源码',()=>{
  const digest='32db847e731bd07e874a9050852d8abd68f63b0c9f843d3e8b8115ca67ad4d0b';
  const previous=stagingDir('staging-arm64-usage');
  const record=previousBuild(previous,digest);
  assert.equal(record.pngFix,false);
  assert.equal(record.inputs['renderer/clip-view.mjs'],'5280698612539e89bd65ed7ec87cc342e4ccabcfe77be398d7afb6f57d28b1ac');
  const corrected=previousBuild(stagingDir('staging-arm64-png'),'6ad34e196b4eb04ac88bffc06095b6859a8342cd5de5ec9b8665bd84ebc5b68d');
  assert.equal(corrected.pngFix,true);
  assert.notEqual(corrected.inputs['renderer/clip-view.mjs'],record.inputs['renderer/clip-view.mjs']);
  assert.equal(record.inputs['main/usage.js'],corrected.inputs['main/usage.js']);
  assert.match(record.zip,/^[0-9a-f]{64}$/);
  assert.equal(previousBuild(previous,'0'.repeat(64)),null);
  assert.notEqual(outputDir(portable.label),outputDir());
  for(const dir of [stagingDir(stagingUsage.label),outputDir(portable.label),stagingDir(),path.join(makeStage(),'staging-arm64-usage')]) {
    assert.equal(previousBuild(dir,digest),null);
  }
});

test('重复 PNG 在列表更新后保留原 ID 和收藏，图片筛选能重新找到选中项',()=>{
  const {createHistory}=require('../renderer/model.mjs');
  const history=createHistory();
  const bytes=require('./clipboard-fixtures').pngFixture();
  const item={width:32,height:24,png:bytes,thumbnail:'data:image/png;base64,'+bytes.toString('base64')};
  const id=history.addImage(item,true);
  history.star(id);
  history.add('合成文字');
  assert.equal(history.addImage({...item,png:new Uint8Array(bytes)},true),id);
  assert.equal(history.list().length,2);
  assert.deepEqual(history.list(true,'','image').map(x=>x.id),[id]);
  assert.equal(history.list()[0].id,id);
});
