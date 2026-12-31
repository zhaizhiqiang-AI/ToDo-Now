'use strict';

// 与常规自检、具名板和采集检查分开。真实入口只供用户另行同意覆盖的干净会话。
// 真实写入将替换通用剪贴板，可能触发系统同步。无备份、恢复、自动重试或清空。
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync,execFileSync} = require('node:child_process');
const {assemble,checkedRuntime,hiddenArgs} = require('./check-staging-ui');
const {makeStage,stagingUsage,stagingDir,verifyBundle} = require('./mac-preview');
const {verify} = require('./check-preview');
const {isolate} = require('./check-usage');
const {required,regular} = require('./preview-files');

const modes=new Map([
  ['--rehearse','rehearsal-only'],
  ['--rehearse-paste','rehearsal-paste'],
  ['--rehearse-png-only','rehearsal-png-only'],
  ['--authorized-replace-with-electron-pair','authorized-system-pair'],
  ['--authorized-paste-pair','authorized-paste-pair'],
  ['--authorized-png-only','authorized-png-only']
]);
function writeMode(args) {
  required(Array.isArray(args) && args.length===1 && modes.has(args[0]),
    '未执行。仅演练请传 --rehearse 或 --rehearse-png-only。替换通用剪贴板需另行授权。');
  return modes.get(args[0]);
}
function replaceRequested(args) { return writeMode(args).startsWith('authorized-'); }

const stages = new Map([
  ['setup','启动检查未通过'],['interrupted','会话中断'],['sequence','变更编号不可用'],
  ['text','文字写入未确认'],['image','图片写入未确认'],['changed','写入前或等待时编号变化'],
  ['cancelled','文字回执已确认，已取消图片'],['expired','文字回执已确认，等待图片放行超时'],
  ['signal','分步信号异常，已停止'],['verify','包或隔离目录复核未通过'],['exit','验证进程异常结束']
]);
function stopStage(stdout) {
  const lines=(stdout || '').split('\n').filter(line=>line.startsWith('WRITE_STOP '));
  if (!lines.length) return null;
  const key=lines[0].slice('WRITE_STOP '.length);
  return lines.length===1 && stages.has(key) ? key : 'exit';
}

function runChecked(real,run) {
  try { run(); }
  catch (error) {
    const reason=stages.get(error?.stage);
    if (real) throw Error((reason || '检查未完整通过')+'。系统剪贴板可能已经被覆盖，不会自动重试、清空或还原。');
    if (reason) throw Error(reason);
    throw error;
  }
}

function main(args) {
  const mode=writeMode(args),real=replaceRequested(args);
  const separate=mode==='authorized-paste-pair' || mode==='rehearsal-paste';
  const pngOnly=mode.endsWith('-png-only');
  required(process.platform==='darwin' && process.arch==='arm64','仅在 macOS arm64 检查');
  if (real) console.log('仅限已明确同意覆盖的干净会话。即将写入通用剪贴板，可能跨设备同步。从启动到结束请勿复制。');
  const runtime = checkedRuntime(), stage = makeStage();
  console.log(real ? '仅检查写回回执及编号，目录' : '仅写入内存替身，检查目录',stage);
  const {bundle,meta} = verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app = assemble(stage,bundle,separate?{minutes:5}:{}), dir = path.join(app,'tests');
  const ctx = isolate(stage), profile = ctx.startProfile({isPackaged:true});
  const source = file=>path.resolve(__dirname,'../tests',file);
  const adapter = path.join(bundle,'Contents/Resources/app/main/system-actions.js');
  required(!fs.existsSync(path.join(app,'main/system-actions.js')),'主进程不应接入系统接口');
  regular(adapter);
  regular(source('electron-write-pair.js'));
  fs.copyFileSync(adapter,path.join(dir,'writer-adapter.js'),fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(source('electron-write-pair.js'),path.join(dir,'adapters-check.js'));
  const counter = path.join(dir,'local-sequence.node');
  required(!fs.existsSync(counter),'禁止复用系统组件');
  if (real) {
    const include = path.resolve(process.execPath,'../../include/node');
    regular(path.join(include,'node_api.h'));
    regular(source('write-sequence.m'));
    execFileSync('/usr/bin/clang',['-arch','arm64','-fobjc-arc','-fno-modules','-I',include,
      '-framework','AppKit','-bundle','-undefined','dynamic_lookup',source('write-sequence.m'),'-o',counter],
      {cwd:stage,env:{...ctx.env,PATH:'/usr/bin:/bin'},timeout:30000,stdio:'pipe'});
    regular(counter);
  }
  runChecked(real,()=>{
    let run;
    try {
      run = spawnSync(runtime,hiddenArgs(app,profile),{cwd:ctx.home,timeout:separate?280000:25000,
        env:{...ctx.env,TODO_NOW_WRITE_TRIAL:mode},
        encoding:'utf8',maxBuffer:64000,stdio:['ignore','pipe','pipe']});
    } finally {
      // 子进程异常退出时也要撤销本次专属目录内的就绪标记。永不跟随链接。
      if (separate) {
        const ready=path.join(stage,'text-ready');
        const st=fs.lstatSync(ready,{throwIfNoEntry:false});
        if (st?.isFile() && st.uid===process.getuid() && st.nlink===1 && st.size===6 && (st.mode & 0o777)===0o600)
          fs.unlinkSync(ready);
      }
    }
    const expected = pngOnly ?
      (real ? 'PASS Electron 合成 PNG 单次写入有回执，编号递增一次，未读回内容' :
        'PASS 隔离演练，仅向内存替身写入一张 192×128 合成 PNG') :
      (real ? 'PASS Electron 两次合成写入回执与变更计数符合预期，未读回内容' :
        'PASS 隔离演练，合成文字与 PNG 字节核对通过，两次写入均为内存替身');
    const stop=stopStage(run.stdout);
    try {
      required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'遗留锁或管道');
      required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发包有变化');
    } catch { throw Object.assign(Error('verify'),{stage:'verify'}); }
    if (stop || run.status!==0 || run.error || run.signal ||
        (run.stdout||'').split('\n').filter(line=>line.startsWith('PASS ')).join('\n')!==expected)
      throw Object.assign(Error('write-trial-stopped'),{stage:stop || 'exit'});
    console.log(expected);
    console.log('PASS 预发资源与签名未变，无残留实例锁或管道');
  });
}

if (require.main===module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
module.exports = {writeMode,replaceRequested,runChecked,stopStage};
