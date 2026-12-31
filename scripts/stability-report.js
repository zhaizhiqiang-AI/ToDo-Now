'use strict';

// 只重读本项目指定轮次的合成测试结果。数值摘要不代替进程退出与成品完整性检查。
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {required,realDirectory,regular} = require('./preview-files');

function report(result,heartbeats) {
  const {minutes,elapsedMs,focusMs=elapsedMs,samples,events,cycles,restSamples=0} = result;
  const positive = n => Number.isSafeInteger(n) && n>0;
  required(result.completed===true && positive(minutes) && minutes>=5 && minutes<=60 &&
    positive(focusMs) && focusMs>=minutes*60000 && positive(elapsedMs) && elapsedMs>=focusMs &&
    positive(cycles) && positive(events) && positive(result.idleMs) && result.idleMs>=119500 &&
    result.idleMs<focusMs,'未完成规定时长、闲置停用或循环记录');
  if (restSamples!==0 || result.nextRoundReady!==undefined || focusMs!==elapsedMs) {
    required(minutes===25 && positive(restSamples) && elapsedMs>=1800000 && result.nextRoundReady===true,
      '自动休息记录不完整');
  }
  required(Array.isArray(samples) && samples.length===events+1+restSamples &&
    isDeepStrictEqual(samples,heartbeats),'心跳明细和汇总不一致');
  let last={elapsedMs:0,cycles:0,reads:0};
  const gaps=[];
  for (const [i,s] of samples.entries()) {
    for (const key of ['elapsedMs','cycles','rows','reads','latencyMs']) {
      required(Number.isSafeInteger(s[key]) && s[key]>=0,'采样字段无效 '+key);
    }
    required(s.elapsedMs>last.elapsedMs && s.elapsedMs<elapsedMs &&
      (i<=events ? s.elapsedMs<focusMs : s.elapsedMs>=focusMs),'采样时间顺序错误');
    required(s.cycles>=last.cycles && s.cycles<=cycles && s.reads>=last.reads && s.rows<=101 &&
      s.events===Math.min(i+1,events),'计数倒退、跳号或列表超限');
    gaps.push(s.elapsedMs-last.elapsedMs);
    last=s;
  }
  required(samples[events].cycles===cycles && last.cycles===cycles,'缺少末轮采样');
  gaps.push(elapsedMs-last.elapsedMs);
  // 约 8 秒一次，超过两个目标间隔单列复核，不能直接据此判断应用卡顿。
  const memory=(key,scale)=>{
    const values=samples.map(s=>s[key]).filter(positive);
    if (!values.length) return {recorded:0};
    const mib=n=>Number((n/scale).toFixed(1));
    return {recorded:values.length,peakMiB:mib(Math.max(...values)),lastRecordedMiB:mib(values.at(-1))};
  };
  return {minutes,focusMs,elapsedMs,restSamples,events,cycles,folds:result.folds,interruptions:result.interruptions,
    idleMs:result.idleMs,samples:samples.length,maxGapMs:Math.max(...gaps),gapsOver16s:gaps.filter(v=>v>16000).length,
    peakRows:Math.max(...samples.map(s=>s.rows)),reads:last.reads,maxPreviewMs:result.maxPreviewMs,
    maxQueryMs:Math.max(...samples.map(s=>s.latencyMs)),mainRss:memory('mainRss',1048576),
    rendererWorkingSet:memory('rendererKiB',1024)};
}

function readReport(id) {
  required(/^pkg-[a-zA-Z0-9]{6}$/.test(id),'请指定 .runtime 下的单个 pkg-XXXXXX 目录名');
  const dir=realDirectory(path.resolve(__dirname,'../.runtime',id));
  const read=name=>{
    const file=path.join(dir,name);
    required(regular(file).size<=1024*1024,'采样文件过大');
    return fs.readFileSync(file,'utf8');
  };
  const summary=JSON.parse(read('stability.json'));
  const samples=read('heartbeat.jsonl').trimEnd().split('\n').map(line=>JSON.parse(line));
  return report(summary,samples);
}

if(require.main===module) {
  try {
    required(process.argv.length===3,'用法 node scripts/stability-report.js pkg-XXXXXX');
    console.log(JSON.stringify(readReport(process.argv[2]),null,2));
  } catch(error) { console.error(error.message); process.exitCode=1; }
}
module.exports={report,readReport};
