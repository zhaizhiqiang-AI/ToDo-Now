'use strict';

// 静态检查可独立执行。图形回归直接派生包内主程序，不经 launch.js、系统安装或 open。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { name, portable, electron, originalTree, outputDir, makeStage, verifyBundle, verifyArchive, metadata } = require('./mac-preview');
const { required, regular, realDirectory, hash } = require('./preview-files');
const { previousBuild, isHistoricalDirectory } = require('./previous-builds');
const { helperDiagnostics } = require('./helper-diagnostics');
const checks = [
  ['adapters-check','用量与播放器检查目录',11],
  ['capture-check','自动采集检查目录',5],
  ['smoke','本次检查目录',22],
  ['window-check','ToDo Now 窗口检查目录',0]
];

function verify(stage, dir, plan = portable, {run=false}={}) {
  const {id,archiveName} = plan;
  const archived = isHistoricalDirectory(dir);
  required(!run || !archived,'旧包仅支持 --verify 静态核验，未启动程序或历史命令');
  realDirectory(dir);
  const read = file => {
    const full = path.join(dir,file);
    regular(full);
    return fs.readFileSync(full);
  };
  const meta = JSON.parse(read(plan.record));
  const previous = previousBuild(dir,meta.appTree);
  required(!archived || previous,'历史包的应用树摘要与交付记录不符');
  const usageSource = previous && plan.cli ? previous.usageSource : metadata(plan).usageSource;
  required(meta.id === id && meta.name === name && meta.version === require('../package.json').version &&
    meta.electron === electron && meta.arch === 'arm64' && meta.signing === 'ad-hoc' &&
    meta.electronTree === originalTree && meta.archive === archiveName &&
    meta.usageCLI === plan.cli && meta.usageSource === usageSource, '交付清单不符');
  const digest = hash(read(archiveName));
  required(meta.sha256 === digest && read('SHA256SUMS').toString() === digest+'  '+archiveName+'\n',
    'ZIP 摘要校验失败');
  const bundle = path.join(dir,name+'.app');
  required(verifyBundle(stage,bundle,plan) === meta.appTree,'应用包内容有变动');
  if (previous) {
    required(digest===previous.zip,'归档 ZIP 与历史记录不一致');
    console.log(previous.daily22 ? '第二十二版日用候选包，包含 Codex 自动刷新状态与刘海布局调整。' :
      previous.daily21 ? '第二十一版日用候选包，包含屏幕布局与刘海显示调整。' :
      previous.daily20b ? '第二十版复验包，包含连续唤起剪贴板时的回焦修复。' :
      previous.daily20 ? '第二十版初包，仅核对原始归档。复验包另存于 daily20b 目录。' :
      previous.daily19 ? '第十九版日用候选包，修复剪贴板取消后的回焦及 Codex 过期状态提示。' :
      previous.daily18 ? '第十八版日用候选包，包含剪贴板读写超时及清除后防回填修复。' :
      previous.daily17 ? '第十七版日用候选包，修复了剪贴板焦点、提醒冲突与音乐控制超时。' :
      previous.daily16 ? '第十六版日用候选包，包含 Codex 周期重置、剪贴板及多屏布局修复。' :
      previous.daily15 ? '第十五版日用候选包，包含剪贴板重复复制、超时及迟到回执保护。' :
      previous.daily14 ? '第十四版日用候选包，收起刘海时保留已启用的 Codex 刷新。' :
      previous.daily13 ? '第十三版日用候选包，额度页仅保留 Codex 与可选账户余额。' :
      previous.daily12 ? '第十二版日用候选包，保留原始资源与命令摘要。' :
      previous.daily11 ? '第十一版日用候选包，支持重置倒计时。' :
      previous.daily10 ? '第十版日用候选包，支持主动查询 Codex 额度。' :
      previous.daily9 ? '第九版日用候选包，Codex 用量仅支持快照或外部上报。' :
      previous.daily8 ? '第八版日用候选包，尚无独立显示偏好。' :
      previous.daily7 ? '第七版日用候选包，已有状态栏时仅支持单次方案。' :
      previous.daily6 ? '第六版日用候选包，尚无状态栏接入管理。' :
      previous.daily5 ? '第五版日用候选包，包含独立账户查询窗口。' :
      previous.daily4 ? '第四版日用候选包，只支持 AIHubMix 本地快照。' :
      previous.daily3 ? '第三版日用候选包，未包含 AIHubMix 账户快照。' :
      previous.daily2 ? '第二版日用候选包，未包含第三方 API 上下文入口。' :
      previous.daily ? '第一版日用候选包，不含后续上报格式与粘贴保护更新。' :
      previous.pngFix ? '历史 PNG 修复包，未包含日用候选版改动。' :
      '历史包仅核对原交付版本，未包含 PNG 键盘焦点修复。');
  } else if (plan.cli) {
    const appRoot=path.join(bundle,'Contents/Resources/app');
    const commands=require('../main/usage').localUsageCommands(appRoot,metadata(plan));
    const entry="'"+path.join(bundle,'Contents/MacOS',plan.cli).split("'").join("'\\''")+"' hook ";
    required(commands?.codex===entry+'codex' && Object.keys(commands).length===1,
      '界面上报命令与随包入口不符');
    console.log('PASS 仅提供 Codex 上报命令，指向当前包内独立入口，未运行上游');
  }
  verifyArchive(stage,path.join(dir,archiveName),bundle);
  console.log('PASS 资源、版本、架构、ad-hoc 完整性、包内助手和 ZIP 摘要',digest);
  return { bundle, meta };
}

function checkProfile(dir, log, label, count) {
  const line = log.split('\n').find(s => s.startsWith(label+' '));
  required(line, '检查未报告隔离目录');
  const profile = line.slice(label.length+1);
  const root = path.join(dir,'.todo-now');
  required(path.dirname(profile) === root && /^check-[a-zA-Z0-9]{6}$/.test(path.basename(profile)),
    '检查未使用包旁的专用目录');
  for (const folder of [root, profile, path.join(profile,'tmp')]) {
    realDirectory(folder);
    required(!(fs.lstatSync(folder).mode & 0o077),'目录不私有');
  }
  const files = fs.readdirSync(profile);
  const shots = files.filter(f => f.endsWith('.png'));
  required(shots.length === count,'界面图数量不符');
  for (const file of shots) {
    const target = path.join(profile,file);
    regular(target);
    const bytes = fs.readFileSync(target);
    required(bytes.length > 24 && bytes.toString('hex',0,8) === '89504e470d0a1a0a' &&
      bytes.readUInt32BE(16) && bytes.readUInt32BE(20),'界面图无效');
  }
  for (const file of files) {
    required(!/^Singleton|\.fifo$|^transport-/.test(file) &&
      !fs.lstatSync(path.join(profile,file)).isFIFO(), '残留锁、管道或编译目录');
  }
  return path.basename(profile);
}

function run(stage, dir, bundle, [mode,label,count]) {
  const exec = path.join(bundle,'Contents/MacOS',name);
  const home = path.join(stage,mode);
  fs.mkdirSync(home,{mode:0o700});
  // 没有 Node 路径、开发机环境变量、应用源目录参数或 --user-data-dir。验证应用自行选择路径。
  const proc = spawnSync(exec,['--'+mode], {
    env:{PATH:'', HOME:home, TMPDIR:path.join(stage,'tmp')+'/'}, cwd:home,
    encoding:'utf8', timeout:110000, maxBuffer:1024*1024, stdio:['ignore','pipe','pipe']
  });
  const log = (proc.stdout || '') + (proc.stderr || '');
  fs.writeFileSync(path.join(stage,mode+'.log'),log,{flag:'wx',mode:0o600});
  process.stdout.write(log);
  required(!proc.error && proc.status === 0 && !proc.signal, mode+' 未正常退出 ' + (proc.error?.code||proc.signal||proc.status));
  if (mode === 'smoke') {
    required(log.includes('PASS 实际 Electron '+electron+' arm64 packaged '+exec) &&
      log.includes('PASS 第二个 Electron 进程'), '未验证包内运行时或实例转交');
  }
  if (mode === 'adapters-check') {
    required(log.includes('未执行正式程序 1.0.0 arm64 '+require('../native/music-helper.json').sha256),
      '音乐助手版本、路径或摘要未能确认');
  }
  const profile = checkProfile(dir,log,label,count);
  const warnings = (log.match(/sandbox_extension_issue_file/g) || []).length;
  console.log('PASS',mode,profile,count,'张，无残留锁或管道，Helper 目录警告',warnings);
  return {mode,profile,count,warnings,helperDiagnostics:helperDiagnostics(proc.stderr||'',exec)};
}

function main(args) {
  const verifyOnly = args[0] === '--verify';
  if (verifyOnly) args.shift();
  required(args.length <= 1 && process.platform === 'darwin' && process.arch === 'arm64',
    '仅支持 macOS arm64，参数为 [--verify] [mac-arm64-短标签]');
  required(verifyOnly || process.env.CODEX_SANDBOX !== 'seatbelt','受限环境仅可静态验证，未启动 GUI。');
  const dir = outputDir(args[0] ?? portable.label);
  const stage = makeStage();
  console.log('预览包检查目录',stage);
  const {bundle,meta} = verify(stage,dir,portable,{run:!verifyOnly});
  if (verifyOnly) return;
  const results = checks.map(check => run(stage,dir,bundle,check));
  required(new Set(results.map(x => x.profile)).size === results.length,'隔离目录重复');
  required(verifyBundle(stage,bundle) === meta.appTree,'运行改写了应用包');
  fs.writeFileSync(path.join(stage,'results.json'),JSON.stringify({meta,results},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('PASS 独立预览包四项自检，退出后包内文件及签名复核一致');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error('检查停止',error.message); process.exitCode = 1; }
}
module.exports = { checkProfile, verify };
