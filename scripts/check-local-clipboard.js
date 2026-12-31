'use strict';
// 唯一明确授权后才运行的实测入口。绝不加入 npm test、常规 GUI 检查或发布输入。
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process');
const {assemble,checkedRuntime,hiddenArgs}=require('./check-staging-ui');
const {stagingUsage,stagingDir,makeStage,verifyBundle}=require('./mac-preview');
const {verify}=require('./check-preview');
const {isolate}=require('./check-usage');
const {regular,required}=require('./preview-files');
const root=path.resolve(__dirname,'..');

function main(args){
  const cross=args[0]==='--replace-with-cross-app-fixtures';
  required(args.length===1 && (cross || args[0]==='--replace-with-local-fixtures'),
    '未执行。仅允许已确认可覆盖剪贴板的独立测试会话。');
  required(process.platform==='darwin' && process.arch==='arm64','仅限本机 macOS arm64');
  const runtime=checkedRuntime();
  const stage=makeStage();
  console.log('本机剪贴板实测隔离目录',stage);
  const {bundle,meta}=verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app=assemble(stage,bundle);
  const ctx=isolate(stage);
  const profile=ctx.startProfile({isPackaged:true});
  const include=path.resolve(process.execPath,'../../include/node');
  regular(path.join(include,'node_api.h'));
  const target=path.join(app,'tests','local-clipboard.node');
  const native=path.join(root,cross?'tests/local-cross-board.m':'tests/local-clipboard.m');
  regular(native);
  const compile=(args,file)=>{
    execFileSync('/usr/bin/clang',['-arch','arm64','-fobjc-arc','-fno-modules','-I',include,
      '-I',stage,'-framework','AppKit',...args,native,'-o',file],{
      env:{...ctx.env,PATH:'/usr/bin:/bin'},cwd:stage,timeout:30000,stdio:'pipe'});
    regular(file);
  };
  if(cross){
    const png=require('../tests/clipboard-fixtures').pngFixture();
    fs.writeFileSync(path.join(stage,'cross-synthetic-png.h'),
      'static const unsigned char samplePNG[] = {' + [...png].join(',') + '};\n',{flag:'wx',mode:0o600});
    compile(['-DCROSS_BOARD_WRITER=1'],path.join(app,'tests','local-cross-writer'));
  }
  compile(['-bundle','-undefined','dynamic_lookup'],target);
  const source=path.join(bundle,'Contents/Resources/app/main/system-actions.js');
  regular(source);
  fs.copyFileSync(source,path.join(app,'main/system-actions.js'),fs.constants.COPYFILE_EXCL);
  const probe=path.join(root,cross?'tests/local-cross-board.js':'tests/local-board-ui.js');
  regular(probe);
  fs.copyFileSync(probe,path.join(app,'tests/adapters-check.js'));
  const r=spawnSync(runtime,hiddenArgs(app,profile),{cwd:ctx.home,
    env:{...ctx.env,TODO_NOW_BOARD_TRIAL:cross?'synthetic-cross-app-only':'synthetic-local-only'},
    timeout:cross?40000:30000,encoding:'utf8',
    maxBuffer:32768,stdio:['ignore','pipe','pipe']});
  // 不记录页面、系统诊断正文或任何剪贴板载荷。
  const labels=['已由独立进程写入本机合成基线，未采集旧内容','跨进程合成文字采集',
    '跨进程 32 × 24 PNG 采集和像素比对，独立写入器已退出',
    '采集已停用，受限 AppKit 文字及 PNG 本机写回核验，不含 Electron 正式写入',
    '结束文字已写入，仅限当前 Mac'];
  const lines=(r.stdout||'').split('\n').filter(line=>line.startsWith('PASS '));
  if(cross) required(lines.every((line,i)=>line==='PASS cross-'+i),'实测中止，诊断格式不符。');
  lines.forEach((line,i)=>console.log(cross?'PASS '+labels[i]:line));
  const errors=(r.stderr||'').match(cross ? /^Error: cross-(?:isolation|start|text|png|peer|copy|end|board-stopped)$/m :
    /^Error: [\p{Script=Han}A-Za-z0-9 ×、，]+$/mu);
  required(!r.error && !r.signal && r.status===0 && lines.length===5,
    '实测中止，未尝试重置剪贴板。'+(errors?.[0]||'请核对本机运行条件'));
  required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'残留锁或端点');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'原应用有变化');
  console.log('PASS 退出后无残留锁或管道，应用完整性一致。Helper 警告',
    (r.stderr.match(/sandbox_extension_issue_file/g)||[]).length);
}
if(require.main===module){
  try{main(process.argv.slice(2));}
  catch(err){console.error(err.message);process.exitCode=1;}
}
