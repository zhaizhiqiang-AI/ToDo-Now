'use strict';

// 原生测试使用合成框架入口，不执行 Electron、系统 Node 上游或实际播放器。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {available} = require('../native/build-music-helper');
const {makeStage,staging,portable,stagingUsage,metadata,usageHeader,stagingDir} = require('../scripts/mac-preview');
const {isolate,invoke} = require('../scripts/check-usage');
const project = path.resolve(__dirname,'..');
const native = {skip:!available(),timeout:20000};

function fixture() {
  const stage = makeStage();
  const ctx = isolate(stage);
  const contents = path.join(stage,'合成 预发包.app/Contents');
  const app = path.join(contents,'Resources/app');
  const file = path.join(contents,'MacOS',stagingUsage.cli);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.mkdirSync(path.join(app,'main'),{recursive:true,mode:0o700});
  const inputs = ['package.json','main/private-profile.js','main/usage.js','main/usage-input.js',
    'main/usage-hook.js','main/usage-pipe.js'].map(item=>path.join(app,item));
  for (const input of inputs) fs.writeFileSync(input,'fixture-'+path.basename(input),{flag:'wx',mode:0o600});
  const compile = () => {
    const stub = path.join(stage,'fake.c');
    fs.writeFileSync(stub,`
#include <stdbool.h>
#include <stdlib.h>
#include <stdio.h>
bool allowed(void) __asm__("__ZN8electron5fuses18IsRunAsNodeEnabledEv");
bool allowed(void) { return !getenv("FAKE_DISABLED"); }
int ElectronInitializeICUandStartNode(int n,char **args) {
    if (n!=5 || args[5] || getenv("NODE_OPTIONS") || getenv("NODE_PATH") || getenv("NODE_V8_COVERAGE")
        || getenv("FAKE_UNKNOWN") || !getenv("HOME") || !getenv("TMPDIR") || getenv("CLAUDE_CODE_REMOTE")
        || !getenv("ELECTRON_RUN_AS_NODE") || !getenv("PATH") || *getenv("PATH")) return 38;
    for (int i=0;i<n;i++) puts(args[i]);
    puts(getenv("ELECTRON_RUN_AS_NODE"));
    return 37;
}
`,{flag:'wx'});
    fs.writeFileSync(path.join(stage,'usage-files.h'),usageHeader(app),{flag:'wx'});
    const tools='/Library/Developer/CommandLineTools';
    const built=spawnSync(tools+'/usr/bin/clang',['-isysroot',tools+'/SDKs/MacOSX.sdk','-arch','arm64',
      '-mmacosx-version-min=13.0','-Wall','-Wextra','-Werror','-I',stage,path.join(project,'native/usage-main.c'),
      stub,'-o',file],{encoding:'utf8',env:{...ctx.env,PATH:'/usr/bin:/bin'},cwd:ctx.home,timeout:15000});
    assert.equal(built.status,0,built.stderr);
  };
  return {app,inputs,file,ctx,compile};
}

test('附带命令的预发包单独输出，采用原预发目录和相同脚本，版本和源码摘要可核对',()=>{
  assert.equal(stagingUsage.id,staging.id);
  assert.equal(stagingUsage.inputs,staging.inputs);
  assert.notEqual(stagingDir(stagingUsage.label),stagingDir());
  assert.notEqual(stagingUsage.archiveName,staging.archiveName);
  const meta = metadata(stagingUsage);
  assert.equal(meta.usageCLI,'todo-now-usage');
  assert.match(meta.usageSource,/^[0-9a-f]{64}$/);
  assert.equal(meta.profileFormat,metadata(staging).profileFormat);
  for (const plan of [portable,staging]) assert.equal(metadata(plan).usageCLI,undefined);
});

test('构建绑定六个文件，拒绝空、超限、链接或缺少的用量模块',()=>{
  const {app,inputs} = fixture();
  const before = usageHeader(app);
  assert.equal(before.trim().split('\n').length,6);
  fs.appendFileSync(inputs[1],'x');
  assert.notEqual(usageHeader(app),before);
  fs.writeFileSync(inputs[1],'');
  assert.throws(()=>usageHeader(app));
  fs.writeFileSync(inputs[1],'x'.repeat(65537));
  assert.throws(()=>usageHeader(app));
  fs.renameSync(inputs[1],inputs[1]+'.old');
  assert.throws(()=>usageHeader(app));
  fs.symlinkSync(inputs[0],inputs[1]);
  assert.throws(()=>usageHeader(app));
});

test('隐藏界面使用同一套页面和主进程，拒绝装入真实适配器、播放助手或预发启动入口',()=>{
  const stage = makeStage();
  const bundle = path.join(stage,'合成.app');
  const dir = path.join(bundle,'Contents/Resources');
  for (const [,to] of stagingUsage.inputs) {
    const file = path.join(dir,to);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    fs.writeFileSync(file,to,{flag:'wx'});
  }
  const app = require('../scripts/check-staging-ui').assemble(stage,bundle);
  for (const rel of ['main.js','preload-island.js','renderer/island.html','renderer/clip-view.mjs',
    'main/usage-feed.js','main/usage-pipe.js']) {
    assert.equal(fs.readFileSync(path.join(app,rel),'utf8'),'app/'+rel);
  }
  for (const rel of ['main/system-actions.js','main/music-native.js','main/staging-entry.js','native','checks']) {
    assert.equal(fs.existsSync(path.join(app,rel)),false);
  }
  assert.equal(fs.readFileSync(path.join(app,'main/staging-profile.js'),'utf8'),'app/main/private-profile.js');
  assert.ok(fs.existsSync(path.join(app,'tests/action-fixtures.js')));
  assert.equal(require(path.join(app,'package.json')).cli,path.join(bundle,'Contents/MacOS/todo-now-usage'));
});

test('本机剪贴板实测不随包分发，无明确参数时在构建和接口装配前退出',()=>{
  for (const plan of [portable,staging,stagingUsage]) {
    for (const pair of plan.inputs) assert.doesNotMatch(pair.join(' '),
      /local-clipboard|local-board-ui|local-cross-|cross-synthetic-png|clip-cross-app|check-native-fold|private-board|local-private|focus-peer|check-shortcut-conflict|shortcut-presets|shortcut-peer|shortcut-delivery|codex-period|electron-write|write-sequence|local-sequence|writer-adapter|text-receipt|text-receiver/);
  }
  const stage=makeStage();
  const ctx=isolate(stage);
  for (const args of [[],['--help'],['--capture-check'],['--replace-with-cross-app-fixtures','extra'],
    ['--replace-with-local-fixtures','--replace-with-cross-app-fixtures']]) {
    const r=spawnSync(process.execPath,[path.join(project,'scripts/check-local-clipboard.js'),...args],
      {env:{...ctx.env,CODEX_SANDBOX:'seatbelt'},cwd:ctx.home,encoding:'utf8',timeout:3000});
    assert.equal(r.status,1);
    assert.equal(r.stdout,'');
    assert.match(r.stderr,/未执行/);
  }
  assert.deepEqual(fs.readdirSync(ctx.support),[]);
});

test('具名测试板和临时组合不提供系统通用板回退，缺少隔离环境或参数错误时不装配',()=>{
  const stage=makeStage(), ctx=isolate(stage);
  for(const [script,args] of [
    ['check-electron-write.js',[]],
    ['check-electron-write.js',['--rehearse','--extra']],
    ['check-electron-write.js',['--replace-with-cross-app-fixtures']],
    ['check-electron-write.js',['--rehearse','--rehearse']],
    ['check-electron-write.js',['--authorized-paste-pair','--extra']],
    ['check-electron-write.js',['--rehearse-paste','--authorized-paste-pair']],
    ['check-electron-write.js',['--authorized-png-only','--authorized-paste-pair']],
    ['check-electron-write.js',['--rehearse-png-only','--authorized-png-only']],
    ['check-text-receipt.js',[]],
    ['check-text-receipt.js',['--authorized-text-only','--extra']],
    ['check-text-receipt.js',['--rehearse','--authorized-text-only']],
    ['check-codex-period.js',['--codex-live']],
    ['check-codex-period.js',['--cross-reset','--codex-live']],
    ['check-private-board.js',['--replace-with-local-fixtures']],
    ['check-private-board.js',['--focus-test-windows','--other']],
    ['check-private-board.js',['--focus-checkmark','--authorized-png-only']],
    ['check-shortcut-presets.js',[]],
    ['check-shortcut-presets.js',['--temporary-f19']],
    ['check-shortcut-presets.js',['--temporary-presets','--extra']],
    ['check-shortcut-delivery.js',[]],
    ['check-shortcut-delivery.js',['--temporary-presets']],
    ['check-shortcut-delivery.js',['--press-option-once','--extra']],
    ['check-shortcut-conflict.js',[]],
    ['check-shortcut-conflict.js',['--temporary-f19','extra']]
  ]){
    const r=spawnSync(process.execPath,[path.join(project,'scripts',script),...args],
      {env:{...ctx.env,CODEX_SANDBOX:'seatbelt'},cwd:ctx.home,encoding:'utf8',timeout:3000});
    assert.equal(r.status,1);
    assert.equal(r.stdout,'');
    if (script==='check-electron-write.js') assert.match(r.stderr,/未执行/);
  }
  const nativeSource=fs.readFileSync(path.join(project,'tests/private-board.m'),'utf8');
  assert.doesNotMatch(nativeSource,/generalPasteboard|NSPasteboardNameGeneral|findPasteboard/);
  assert.match(nativeSource,/NSPasteboardContentsCurrentHostOnly/);
  // 接收控件只读传入的具名板。禁止向前台发粘贴命令或用程序插入冒充导入。
  assert.match(nativeSource,/readSelectionFromPasteboard:board\]/);
  assert.match(nativeSource,/readSelectionFromPasteboard:board type:type\]/);
  assert.doesNotMatch(nativeSource,/\bpaste:|pasteAsPlainText:|pasteAsRichText:|sendAction:|insertText:|makeKeyAndOrderFront:|orderFront:|CGEventPost/);
  assert.match(nativeSource,/drawGlyphsForGlyphRange:glyphs/);
  const focusSource=fs.readFileSync(path.join(project,'tests/focus-peer.m'),'utf8');
  assert.doesNotMatch(focusSource,/generalPasteboard|NSPasteboardNameGeneral|findPasteboard|\bpaste:|sendAction:|CGEventPost/);
  assert.match(focusSource,/!peer\.left \|\| !peer\.focused/);
  assert.match(nativeSource,/!window\.isKeyWindow \|\| !NSApp\.active/);
  assert.match(nativeSource,/window\.firstResponder == view/);
  assert.match(nativeSource,/view\.textStorage == document\.storage/);
  assert.match(nativeSource,/!selected\(view, target\)/);
  assert.match(nativeSource,/preservedImage\(document\) && focusedDocument\(window, document\)/);
  assert.match(focusSource,/text-document-ok/);
  assert.match(nativeSource,/board\.changeCount != before \+ 1/);
  const trial=fs.readFileSync(path.join(project,'scripts/check-shortcut-presets.js'),'utf8');
  assert.doesNotMatch(trial,/registerAll|unregisterAll|sendInputEvent|\.clipboard\b|\.readText\(/);
  const probe=path.join(project,'tests/private-board.js');
  const r=spawnSync(process.execPath,['-e',
    'require("node:assert/strict").throws(()=>require(process.argv[1]).createPrivateBoard(),/private-board-unavailable/)',probe],
    {env:ctx.env,cwd:ctx.home,encoding:'utf8',timeout:3000});
  assert.equal(r.status,0);
  assert.deepEqual(fs.readdirSync(ctx.support),[]);
});

test('四个许可组合只转到两个绝对路径，清空宿主选项、搜索路径和已移除的远程标记',native,()=>{
  const {app,file,ctx,compile} = fixture();
  compile();
  for (const kind of ['hook','snapshot']) for (const id of kind==='hook'?['codex']:['codex','aihubmix','provider']) {
    const result = invoke(file,ctx,[kind,id],'{}',{NODE_OPTIONS:'synthetic',NODE_PATH:'synthetic',
      NODE_V8_COVERAGE:'synthetic',FAKE_UNKNOWN:'1',PATH:'/synthetic',ELECTRON_RUN_AS_NODE:'0',CLAUDE_CODE_REMOTE:'true'});
    assert.equal(result.status,37,result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'),[file,'--no-global-search-paths','--no-addons',
      path.join(app,'main',kind==='hook'?'usage-hook.js':'usage-input.js'),id,'1']);
  }
  assert.deepEqual(fs.readdirSync(ctx.support),[]);
});

test('框架禁用、无主目录、透传参数、脚本变更及链接在进入运行时前拒绝',native,()=>{
  const {ctx,inputs,file,compile} = fixture();
  compile();
  const launch = ['snapshot','codex'];
  const blocked = (args=launch,env={}) => {
    const r=invoke(file,ctx,args,'EXCLUDED',env);
    assert.equal(r.status,2);
    assert.equal(r.stdout,'');
    assert.doesNotMatch(r.stderr,/EXCLUDED/);
  };
  for(const args of [[],['hook'],['hook','other'],['hook','codex','--inspect'],['-e','claude'],['snapshot','../']]) blocked(args);
  for (const id of ['claude','claude-api','claude-auto']) {
    blocked(['snapshot',id]);
    blocked(['hook',id]);
  }
  blocked(['hook','provider']);
  blocked(['hook','aihubmix']);
  for(const env of [{FAKE_DISABLED:'1'},{HOME:''},{HOME:'/'},{HOME:'relative'}]) blocked(launch,env);
  for (const input of inputs) {
    const original = fs.readFileSync(input);
    fs.writeFileSync(input,Buffer.alloc(original.length,65));
    blocked();
    fs.writeFileSync(input,original);
    const other = input+'.saved';
    fs.renameSync(input,other);
    blocked();
    fs.symlinkSync(other,input);
    blocked();
    fs.renameSync(input,input+'.link');
    fs.renameSync(other,input);
  }
});

test('受限命令环境只做静态核对，拦截新包构建、实际启动和未隔离的验证进程',()=>{
  const {ctx} = fixture();
  for(const [script,args] of [['scripts/mac-preview.js',['--staging-usage']],['scripts/check-staging.js',['--run','--usage']],
    ['scripts/check-staging-ui.js',[]],['tests/packaged-usage.js',[]]]) {
    const proc=spawnSync(process.execPath,[path.join(project,script),...args],{
      env:{...ctx.env,HOME:ctx.support,CODEX_SANDBOX:'seatbelt'},cwd:ctx.home,encoding:'utf8',timeout:3000});
    assert.equal(proc.status,1,script);
    assert.equal(proc.stdout,'');
    assert.match(proc.stderr,/受限环境|macOS arm64|AssertionError/);
  }
  assert.deepEqual(fs.readdirSync(ctx.support),[]);
});
