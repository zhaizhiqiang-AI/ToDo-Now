'use strict';
// 仅测试随机具名板。用预发的写入适配器，但底层仅注入具名板替身，绝不传入系统剪贴板对象。
const path=require('node:path');
const fs=require('node:fs');
const {spawnSync,execFileSync}=require('node:child_process');
const {assemble,checkedRuntime,hiddenArgs}=require('./check-staging-ui');
const {makeStage,stagingUsage,stagingDir,verifyBundle}=require('./mac-preview');
const {verify}=require('./check-preview');
const {isolate}=require('./check-usage');
const {required,regular}=require('./preview-files');

function main(args) {
  const card=args[0]==='--focus-checkmark';
  const focus=card || args[0]==='--focus-test-windows';
  required(!args.length || (args.length===1 && focus),'仅接受可选参数 --focus-test-windows 或 --focus-checkmark');
  const size=card?'192 × 128':'32 × 24';
  required(process.platform==='darwin' && process.arch==='arm64','仅在 macOS arm64 核对');
  const runtime=checkedRuntime(), stage=makeStage();
  console.log('专用板验证目录',stage);
  const {bundle,meta}=verify(stage,stagingDir(stagingUsage.label),stagingUsage,{run:true});
  const app=assemble(stage,bundle), dir=path.join(app,'tests');
  const ctx=isolate(stage), profile=ctx.startProfile({isPackaged:true});
  const source=file=>path.resolve(__dirname,'../tests',file);
  const include=path.resolve(process.execPath,'../../include/node');
  regular(path.join(include,'node_api.h'));
  function compile(file,args,dest){
    regular(source(file));
    const output=path.join(dir,dest);
    execFileSync('/usr/bin/clang',['-arch','arm64','-fobjc-arc','-fno-modules','-I',include,
      '-framework','AppKit',...args,source(file),'-o',output],{
      cwd:stage,env:{...ctx.env,PATH:'/usr/bin:/bin'},timeout:30000,stdio:'pipe'});
    regular(output);
  }
  const format=['-DPRIVATE_CHECKMARK='+Number(card)];
  compile('private-board.m',[...format,'-DPRIVATE_READER=1','-framework','CoreGraphics'],'local-private-reader');
  compile('private-board.m',['-bundle','-undefined','dynamic_lookup'],'local-private.node');
  if (focus) compile('focus-peer.m',[...format,'-DPRIVATE_READER=1','-DPRIVATE_FOCUS=1',
    '-framework','CoreGraphics',source('private-board.m')],'focus-peer');
  for (const [file,dest] of [['private-board.js','private-board.js'],['private-board-ui.js','adapters-check.js']]) {
    regular(source(file));
    fs.copyFileSync(source(file),path.join(dir,dest));
  }
  required(!fs.existsSync(path.join(app,'main/system-actions.js')),'测试不得含系统接口');
  const adapter=path.join(bundle,'Contents/Resources/app/main/system-actions.js');
  regular(adapter);
  fs.copyFileSync(adapter,path.join(dir,'writer-adapter.js'),fs.constants.COPYFILE_EXCL);
  const run=spawnSync(runtime,hiddenArgs(app,profile),{cwd:ctx.home,timeout:52000,
    env:{...ctx.env,TODO_NOW_PRIVATE_BOARD:'isolated',TODO_NOW_FOCUS_TEST:focus?'yes':'no',
      TODO_NOW_CHECKMARK:card?require('../tests/electron-write-pair').checkmarkPng().toString('base64'):''},
    encoding:'utf8',maxBuffer:64000,stdio:['ignore','pipe','pipe']});
  const lines=(run.stdout||'').split('\n').filter(line=>line.startsWith('PASS '));
  console.log(lines.join('\n'));
  if (run.status!==0) console.error((run.stderr||'').slice(0,1100));
  required(run.status===0 && !run.error && !run.signal && lines.includes('PASS 私有板已释放') &&
    lines.includes('PASS 双进程专用板文字与 PNG 一致') &&
    lines.includes('PASS 隐藏 AppKit 编辑器通过具名板替换选区，Unicode 文字与前后文一致') &&
    lines.includes('PASS 隐藏 AppKit 编辑器通过具名板插入 PNG 附件，'+size+' 像素与前后文一致') &&
    lines.includes('PASS 两种内容均通过 AppKit 自动选型与显式原格式导入，接收窗口未显示') &&
    lines.includes('PASS 插入区域在内存中完成绘制，拒绝不匹配的文字、图片和类型') &&
    lines.includes('PASS AppKit 接收进程解析 Unicode 文字和 NSImage，'+size+' 像素一致') &&
    lines.includes('PASS 拒绝错用的修饰键及返回、启停控件上的 ⌘↵') &&
    lines.includes('PASS 预发适配器拒绝缺失、否定和异常回执，失败后不收起') &&
    lines.includes('PASS 主线程忙时迟到的写回未收起窗口，没有重试') &&
    lines.includes('PASS 在途写回期间删除图片，重编码回读未复活条目，主动撤销仍可恢复') &&
    lines.includes('PASS 写回后重编码同图不回采，像素变化正常入库') &&
    (!focus || (lines.includes('PASS 合成窗口已重新取得焦点') &&
      lines.includes('PASS 同一原生文稿两次回焦，保留选区，导入合成文字后原图片及绘制不变') &&
      lines.includes('PASS 复制图片与最终 Esc 收起期间鼠标折返不取消回焦') &&
      lines.includes('PASS 空收藏和无匹配时 Esc 最终收起均交还原生窗口，结束编辑不提前回焦') &&
      lines.includes('PASS 交回前台后刘海仍显示，合成额度刷新和快捷键替身未中断') &&
      lines.includes('PASS 原生窗口有焦点时，移出不打断空搜索、方向键选中或预览'))),'专用板或焦点检查未通过');
  required(!fs.readdirSync(profile).some(f=>/^Singleton|\.fifo$/.test(f)),'遗留锁或管道');
  required(verifyBundle(stage,bundle,stagingUsage)===meta.appTree,'预发包有变化');
  console.log('PASS 预发资源与签名未变，无残留实例锁或管道');
}
if (require.main===module) {
  try {main(process.argv.slice(2));}
  catch(error) {console.error(error.message);process.exitCode=1;}
}
