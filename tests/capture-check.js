'use strict';
// 只向本次隐藏窗口发送本地输入事件。没有系统剪贴板、真实前台应用或桌面捕获。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { pngFixture } = require('./clipboard-fixtures');

module.exports = async ({ app, win, profile, faults, fixture, revealTool, capture }) => {
  const { board, adapters, copies, power, bindings } = fixture;
  const { ClipboardItem } = adapters;
  const wc = win.webContents;
  const run = script => wc.executeJavaScript(script, true);
  const read = (selector, prop = 'textContent') => run('document.querySelector(' + JSON.stringify(selector) + ').' + prop);
  const click = selector => read(selector, 'click()');
  const count = () => run('document.querySelectorAll(".clip-item").length');
  const text = value => { board.items = [new ClipboardItem({ 'text/plain': value })]; };
  const image = bytes => {
    board.items = [new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })];
  };
  const search = value => run(`(() => {
    const input = document.querySelector('#entry');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input'));
  })()`);
  async function until(check, message, ms = 2600) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await check()) return;
      await sleep(30);
    }
    throw Error(message + ' ' + JSON.stringify(faults));
  }
  async function snapshot(name) {
    await sleep(210);
    const image = await wc.capturePage();
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(profile, name + '.png'), image.toPNG(), { flag: 'wx' });
  }
  async function activate(selector) {
    const point = await run(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const b = el.getBoundingClientRect(), x = Math.round(b.x+b.width/2), y = Math.round(b.y+b.height/2);
      return el.contains(document.elementFromPoint(x,y)) ? { x, y } : null;
    })()`);
    assert.ok(point, selector);
    wc.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 });
    wc.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 });
  }
  async function start() {
    if (await read('#capture-guide', 'hidden')) await click('#capture-toggle');
    await activate('#capture-confirm');
    await until(() => capture.enabled, '未接到有效的开启操作');
  }
  const ready = () => until(async () => (await read('#buffer')).includes('仅记录新内容'), '未就绪');
  const stop = async () => {
    await click('#capture-toggle');
    await until(async () => !capture.enabled && await read('#capture-toggle', 'ariaPressed') === 'false', '未停止');
  };
  assert.equal(app.getPath('userData'), profile);
  assert.match(path.basename(profile), /^check-[A-Za-z0-9]{6}$/);
  assert.equal(require.cache[require.resolve('../main/system-actions')], undefined);
  assert.equal(win.isVisible(), false);
  assert.equal(wc.session.getStoragePath(), null);
  revealTool('clip');
  wc.send('todo-now:hover', true);
  await sleep(450);
  assert.equal(await read('#clip', 'hidden'), false);
  assert.equal(bindings.size, 0);
  await click('#shortcut-toggle');
  await click('[data-combo="shift"]');
  await sleep(150);
  assert.equal(bindings.size, 0);
  adapters.conflict = true;
  await activate('[data-combo="shift"]');
  await until(async () => (await read('#shortcut-result')).includes('占用'), '未提示快捷键冲突');
  assert.equal(bindings.size, 0);
  adapters.conflict = false;
  await activate('[data-combo="option"]');
  const hotkey = 'CommandOrControl+Alt+Shift+V';
  await until(() => bindings.has(hotkey), '未注册替身组合');
  await until(async () => (await read('#shortcut-result')).includes('待试按'), '注册后误报已收到按键');
  await snapshot('shortcut');
  await click('[data-tab="focus"]');
  await click('#fold');
  await until(async () => await read('#island', 'dataset.mode') === 'live', '未收起');
  bindings.get(hotkey)();
  await until(async () => await run('document.activeElement.id === "entry" && !document.querySelector("#clip").hidden'), '未唤起剪贴板');
  assert.match(await read('#shortcut-result'), /已收到按键/);
  assert.match(await read('#shortcut-toggle', 'title'), /已收到按键/);
  await sleep(350);
  assert.equal(capture.enabled, false);
  assert.equal(board.reads, 0);
  assert.equal(copies.length, 0);
  for (const [marker,value] of [
    ['public.file-url','合成文件名'], ['com.agilebits.synthetic','合成保护值'],
    ['org.nspasteboard.FindPanel','合成查找值'], ['','file:///synthetic/item'],
    ['','合成第一行\n  file:///synthetic/item']
  ]) {
    await run(`(() => {
      const clip=new DataTransfer();
      clip.setData('text/plain',${JSON.stringify(value)});
      if(${JSON.stringify(marker)}) clip.setData(${JSON.stringify(marker)},'synthetic');
      document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip,cancelable:true}));
    })()`);
    assert.equal(await count(),0,'手动粘贴不应保存带保护标记或文件地址的内容');
    assert.match(await read('#toast'),/已跳过/);
    await click('#toast');
  }
  await run(`(() => {
    const clip = new DataTransfer();
    clip.setData('text/plain','合成文件的标题');
    clip.items.add(new File(['fixture'],'fixture.txt',{type:'text/plain'}));
    document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip,cancelable:true}));
  })()`);
  assert.equal(await count(),0,'非图片文件不能回落为标题文本');
  assert.match(await read('#toast'),/已跳过/);
  await click('#toast');
  assert.equal(board.reads+copies.length,0);
  console.log('PASS 手动粘贴拒绝保护格式、混合文件和文件地址，无系统操作');
  console.log('PASS 备用组合、冲突反馈、唤起历史与采集互相独立，未注册实际系统快捷键');
  text('仅作开启基线');
  await click('#capture-toggle');
  await snapshot('capture-consent');
  await activate('#capture-toggle');
  await until(async () => await read('#capture-guide','hidden'), '取消确认未关闭');
  await click('#capture-toggle');
  await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  assert.equal(await read('#capture-guide','hidden'), true);
  await click('#capture-toggle');
  await click('[data-tab="quota"]');
  await click('[data-tab="clip"]');
  assert.equal(await read('#capture-guide','hidden'), true);
  await click('#capture-toggle');
  await click('#capture-confirm');
  await sleep(240);
  assert.equal(board.checks, 0);
  assert.equal(board.reads, 0);
  assert.equal(capture.enabled, false);
  await start();
  await ready();
  assert.equal(await count(), 0);
  console.log('PASS 默认关闭、取消确认、Esc、切页和脚本点按均无读取，可信确认后首份基线不入历史');
  // 在隔离窗口通过真实按钮隐藏两侧。仅替身板处于采集状态。
  async function displayCodex(on) {
    revealTool('quota');
    await sleep(360);
    if (await read('#alert-settings','hidden')) await click('#alert-config');
    await activate('[data-display="codex"][data-choice="'+on+'"]');
    await until(async()=>await read('#ear-codex','hidden')===!on,'未按选择切换左侧显示');
    assert.equal(await read('#ear-balance','hidden'),true);
  }
  const dotVisible=()=>run('document.querySelector("#capture-dot").offsetWidth>0');
  await displayCodex(false);
  await click('#fold');
  await until(async()=>await read('#island','dataset.mode')==='live','双侧隐藏后未收起');
  await sleep(350);
  assert.ok(capture.enabled && await dotVisible());
  const point=await run(`(()=>{
    const dot=document.querySelector('#capture-dot').getBoundingClientRect();
    const core=document.querySelector('#strip').getBoundingClientRect();
    const space=parseFloat(getComputedStyle(document.querySelector('#island')).getPropertyValue('--left-ear-w'));
    if(space!==14 || dot.right>core.left || dot.left<core.left-space) return null;
    return [(dot.left+dot.width/2)/innerWidth,(dot.top+dot.height/2)/innerHeight];
  })()`);
  assert.ok(point,'开启采集时提示点必须位于刘海左侧的 14 点内');
  const indicator=await wc.capturePage();
  const {width,height}=indicator.getSize();
  const pixels=indicator.toBitmap();
  const scale=Math.sqrt(pixels.length/(width*height*4));
  const offset=(Math.floor(point[1]*height*scale)*width*scale+Math.floor(point[0]*width*scale))*4;
  const [blue,green,red,alpha]=pixels.subarray(offset,offset+4);
  assert.ok(red>230 && green>135 && green<210 && blue<140 && alpha>245,'合成画面中没有可见橙色提示点');
  revealTool('clip');
  await sleep(360);
  await stop();
  assert.equal(await dotVisible(),false);
  assert.equal(await run('getComputedStyle(document.querySelector("#island")).getPropertyValue("--left-ear-w").trim()'),'0px');
  await displayCodex(true);
  revealTool('clip');
  await sleep(360);
  await start();
  await ready();
  assert.equal(await dotVisible(),true);
  assert.equal(await count(),0);
  console.log('PASS 额度与余额都隐藏时，采集橙点在刘海外真实绘制；停止撤下，重启不纳入基线');
  text('自动测试 · 甲');
  await until(async () => await count() === 1, '未采集新文字');
  await click('.clip-item [aria-label="收藏"]');
  const firstId = await read('.clip-item', 'dataset.id');
  text('https://example.invalid/clipboard');
  await until(async () => await count() === 2, '链接未采集');
  assert.equal(await read('.clip-item', 'dataset.kind'), 'link');
  await search('自动测试');
  assert.equal(await count(), 1);
  text('自动测试 · 甲');
  await sleep(380);
  assert.equal(await read('#entry', 'value'), '自动测试');
  assert.equal(await run('document.activeElement.id'), 'entry');
  assert.equal(await read('.clip-item', 'dataset.id'), firstId);
  assert.equal(await read('.clip-item [aria-pressed]', 'ariaPressed'), 'true');
  const nav = (key,extras={}) => run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",'+
    JSON.stringify({key,bubbles:true,cancelable:true,...extras})+'))');
  await nav('Escape');
  assert.ok(await run('document.activeElement === document.body'));
  await nav('ArrowDown');
  assert.ok(await run('document.activeElement.matches(".clip-item .copy")'));
  assert.equal(await read('#entry','value'),'自动测试');
  await nav('ArrowUp');
  assert.equal(await run('document.activeElement.id'),'entry');
  await search('');
  assert.equal(await count(), 2);
  assert.equal(await read('.clip-item', 'dataset.id'), firstId);
  await run('document.querySelector(".copy").focus()');
  await run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:" ",bubbles:true}))');
  assert.equal(await read('#clip-content'),'自动测试 · 甲');
  image(pngFixture());
  await until(async () => await run('document.querySelector(".thumbnail")?.naturalWidth === 32'), '未采集 PNG');
  assert.equal(await read('#clip-content'),'自动测试 · 甲');
  await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
  assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
  assert.equal(await run('document.activeElement.closest(".clip-item")?.dataset.id'), firstId);
  assert.equal(copies.length,0);
  await click('.clip-item [aria-label="收藏"]');
  const pngId = await read('.clip-item', 'dataset.id');
  image(pngFixture(231));
  await until(async () => await count() === 4, '同尺寸的不同 PNG 被误去重');
  image(pngFixture());
  await until(async () => await read('.clip-item', 'dataset.id') === pngId, '重复 PNG 未移回首位');
  assert.equal(await count(), 4);
  await click('#starred');
  assert.equal(await count(), 2);
  assert.equal(await read('.clip-item', 'dataset.kind'), 'image');
  await search('图片');
  assert.equal(await count(), 1);
  await search('');
  await click('#all');
  await snapshot('capture-on');
  for(const selector of ['.take','[aria-pressed]','[aria-label="移除"]']) {
    await read('.clip-item:nth-child(2) '+selector,'focus()');
    for(const extras of [{isComposing:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true}]) {
      assert.equal(await nav('ArrowDown',extras),true);
    }
    await nav('ArrowDown');
    assert.ok(await run('document.activeElement.matches(".clip-item:nth-child(3) .copy")'));
    await nav('ArrowUp');
    assert.ok(await run('document.activeElement.matches(".clip-item:nth-child(2) .copy")'));
  }
  assert.equal(copies.length,0);
  console.log('PASS Esc 结束输入后可继续选择，从预览、收藏和移除按钮按行移动，修饰键和输入法不接管');
  await click('.take');
  await until(async () => await run('!!document.querySelector("#clip-content canvas")'), 'PNG 预览失败');
  assert.equal(await read('#preview-kind'), '图片 · 32 × 24');
  await click('#back-to-clips');
  console.log('PASS 合成文字、链接、同尺寸异内容 PNG、跨类型去重、收藏继承、搜索、预览和键盘选中项');
  board.protected = true;
  text('合成受保护内容');
  await until(async () => (await read('#buffer')).includes('受保护'), '未跳过受保护格式');
  const before = board.reads;
  await sleep(300);
  assert.equal(board.reads, before);
  assert.equal(await count(), 4);
  image(Buffer.alloc(90));
  board.protected = false;
  await until(async () => (await read('#buffer')).includes('无效图片'), '未拦截非法图片');
  assert.equal(await count(), 4);
  await click('#fold');
  await until(async () => await read('#island', 'dataset.mode') === 'live', '未收起');
  text('收起后采集');
  await until(async () => await count() === 5, '折叠时未继续');
  assert.equal(await read('#island', 'dataset.mode'), 'live');
  await snapshot('capture-live');
  wc.send('todo-now:hover', false);
  wc.send('todo-now:hover', true);
  await until(async () => await read('#island', 'dataset.mode') === 'peek', '悬停未展开');
  assert.equal(await read('#quota', 'hidden'), false);
  assert.equal(await read('#clip', 'hidden'), true);
  revealTool('clip');
  await sleep(400);
  assert.equal(await read('.take span'), '收起后采集');
  // 收起动画尚未完成即折返，也不能在无明确操作时重放历史。
  wc.send('todo-now:hover', false);
  await until(() => run('!document.querySelector("#island").classList.contains("is-open")'), '未开始收起');
  wc.send('todo-now:hover', true);
  await until(() => run('document.querySelector("#island").classList.contains("is-open")'), '折返未展开');
  assert.equal(await read('#quota', 'hidden'), false);
  assert.equal(await read('#clip', 'hidden'), true);
  await sleep(330);
  await click('[data-tab="music"]');
  text('切页后采集');
  await until(async () => await count() === 6, '切换工具后未继续');
  assert.equal(await read('#music', 'hidden'), false);
  await click('[data-tab="clip"]');
  console.log('PASS 保护标记阻止读取、跳过无效 PNG、折叠和跨页采集不跳转、悬停不会展示历史');
  let release;
  board.wait = new Promise(resolve => { release = resolve; });
  const waiting = board.reads;
  await until(() => board.reads > waiting, '未进入延迟读取');
  await stop();
  const stopped = board.reads;
  release([new ClipboardItem({ 'text/plain': '不应接收迟到内容' })]);
  board.wait = null;
  text('停用期间的合成文本');
  await sleep(470);
  assert.equal(board.reads, stopped);
  assert.equal(await count(), 6);
  await start();
  await ready();
  assert.equal(await count(), 6);
  board.fail = true;
  await until(async () => !capture.enabled && (await read('#buffer')).includes('读取失败'), '读取失败没有停止');
  assert.equal(await dotVisible(),false);
  const failed = board.reads;
  await snapshot('capture-failed');
  board.fail = false;
  await sleep(300);
  assert.equal(board.reads, failed);
  await start();
  await ready();
  text('手动重启后采集');
  await until(async () => await count() === 7, '重新开启后未恢复');
  await click('.clip-item[data-kind="image"] .take');
  await until(() => run('!!document.querySelector("#clip-content canvas")'), '图片预览没有打开');
  power.emit('lock-screen');
  power.emit('suspend');
  power.emit('resume');
  // 原窗口仍在展开时模拟已在途的快捷键命令，恢复供电并不等于解除锁屏。
  require('electron').ipcMain.emit('todo-now:clip-shortcut', { sender: wc, senderFrame: wc.mainFrame }, 'shift');
  assert.equal(bindings.size, 0);
  await until(async () => (await read('#buffer')).includes('采集已停止'), '模拟锁屏未停止');
  assert.equal(await dotVisible(),false);
  await until(() => run('document.querySelector("#island").dataset.mode === "live"'), '中断后未收起');
  assert.equal(await read('#clip', 'hidden'), true);
  assert.equal(await read('#clip-preview', 'hidden'), true);
  assert.equal(await read('#clip-content', 'childElementCount'), 0);
  const locked = board.reads;
  revealTool('clip');
  await sleep(150);
  assert.equal(await read('#clip', 'hidden'), true);
  power.emit('unlock-screen');
  await sleep(350);
  assert.equal(board.reads, locked);
  assert.equal(capture.enabled, false);
  assert.equal(bindings.size, 0);
  revealTool('clip');
  await until(() => run('!document.querySelector("#clip").hidden && document.querySelector("#island").classList.contains("is-open")'), '解锁后主动唤起失败');
  await sleep(300);
  assert.equal(await count(), 7);
  console.log('PASS 停用后拒收迟到结果、不回填、读取异常自动停用、锁屏隐藏预览、休眠恢复不会越过锁屏或自动重启');
  await start();
  await ready();
  async function delayDecode() {
    await run(`window.decodeNow = window.createImageBitmap;
    window.releaseImage = undefined;
    window.createImageBitmap = file => new Promise(resolve => {
      window.releaseImage = () => resolve(window.decodeNow(file));
    }); undefined`);
  }
  await delayDecode();
  image(pngFixture(52));
  await until(async () => await run('typeof window.releaseImage === "function"'), '图片未进入异步解码');
  await stop();
  await run('window.releaseImage(); window.createImageBitmap = window.decodeNow; undefined');
  await sleep(300);
  assert.equal(await count(), 7);
  await click('#starred');
  assert.equal(await count(), 2);
  await click('#clear-clips');
  assert.match(await read('#clear-clips'), /确认删除全部收藏项/);
  assert.match(await read('#clear-clips', 'ariaLabel'), /共 2 条/);
  for (const key of ['Enter',' ']) {
    const allowed = await run('document.querySelector("#clear-clips").dispatchEvent(new KeyboardEvent("keydown",' +
      '{key:' + JSON.stringify(key) + ',bubbles:true,cancelable:true,repeat:true}))');
    assert.equal(allowed, false);
  }
  assert.equal(await count(), 2);
  await click('#all');
  assert.equal(await read('#clear-clips'), '清除普通项');
  assert.equal(await count(), 7);
  await click('#starred');
  await click('#clear-clips');
  await click('#clear-clips');
  assert.equal(await count(), 0);
  await click('#all');
  assert.equal(await count(), 5);
  await click('.clip-item [aria-label="收藏"]');
  await delayDecode();
  await run(`(()=>{
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob('${pngFixture(79).toString('base64')}'),c=>c.charCodeAt(0));
    data.items.add(new File([bytes],'fixture.png',{type:'image/png'}));
    document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
  })()`);
  await until(()=>run('typeof window.releaseImage === "function"'),'手动导入未进入异步解码');
  await click('#clear-clips');
  await click('#clear-clips');
  await run('window.releaseImage(); window.createImageBitmap = window.decodeNow; undefined');
  await sleep(260);
  console.log('PASS 清除确认后手动导入的迟到 PNG 不再回填');
  assert.equal(await count(), 1);
  assert.equal(await read('.clip-item [aria-pressed]', 'ariaPressed'), 'true');
  console.log('PASS 两种清除分别确认，切换筛选取消待确认操作，另一类历史保留');
  await start();
  await ready();
  await sleep(220);
  assert.equal(await count(), 1);
  // 延迟第一张图片，让其后的文字也排队。确认清除后，旧批次不能回填，新的内容仍可入库。
  text('先加入普通项');
  await until(async()=>await count()===2,'清除前普通项未收录');
  await delayDecode();
  image(pngFixture(82));
  await until(()=>run('typeof window.releaseImage === "function"'),'未暂停自动解码');
  const beforeQueue=board.reads;
  text('清除前排队文字');
  await until(()=>board.reads>=beforeQueue+2,'未收到排队文字');
  await click('#clear-clips');
  await click('#clear-clips');
  assert.equal(await count(),1);
  await run('window.releaseImage(); window.createImageBitmap = window.decodeNow; undefined');
  await sleep(320);
  assert.equal(await count(),1);
  assert.match(await read('#buffer'),/已清除普通项/);
  text('清除后新条目');
  await until(async()=>await count()===2,'清除后未继续采集');
  await delayDecode();
  image(pngFixture(83));
  await until(()=>run('typeof window.releaseImage === "function"'),'未暂停删除前的自动解码');
  await click('.clip-item [aria-label="移除"]');
  await run('window.releaseImage(); window.createImageBitmap = window.decodeNow; undefined');
  await sleep(320);
  assert.equal(await count(),1);
  assert.equal(await read('.clip-item [aria-pressed]', 'ariaPressed'), 'true');
  assert.equal(capture.enabled,true);
  console.log('PASS 清除及移除阻止自动解码与积压内容回填，收藏保留且新内容可继续采集');
  // 模拟主进程读到一半，页面已经确认删除。旧结果和跨进程排队的帧都不能回填。
  for (const removeOne of [false,true]) {
    const old='删除前的合成条目 '+Number(removeOne);
    text(old);
    await until(async()=>await count()===2,'未收到待删除样本');
    text('另一条合成内容');
    await until(async()=>await count()===3,'未切换到另一条内容');
    let unblock,id;
    const before=board.reads;
    board.wait=new Promise(resolve=>{unblock=resolve;});
    text(old);
    await until(()=>board.reads>before,'未进入延迟读取');
    require('electron').ipcMain.once('todo-now:capture-discard',(_event,session)=>{id=session;});
    if (removeOne) await click('.clip-item:nth-child(2) [aria-label="移除"]');
    else {
      await click('#clear-clips');
      await click('#clear-clips');
    }
    await until(()=>Number.isSafeInteger(id),'主进程没有收到旧批次作废请求');
    board.wait=null;
    unblock(board.items);
    wc.send('todo-now:capture',{phase:'entry',id,batch:0,value:'删除前排队的合成消息'});
    await until(()=>board.reads>=before+3,'删除后未继续轮询');
    await sleep(80);
    assert.equal(await count(),removeOne?2:1);
    assert.ok(!(await read('#rows')).includes(old));
    assert.equal(capture.enabled,true);
    text('删除后新内容');
    await until(async()=>await count()===(removeOne?3:2),'删除后新内容未显示');
    await click('#clear-clips');
    await click('#clear-clips');
    assert.equal(await count(),1);
    assert.equal(await read('.clip-item [aria-pressed]', 'ariaPressed'),'true');
  }
  console.log('PASS 清除与单项移除均拒绝迟到的主进程读取和旧 IPC，保留收藏并继续采集');
  await delayDecode();
  image(pngFixture(53));
  await until(async () => await run('typeof window.releaseImage === "function"'), '解码没有暂停');
  for (let i = 0; i < 3; i++) {
    const beforeRead = board.reads;
    text('模拟处理积压 ' + i);
    await until(() => board.reads > beforeRead, '模拟积压时未收到新值');
  }
  await until(async () => !capture.enabled && (await read('#buffer')).includes('处理积压'), '积压未触发停止');
  await run('window.releaseImage(); window.createImageBitmap = window.decodeNow; undefined');
  await sleep(280);
  assert.equal(await count(), 1);
  await start();
  await ready();
  console.log('PASS 解码阻塞时限制待处理队列、自动停止并丢弃积压项');
  assert.equal(win.isVisible(), false);
  assert.equal(win.isFocused(), false);
  assert.equal(copies.length, 0);
  assert.deepEqual(faults, []);
  app.once('will-quit', () => {
    assert.equal(capture.enabled, false);
    assert.equal(power.listenerCount('lock-screen'), 0);
    console.log('PASS PNG 解码期间停用、图片基线不入库、无写入、退出释放采集与监听');
  });
  console.log('自动采集检查目录', profile);
};
