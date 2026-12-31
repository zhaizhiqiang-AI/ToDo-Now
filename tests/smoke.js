'use strict';
// 只驱动本应用的隐藏窗口，只截取该窗口自己的渲染结果。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');

module.exports = async ({ app, win, profile, faults, fixture, revealTool }) => {
  const wc = win.webContents;
  const run = script => wc.executeJavaScript(script, true);
  async function until(script, message, timeout = 4000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await run(script)) return;
      await sleep(50);
    }
    throw Error(message + ' ' + JSON.stringify(faults));
  }
  const read = (selector, key = 'textContent') => run('document.querySelector(' + JSON.stringify(selector) + ').' + key);
  const click = async selector => {
    const hit = await run('(() => {const el = document.querySelector(' + JSON.stringify(selector) + ');' +
      'const b = el.getBoundingClientRect(); if (!el.contains(document.elementFromPoint(b.x+b.width/2, b.y+b.height/2))) return false;' +
      'el.click(); return true;})()');
    assert.equal(hit, true, '无法点按 ' + selector);
  };
  async function pressCopy(selector) {
    const point=await run('(()=>{const b=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();'+
      'return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()');
    for (const type of ['mouseDown','mouseUp']) wc.sendInputEvent({...point,type,button:'left',clickCount:1});
  }
  async function waitMode(target) {
    for (let i = 0; i < 50; i++) {
      if (await read('#island', 'dataset.mode') === target) { await sleep(350); return; }
      await sleep(40);
    }
    throw Error('未进入 ' + target + '：' + JSON.stringify(faults));
  }
  async function snapshot(name) {
    // 隐藏窗口偶尔会在首次截图时才合成切页动画。核对页面与选中项，再等导航过渡结束。
    if (await read('#island', 'dataset.mode') === 'peek') {
      const tabs = await run('Array.from(document.querySelectorAll("nav [aria-pressed=true]"), el => el.dataset.tab)');
      const pages = await run('Array.from(document.querySelectorAll(".page:not([hidden])"), el => el.id)');
      assert.equal(tabs.length, 1, name + ' 必须恰有一个选中页签');
      assert.deepEqual(tabs, pages, name + ' 页签与当前页面不一致');
      await until('document.querySelector("nav").getAnimations({subtree:true}).length === 0', name + ' 导航切换未结束');
    }
    await sleep(270);
    const image = await wc.capturePage();
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(profile, name + '.png'), image.toPNG(), { flag: 'wx' });
  }
  assert.equal(app.getName(), 'ToDo Now');
  assert.equal(await run('document.title'), 'ToDo Now');
  assert.equal(app.getAppPath(), path.resolve(__dirname, '..'));
  // 从已启动的主进程取证，避免只验证启动器打印的来源。同版本的兼容路径仍可测试。
  const meta = require('../package.json');
  assert.equal(app.isPackaged, meta.todoNowPreview === true);
  const expected = app.isPackaged ? {
    executable: path.resolve(process.resourcesPath, '../MacOS/ToDo Now'),
    source: 'packaged', version: meta.runtimeVersion
  } : require('../main/electron-runtime').resolveElectron(app.getAppPath());
  const actual = fs.realpathSync(process.execPath);
  assert.equal(actual, expected.executable, '实际 Electron 路径与项目解析结果不一致');
  assert.equal(process.versions.electron, expected.version, '实际 Electron 版本与项目声明不一致');
  console.log('PASS 实际 Electron', process.versions.electron, process.arch, expected.source, actual);
  if (app.isPackaged) {
    assert.equal(process.arch,'arm64');
    assert.equal(app.getVersion(),meta.version);
    assert.equal(app.getAppPath(),path.join(process.resourcesPath,'app'));
    assert.equal(path.dirname(profile),path.resolve(process.resourcesPath,'../../../.todo-now'));
    assert.equal(fs.existsSync(path.join(app.getAppPath(),'main/electron-runtime.js')),false);
    assert.equal(fs.existsSync(path.join(app.getAppPath(),'.runtime')),false);
    assert.equal(fs.existsSync(path.join(process.resourcesPath,'default_app.asar')),false);
    assert.equal(process.defaultApp,undefined);
  } else assert.equal(path.dirname(profile), path.join(app.getAppPath(), '.runtime'));
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),profile);
  assert.equal(app.getPath('temp'),path.join(profile,'tmp'));
  for (const key of ['disable-background-networking','disable-component-update','disable-http-cache']) {
    assert.ok(app.commandLine.hasSwitch(key));
  }
  assert.equal(app.getPath('appData'), profile);
  assert.equal(app.getPath('crashDumps'), profile);
  assert.equal(app.getPath('logs'), path.join(profile, 'logs'));
  console.log('PASS ToDo Now 名称、窗口标题、应用根目录和运行路径', app.getAppPath());
  assert.equal(win.isVisible(), false);
  assert.equal(app.getPath('userData'), profile);
  assert.equal(app.getPath('sessionData'), profile);
  assert.equal(wc.session.getStoragePath(), null);
  assert.equal(await run('typeof require'), 'undefined');
  assert.deepEqual(await run('Object.keys(window.islandAPI).sort()'),
    ['copy','discardCapture','mode','onBalanceReceipt','onBlur','onCapture','onClipShortcut','onConcealClips','onControlState','onHover','onLayout',
      'onShowTool','onUsageChanged','onWake','openPlayer','quit','stopCapture','stopControl','stopUsageFeeds','syncEars','usage','usageSetup']);
  assert.equal(await run('window.islandAPI.syncEars.length'),0);
  assert.equal(await run('window.islandAPI.syncEars(true, false)'),undefined);
  assert.equal(await run('document.querySelectorAll("[data-feed]").length'),1);
  assert.equal(await run('typeof window.islandAPI.onBalanceReceipt'),'function');
  assert.equal(await run('typeof window.islandAPI.accountConfirm'),'undefined');
  assert.equal(await run('window.islandAPI.usage().then(v=>Object.hasOwn(v,"link"))'),false);
  assert.equal(await run('window.islandAPI.usageSetup()'),null);
  assert.equal(await run('window.islandAPI.mode("bad")'), false);
  assert.equal(await run('window.islandAPI.openPlayer("apple")'), 'blocked');
  assert.equal(await run('window.islandAPI.copy("outside clips")'), false);
  assert.deepEqual(fixture.copies, []);
  assert.deepEqual(fixture.launches, []);
  await waitMode('peek');
  assert.deepEqual(faults, []);
  const expanded = win.getBounds();
  assert.equal(await read('#ear-codex .ear-value'), '—');
  assert.match(await read('#source-state'), /未接入/);
  const updatedAt = Date.now();
  const primary = { used_percent: 81, window_minutes: 300, resets_at: updatedAt + 600000 };
  fs.writeFileSync(path.join(profile, 'usage.json'), JSON.stringify({ updatedAt,
    codex: { primary, secondary: { ...primary, used_percent: 30, window_minutes: 10080 } }
  }), { flag: 'wx' });
  await click('#fold');
  await waitMode('live');
  await sleep(1800);
  await waitMode('alert');
  assert.match(await read('#island-alert span'), /Codex.*19%/);
  wc.send('todo-now:hover', true);
  await sleep(4350);
  assert.equal(await read('#island', 'dataset.mode'), 'alert');
  wc.send('todo-now:hover', false);
  await click('#island-alert');
  await waitMode('peek');
  assert.equal(await read('#ear-codex .ear-value'), '19%');
  assert.equal(await read('#ear-balance','hidden'),true);
  const { publish } = require('../main/usage-input');
  publish(profile, 'codex', { updatedAt: Date.now(), context: 17, rate_limits: {
    primary: { ...primary, used_percent: 43 },
    secondary: { ...primary, used_percent: 30, window_minutes: 10080 }
  } });
  await until('document.querySelector("#ear-codex .ear-value").textContent === "57%"', '独立来源未刷新');
  assert.equal(await read('#meters','childElementCount'),1);
  await snapshot('local-quota');
  await click('#source-state');
  assert.match(await read('#source-list'),/Codexusage-codex\.json采样 .*有效至/);
  await click('#source-refresh');
  await until('document.querySelector("#source-last").textContent.includes("检查")', '来源详情没有刷新');
  await snapshot('source-details');
  await click('#source-back');
  await click('#alert-config');
  await click('[data-service="codex"] button:nth-child(3)');
  assert.equal(await read('[data-service="codex"] button:nth-child(3)', 'ariaPressed'), 'true');
  await snapshot('thresholds');
  await click('#alert-config');
  publish(profile, 'codex', { updatedAt: Date.now(), context_tokens: 128000, context_window: 400000, estimated: 1, taskState: 3 });
  await until('document.querySelector(".task-state")?.textContent === "任务已完成"', '任务状态未显示');
  assert.equal(await read('#ear-codex .ear-value'), '—');
  assert.match(await read('.quota-card'), /上下文已用 约 32%.*尚未接入/);
  assert.equal(await read('#toast','hidden'), true);
  await snapshot('context-only');
  // 本地快照立即刷新，重置点短于一次轮询，不应等到下一轮才撤下提示。
  await click('#source');
  const resetSoon = Date.now() + 1500;
  publish(profile, 'codex', { updatedAt: Date.now(), rate_limits: {
    primary: { used_percent: 100, resets_at: resetSoon, window_minutes: 300 }
  } });
  await click('#source');
  await until('!document.querySelector("#toast").hidden && document.querySelector("#toast").textContent.includes("已用尽")', '明确耗尽未提醒');
  assert.equal(await read('#ear-codex .ear-value'), '0%');
  await until('document.querySelector("#toast").hidden && document.querySelector("#ear-codex .ear-value").textContent === "—"', '重置后提醒未撤下', 2250);
  assert.match(await read('.quota-card'), /待更新/);
  console.log('PASS 仅有上下文计数的投影，轮询间隔内额度重置后撤下旧值和提醒');
  await click('#source');
  assert.equal(await read('#ear-codex .ear-value'), '64%');
  assert.equal(await run('document.querySelectorAll(".quota-row").length'), 2);
  assert.equal(await read('.used'), '已用 36%');
  await snapshot('quota');
  await click('#scenarios button:nth-child(2)');
  assert.match(await read('#toast'), /仅剩 7%/);
  await click('#scenarios button:nth-child(3)');
  assert.match(await read('#toast'), /用尽/);
  await snapshot('alert');
  await click('#toast');
  await click('#scenarios button:nth-child(3)');
  assert.equal(await read('#toast','hidden'), true);
  await click('#scenarios button:nth-child(4)');
  assert.match(await read('#meters'), /待更新/);
  assert.equal(await read('#meters','childElementCount'),1);
  await snapshot('unknown');
  await click('#scenarios button:first-child');
  console.log('PASS 独立目录、内存会话、IPC 限制、额度场景与提醒去重');
  await click('[data-tab="clip"]');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 0);
  await run(`const concealed = new DataTransfer();
    concealed.setData("text/plain", "synthetic");
    concealed.setData("org.nspasteboard.ConcealedType", "1");
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData:concealed, cancelable:true }));`);
  assert.match(await read('#toast'), /已跳过受保护内容/);
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 0);
  await click('#toast');
  await run(`const fixturePaste = new DataTransfer();
    fixturePaste.setData('text/plain', 'Fixture 123');
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: fixturePaste, cancelable: true }));`);
  assert.equal(await read('.take span'), 'Fixture 123');
  await click('#add');
  await click('#add');
  const navigate = key => run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:'+JSON.stringify(key)+',bubbles:true}))');
  await run('document.querySelector("#entry").focus()');
  await navigate('ArrowDown');
  await navigate('ArrowDown');
  const selectedRow=await run('document.activeElement.closest(".clip-item").dataset.id');
  const originalRows=await run('Array.from(document.querySelectorAll(".clip-item"),r=>r.dataset.id)');
  assert.equal(selectedRow,originalRows[1]);
  await navigate(' ');
  await navigate('Escape');
  assert.deepEqual(await run('Array.from(document.querySelectorAll(".clip-item"),r=>r.dataset.id)'),originalRows);
  assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
  assert.equal(await run('document.activeElement.closest(".clip-item").dataset.id'),selectedRow);
  assert.equal(fixture.copies.length,0);
  await run('const noMatch=document.querySelector("#entry");noMatch.value="missing-fixture-abcdef";noMatch.dispatchEvent(new Event("input"));'+
    'noMatch.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",metaKey:true,bubbles:true}))');
  assert.match(await read('#buffer'),/没有匹配条目/);
  assert.equal(fixture.copies.length,0);
  await run('const input=document.querySelector("#entry"); input.value="fixture"; input.dispatchEvent(new Event("input"))');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 1);
  assert.equal(await run('window.islandAPI.copy("scripted")'),false);
  await click('.clip-item .copy');
  await sleep(90);
  assert.equal(fixture.copies.length,0);
  fixture.adapters.failCopy = true;
  await pressCopy('.clip-item .copy');
  await until('document.querySelector("#buffer").textContent.includes("复制失败")', '失败未反馈');
  assert.equal(await read('#island', 'dataset.mode'), 'peek');
  assert.equal(await read('.take span'), 'Fixture 123');
  fixture.adapters.failCopy = false;
  await run('input.focus()');
  await navigate('ArrowDown');
  await navigate(' ');
  await navigate('Escape');
  assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
  await navigate('Enter');
  assert.equal(fixture.copies.length,0);
  for(const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Enter'});
  await until('document.querySelector("#buffer").textContent.includes("已复制")','选中项回车未成功复制到替身');
  await waitMode('live');
  assert.equal(fixture.copies.length,1);
  console.log('PASS 键盘预览不重排、Esc 恢复选中、无匹配不写、回车只复制一次到替身');
  assert.equal(fixture.copies[0].type, 'text/plain');
  assert.equal(fixture.copies[0].bytes.toString(), 'Fixture 123');
  assert.equal(await run('window.islandAPI.copy("hidden")'), false);
  revealTool('quota');
  await waitMode('peek');
  assert.equal(await read('#quota', 'hidden'), false);
  await click('#fold');
  await waitMode('live');
  assert.match(path.basename(profile), /^check-[a-zA-Z0-9]{6}$/);
  // 共享本次临时目录并由第二个 Electron 进程实际争用锁。子进程不能打开普通预览。
  await promisify(execFile)(process.execPath, [
    '--user-data-dir=' + profile, '--disable-background-networking', '--disable-component-update',
    ...(app.isPackaged ? [] : [app.getAppPath()]), '--check-handoff', '--clip'
  ], {
    timeout: 8000, cwd: app.getAppPath(),
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME:profile, TMPDIR: path.join(profile, 'tmp') + '/' }
  });
  await waitMode('peek');
  assert.equal(await read('#clip', 'hidden'), false);
  assert.equal(await run('document.activeElement.id'), 'entry');
  assert.equal(await read('#entry', 'value'), 'fixture');
  assert.equal(await read('.take span'), 'Fixture 123');
  assert.equal(win.isVisible(), false);
  console.log('PASS 第二个 Electron 进程通过同一隔离目录的实例锁转交 --clip，保留当前筛选和历史');
  await run('input.value=""; input.dispatchEvent(new Event("input"))');
  await snapshot('clip');
  await click('.clip-item [aria-label="收藏"]');
  await click('.clip-item [aria-label="收藏"]');
  await click('#starred');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 2);
  await click('.take');
  assert.match(await read('#buffer'), /已暂存/);
  assert.equal(await read('#clip-content'), 'Fixture 123');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape" }))');
  assert.equal(await read('#clip-preview', 'hidden'), true);
  assert.equal(await read('#clip-content'), '');
  assert.equal(await read('#island', 'dataset.mode'), 'peek');
  await click('[aria-label="移除"]');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 1);
  await click('#undo-clip');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 2);
  await click('[aria-label="移除"]');
  await click('#add');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 3);
  await click('#clear-clips');
  await click('#clear-clips');
  assert.equal(await run('document.querySelectorAll(".clip-item").length'), 1);
  await run('input.value="保存测试"; undefined');
  await click('#save');
  assert.equal(await read('.take span'), '保存测试');
  await run('input.value="https://example.invalid/help"; undefined');
  await click('#save');
  assert.equal(await read('.clip-item', 'dataset.kind'), 'link');
  await click('.take');
  assert.equal(await read('#clip-content'), 'https://example.invalid/help');
  assert.equal(await run('document.querySelectorAll("#clip-content a").length'), 0);
  await click('#back-to-clips');
  await run(`const testCanvas=document.createElement("canvas");
    testCanvas.width=32;testCanvas.height=24;
    const ctx=testCanvas.getContext("2d");
    ctx.fillStyle="#73ebc2";ctx.fillRect(0,0,32,24);
    const pngPaste=new DataTransfer();
    new Promise(resolve => testCanvas.toBlob(bytes => {
      pngPaste.items.add(new File([bytes], "test.png", { type:"image/png" }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData:pngPaste, cancelable:true }));
      resolve(true);
    }, "image/png"))`);
  await until('document.querySelector(".thumbnail")?.naturalWidth === 32', 'PNG 缩略图未就绪');
  await click('.clip-item [aria-label="收藏"]');
  await run('document.dispatchEvent(new ClipboardEvent("paste", { clipboardData:pngPaste, cancelable:true }))');
  await sleep(150);
  assert.equal(await run('document.querySelectorAll("[data-kind=image]").length'), 1);
  assert.equal(await read('.clip-item [aria-pressed]', 'ariaPressed'), 'true');
  await snapshot('clip-image');
  await click('#clip-filter');
  await click('#clip-filter');
  assert.equal(await read('.clip-item', 'dataset.kind'), 'link');
  await click('#clip-filter');
  assert.equal(await read('.clip-item', 'dataset.kind'), 'image');
  await run('input.dispatchEvent(new KeyboardEvent("keydown",{ key:"ArrowDown",bubbles:true }))');
  assert.equal(await run('document.activeElement.classList.contains("copy")'), true);
  await run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{ key:" ",bubbles:true }))');
  await until('document.querySelector("#clip-content canvas")?.height === 24', '图片预览未就绪');
  assert.equal(await read('#preview-kind'), '图片 · 32 × 24');
  await snapshot('clip-preview');
  await click('#copy-preview');
  await sleep(90);
  assert.equal(fixture.copies.length,1);
  await pressCopy('#copy-preview');
  await waitMode('live');
  assert.equal(await read('#clip-content', 'childElementCount'), 0);
  assert.equal(fixture.copies[1].type, 'image/png');
  assert.equal(fixture.copies[1].bytes.readUInt32BE(16), 32);
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "V", metaKey: true, shiftKey: true }))');
  await waitMode('peek');
  assert.equal(await read('#clip', 'hidden'), false);
  await click('[data-tab="music"]');
  assert.equal(await read('[data-tab="music"]', 'ariaPressed'), 'true');
  assert.equal(await read('#music', 'hidden'), false);
  assert.equal(await read('#play', 'disabled'), true);
  assert.equal(await run('window.islandAPI.openPlayer("apple")'), 'blocked');
  assert.equal(await run('window.islandAPI.copy("outside clips")'), false);
  await snapshot('music-empty');
  await click('#launcher');
  assert.equal(await run('window.islandAPI.openPlayer("../bad")'), 'invalid');
  await snapshot('music-launchers');
  await click('[data-player="spotify"]');
  await until('document.querySelector("#launch-result").textContent.includes("未在常用位置")', '未安装反馈');
  assert.deepEqual(fixture.launches, []);
  await click('[data-player="apple"]');
  await until('document.querySelector("#launch-result").textContent.includes("已请求打开")', '请求反馈');
  assert.deepEqual(fixture.launches, ['/System/Applications/Music.app']);
  assert.equal(await run('document.querySelectorAll("[data-player]").length'), 7);
  await click('#set-common');
  await click('[data-player="apple"]');
  assert.equal(fixture.launches.length, 1);
  assert.match(await read('#launch-result'), /本次常用/);
  await click('#launcher');
  assert.equal(await read('#quick-player'), '打开 Apple Music');
  await click('#quick-player');
  await until('document.querySelector("#launch-result").textContent.includes("已请求打开")', '常用播放器请求未传递');
  assert.deepEqual(fixture.launches, ['/System/Applications/Music.app','/System/Applications/Music.app']);
  await click('#set-common');
  await click('[data-player="apple"]');
  assert.match(await read('#launch-result'), /已取消/);
  assert.equal(fixture.launches.length, 2);
  await click('[data-player="kuwo"]');
  await until('document.querySelector("#launch-result").textContent.includes("未在常用位置")', '酷我缺失反馈');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape" }))');
  assert.equal(await read('#launchers', 'hidden'), true);
  assert.equal(await read('#island', 'dataset.mode'), 'peek');
  console.log('PASS 文字与 PNG 写入替身、链接筛选、撤销、快捷键、播放器唤起替身');
  // 测试只用内存中的全零 PCM，禁止打开系统文件选择器或真实音频输出。
  await run(`
    const NativeAudio = window.AudioContext;
    window.AudioContext = class extends NativeAudio {
      constructor() { super({ sinkId: { type: 'none' } }); }
    };
    function wavFixture(name, seconds) {
      const size = 16000 * seconds;
      const bytes = new ArrayBuffer(44 + size), data = new DataView(bytes);
      function tag(offset, s) {
        for (let i = 0; i < s.length; i++) data.setUint8(offset + i, s.charCodeAt(i));
      }
      tag(0,'RIFF'); data.setUint32(4, 36 + size, true); tag(8,'WAVEfmt ');
      data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
      data.setUint32(24, 8000, true); data.setUint32(28, 16000, true);
      data.setUint16(32, 2, true); data.setUint16(34, 16, true);
      tag(36, 'data'); data.setUint32(40, size, true);
      return new File([bytes], name, { type: 'audio/wav' });
    }
    const audioInput = document.querySelector('#audio-files');
    const playlist = new DataTransfer();
    playlist.items.add(wavFixture('合成静音片段 01.wav', 8));
    playlist.items.add(wavFixture('合成静音片段 02.wav', 5));
    audioInput.files = playlist.files;
    audioInput.dispatchEvent(new Event('change'));
  `);
  assert.equal(await read('#track-title'), '合成静音片段 01');
  await click('#play');
  await until('document.querySelector("#artist").textContent === "本地播放中"', '未能解码播放');
  await until('document.querySelector("#elapsed").textContent !== "00:00"', '音频时钟未前进');
  await snapshot('local-music');
  await click('[data-tab="focus"]');
  await run('const mediaKey = key => document.dispatchEvent(new KeyboardEvent("keydown", { metaKey:true, shiftKey:true, key })); mediaKey("K")');
  assert.equal(await read('#artist'), '已暂停');
  await run('mediaKey("L")');
  assert.equal(await read('#track-title'), '合成静音片段 02');
  await run('mediaKey("J"); mediaKey("K")');
  await until('document.querySelector("#artist").textContent === "本地播放中"', '跨页恢复本地播放失败');
  assert.equal(await read('#focus', 'hidden'), false);
  await run('mediaKey("K")');
  assert.equal(await read('#artist'), '已暂停');
  await click('[data-tab="music"]');
  await run('const seek=document.querySelector("#seek"); seek.value=875; seek.dispatchEvent(new Event("change"))');
  assert.equal(await read('#elapsed'), '00:07');
  await click('#play');
  await until('document.querySelector("#track-title").textContent === "合成静音片段 02"', '未自动切歌');
  await click('#prev');
  assert.equal(await read('#track-title'), '合成静音片段 01');
  await click('#next');
  assert.equal(await read('#track-title'), '合成静音片段 02');
  await click('#clear-audio');
  assert.equal(await read('#play', 'disabled'), true);
  await click('#music-demo');
  await run('mediaKey("K"); mediaKey("L")');
  assert.equal(await read('#track-title'), '暮色轨道');
  assert.equal(await read('#player','classList.contains("playing")'), false);
  await click('#play');
  await click('#next');
  assert.equal(await read('#track-title'), '潮汐回声');
  await snapshot('music');
  await click('#prev');
  await click('#play');
  assert.equal(await read('#player','classList.contains("playing")'), false);
  console.log('PASS 合成粘贴、复制替身、保留收藏、Web Audio 静音解码与队列切换、演示切换');
  await click('[data-tab="focus"]');
  await snapshot('focus');
  await run('document.querySelector("#minutes").value="61"');
  await click('#apply-time');
  assert.equal(await read('#digits'), '25:00');
  await click('#toast');
  await run('document.querySelector("#minutes").value="0:10"');
  await click('#apply-time');
  assert.equal(await read('#digits'), '00:10');
  assert.equal(await read('[data-time="10"]','ariaPressed'),'false');
  assert.doesNotMatch(await read('#rounds'), /试跑/);
  await run('document.querySelector("#minutes").value="25：35"');
  await click('#apply-time');
  assert.equal(await read('#digits'), '25:35');
  await click('#toggle');
  assert.match(await read('#end-time'), /[0-9]{2}:[0-9]{2}:[0-9]{2} 结束/);
  await snapshot('focus-seconds');
  await click('#reset');
  assert.equal(await read('#digits'), '25:35');
  await run('document.querySelector("#minutes").value="42"');
  await click('#apply-time');
  assert.equal(await read('#digits'), '42:00');
  await click('#toggle');
  assert.match(await read('#end-time'), /[0-9]{2}:[0-9]{2} 结束/);
  assert.equal(await read('#minutes','disabled'), true);
  await snapshot('focus-custom');
  await click('#reset');
  assert.equal(await read('#digits'), '42:00');
  await click('[data-time="1500"]');
  await click('#rest');
  assert.equal(await read('#phase'), '休息中');
  await click('#toggle');
  await click('#rest');
  assert.equal(await read('#digits'), '25:00');
  await click('[data-time="10"]');
  await click('#toggle');
  await sleep(1270);
  await click('#toggle');
  assert.equal(await read('#digits'), '00:09');
  await click('#toggle');
  await click('#fold');
  await waitMode('live');
  assert.ok(win.getBounds().height < expanded.height);
  assert.equal(await read('#island', 'dataset.timing'), 'running');
  assert.equal(await run('getComputedStyle(document.querySelector(".progress-edge")).opacity'), '1');
  await snapshot('live');
  wc.send('todo-now:hover', true);
  await sleep(40);
  wc.send('todo-now:hover', false);
  await sleep(220);
  assert.equal(await read('#island','dataset.mode'), 'live');
  wc.send('todo-now:hover', true);
  await waitMode('peek');
  assert.deepEqual(win.getBounds(), expanded);
  wc.send('todo-now:hover', false);
  await waitMode('live');
  console.log('PASS 真实窗口尺寸切换、模拟悬停与移出，等待计时结束');
  await sleep(5500);
  await waitMode('alert');
  await snapshot('timer-done');
  await click('#island-alert');
  await waitMode('peek');
  assert.equal(await read('#phase'), '专注完成');
  await click('#reset');
  assert.equal(await read('#digits'), '00:10');
  assert.match(await read('#rounds'), /完成 0 轮/);
  await click('[data-time="900"]');
  await click('#toggle');
  // 只推进隐藏页面内的时钟，不改系统时间。
  await run('const originalNow = Date.now; Date.now = () => originalNow() + 901000; undefined');
  fixture.power.emit('resume');
  fixture.power.emit('unlock-screen');
  await sleep(600);
  assert.match(await read('#rounds'), /完成 1 轮/);
  await click('#toast');
  await click('#rest');
  await run('Date.now = () => originalNow() + 1202000; undefined');
  await sleep(600);
  assert.equal(await read('#phase'), '休息结束');
  assert.match(await read('#rounds'), /完成 1 轮/);
  await run('Date.now = originalNow; undefined');
  await click('#toggle');
  assert.equal(await read('#digits'), '15:00');
  await click('#reset');
  await click('#auto-rest');
  await click('#toggle');
  await run('Date.now = () => originalNow() + 901000; undefined');
  await until('document.querySelector("#phase").textContent === "休息中"', '未自动开始休息');
  assert.match(await read('#rounds'), /完成 2 轮/);
  assert.match(await read('#digits'), /^04:5/);
  await snapshot('auto-rest');
  await click('#reset');
  await run('Date.now = originalNow; undefined');
  // 折叠时先到的计时提醒仍可点击，随后转交同一周期的额度耗尽提醒。
  await click('[data-tab="quota"]');
  await click('#source');
  await until('document.querySelector("#ear-codex .ear-value").textContent === "—" && document.querySelector("#source").textContent === "查看模拟"', '未恢复本地');
  await click('[data-tab="focus"]');
  await click('#auto-rest');
  await click('[data-time="300"]');
  await click('#toggle');
  await click('#fold');
  await waitMode('live');
  await run('Date.now = () => originalNow() + 301000; undefined');
  await waitMode('alert');
  publish(profile, 'codex', { updatedAt: Date.now(), rate_limits: {
    primary: { used_percent: 100, resets_at: primary.resets_at },
    secondary: { used_percent: 30, resets_at: primary.resets_at }
  } });
  await until('document.querySelector("#ear-codex .ear-value").textContent === "0%"', '未刷新耗尽额度');
  assert.match(await read('#island-alert span'), /专注完成/);
  await click('#island-alert');
  await waitMode('peek');
  assert.match(await read('#toast'), /Codex.*已用尽/);
  assert.equal(await read('#toast', 'hidden'), false);
  assert.equal(await read('#focus', 'hidden'), false);
  await run('Date.now = originalNow; undefined');
  console.log('PASS 自动休息、并发提醒先后顺序、Codex 快照与计时提醒');
  await click('#toast');
  // 反向时序。用已有 IPC 刷新合成快照，只推进隐藏页面的时间，避免额外等待自然轮询。
  for (const scene of ['folded','expanded','expired']) {
    const folded = scene === 'folded';
    const notice = folded ? '#island-alert' : '#toast';
    await click('#toggle');
    if (folded) {
      await click('#fold');
      await waitMode('live');
    }
    const reset = Date.now() + (scene === 'expired' ? 330000 : 600000);
    function sendQuota(used, secondary) {
      publish(profile, 'codex', { updatedAt: Date.now(), rate_limits: {
        primary: { used_percent: used, window_minutes: 300, resets_at: reset },
        secondary: { used_percent: secondary, window_minutes: 10080, resets_at: reset }
      } });
      wc.send('todo-now:usage-changed');
    }
    sendQuota(100, 30);
    if (folded) await waitMode('alert');
    else await until('!document.querySelector("#toast").hidden', '未显示先到的额度提醒');
    assert.match(await read(notice), /Codex.*已用尽/);
    await run('Date.now = () => originalNow() + 301000; undefined');
    fixture.power.emit('resume');
    await until('document.querySelector("' + notice + '").dataset.target === "focus"', '专注到点未优先显示');
    assert.match(await read(notice), /专注完成/);
    if (scene === 'expired') {
      await run('Date.now = () => originalNow() + 331000; undefined');
      wc.send('todo-now:usage-changed');
      await until('document.querySelector("#ear-codex .ear-value").textContent === "—"', '排队期间未撤下过期额度');
    }
    await click(notice);
    if (folded) await waitMode('peek');
    if (scene !== 'expired') {
      assert.equal(await read('#toast','hidden'), false);
      assert.match(await read('#toast'), /Codex.*已用尽/);
      await click('#toast');
    }
    assert.equal(await read('#toast','hidden'), true, '重复或过期的额度提示不应重放');
    // 改变另一个周期，确认同一耗尽事件经过下一次有效刷新也不会再提示。
    sendQuota(scene === 'expired' ? 40 : 100, 31);
    await run('Date.now = originalNow; undefined');
    wc.send('todo-now:usage-changed');
    await until('document.querySelector("#meters").textContent.includes("已用 31%")','未收到后续额度样本');
    assert.equal(await read('#toast','hidden'), true, '同一额度事件重复提示');
  }
  console.log('PASS 额度先到、专注后到，收起与展开时各恢复一次，排队中过期不重放');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "2", metaKey: true }))');
  assert.equal(await read('#clip', 'hidden'), false);
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  await waitMode('live');
  // 只向测试页发悬停消息，绝不读写系统光标。
  for (let i = 0; i < 10; i++) {
    wc.send('todo-now:hover', true);
    await until('document.querySelector("#island").classList.contains("is-open")', '无法重新展开');
    wc.send('todo-now:hover', false);
    if (i === 0) {
      await until('!document.querySelector("#island").classList.contains("is-open")', '未开始收起');
      wc.send('todo-now:hover', true);
      await sleep(380);
      assert.equal(await read('#island','dataset.mode'), 'peek');
      wc.send('todo-now:hover', false);
    }
    await until('document.querySelector("#island").dataset.mode === "live"', '连续收起失败');
  }
  console.log('PASS 连续十次悬停往返、收起中途折返、定制时长和结束时间');
  revealTool('clip');
  await waitMode('peek');
  wc.send('todo-now:hover', true);
  await run('input.focus(); input.value="合成草稿"; input.dispatchEvent(new Event("input"))');
  wc.send('todo-now:hover', false);
  await sleep(620);
  assert.equal(await read('#island', 'dataset.mode'), 'peek');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  assert.equal(await run('document.activeElement.id === "entry"'), false);
  assert.equal(await read('#island', 'dataset.mode'), 'peek');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  await waitMode('live');
  revealTool('clip');
  await waitMode('peek');
  assert.equal(await read('#entry','value'), '合成草稿');
  await run('input.value=""; input.dispatchEvent(new Event("input"))');
  console.log('PASS 编辑时移出不断开，Esc 先结束输入再收起，展开保留草稿');
  const { getIslandLayout } = require('../main/layout');
  const compact = getIslandLayout({
    bounds: { x: expanded.x, y: expanded.y, width: 384, height: 720 },
    workArea: { y: expanded.y + 33 }
  }, 'peek');
  win.setBounds(compact.bounds, false);
  wc.send('todo-now:layout', compact.metrics);
  await until('window.innerWidth === 360', '窄屏布局未生效');
  const fits = async name => {
    await sleep(200);
    const clipped = await run(`(() => {
      const box = document.querySelector('#island-peek');
      const nodes = box.querySelectorAll('header, nav, .page, .quota-card, .quota-row, .quota-row .used, .quota-row strong, .quota-row time, .preference, .timer, .controls, .clip-actions, footer, button');
      const failures = [];
      for (const el of [box, ...nodes]) {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        if (rect.left < -1 || rect.right > window.innerWidth + 1 || el.scrollWidth > el.clientWidth + 1 ||
            (el.tagName === 'BUTTON' && el.scrollHeight > el.clientHeight + 1) ||
            (el.matches('.quota-row .used, .quota-row strong, .quota-row time') && rect.height > 20)) {
          failures.push([el.id || el.className || el.tagName, Math.round(rect.right), el.scrollWidth, el.clientWidth]);
        }
      }
      return failures;
    })()`);
    assert.deepEqual(clipped, [], name + ' 控件越界 ' + JSON.stringify(clipped));
  };
  await fits('剪贴板');
  await click('#capture-toggle');
  await fits('自动采集说明');
  await click('#capture-toggle');
  await click('#shortcut-toggle');
  await fits('快捷键');
  await click('#shortcut-toggle');
  await click('[data-tab="music"]');
  await click('#music-demo');
  await fits('音乐');
  await click('#launcher');
  await fits('唤起播放器');
  await click('#set-common');
  await click('[data-player="apple"]');
  await click('#launcher');
  await fits('常用播放器');
  await click('[data-tab="focus"]');
  await fits('番茄钟');
  await snapshot('compact-focus');
  await click('[data-tab="quota"]');
  await fits('AI 额度');
  await snapshot('compact-quota');
  await click('#source-state');
  await fits('本地输入详情');
  await click('#source-back');
  await click('#alert-config');
  await fits('额度提醒');
  console.log('PASS 360 像素宽的隐藏窗口，四个工具页、常用播放器及五个二级面板均无横向溢出');
  assert.equal(win.isVisible(), false);
  assert.equal(fixture.board.checks, 0);
  assert.equal(fixture.board.reads, 0);
  assert.equal(fixture.bindings.size, 0);
  assert.deepEqual(faults, []);
  console.log('PASS 番茄钟暂停、继续、折叠完成提醒、点开、重置、Esc，未发现渲染错误');
  console.log('本次检查目录 ' + profile);
};
