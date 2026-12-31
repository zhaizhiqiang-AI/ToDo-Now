'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { getIslandLayout } = require('../main/layout');

module.exports = async ({ app, win, profile, faults, display, fixture, startCodex }) => {
  await sleep(820);
  assert.equal(app.getName(), 'ToDo Now');
  assert.equal(win.webContents.getTitle(), 'ToDo Now');
  console.log('ToDo Now 窗口检查目录', profile);
  assert.equal(app.getPath('userData'), profile);
  assert.equal(app.getPath('sessionData'), profile);
  assert.equal(win.isVisible(), true);
  assert.equal(win.isFocused(), false);
  assert.equal(win.isAlwaysOnTop(), true);
  const bounds = win.getBounds();
  assert.deepEqual(bounds, getIslandLayout(display, 'peek').bounds);
  assert.deepEqual(await win.webContents.executeJavaScript(
    'Array.from(document.querySelectorAll("#meters .quota-card"),card=>card.querySelector(".quota-head strong")?.textContent)'
  ), ['Codex']);
  assert.equal(await win.webContents.executeJavaScript('document.querySelector("#ear-balance").hidden'),true);
  assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll("[data-feed]").length'),1);
  assert.deepEqual(faults, []);
  console.log('PASS 可见、置顶、非激活、顶边居中，窗口尺寸 ' + bounds.width + ' × ' + bounds.height);
  let calls=0;
  fixture.codexRequest=()=>{
    calls++;
    return {result:{rateLimits:{limitId:'codex',primary:{usedPercent:27,windowDurationMins:300,
      resetsAt:Math.floor(Date.now()/1000)+7200}}}};
  };
  const status=()=>win.webContents.executeJavaScript('window.islandAPI.usage()');
  assert.equal(startCodex(true),true);
  await sleep(150);
  const first=(await status()).codexAccount;
  assert.equal(first.state,'ready');
  assert.equal(first.next-first.updatedAt,300000);
  await win.webContents.executeJavaScript('document.querySelector("#island-alert span").textContent = "ToDo Now · 窗口提醒测试"');
  for (const mode of ['live', 'alert', 'peek']) {
    assert.equal(await win.webContents.executeJavaScript('window.islandAPI.mode(' + JSON.stringify(mode) + ')'), true);
    await sleep(380);
    assert.equal(win.isVisible(), true);
    assert.equal(win.isFocused(), false);
    assert.equal(win.isAlwaysOnTop(), true);
    assert.deepEqual(win.getBounds(), getIslandLayout(display, mode).bounds);
    assert.equal(await win.webContents.executeJavaScript('document.querySelector("#island").dataset.mode'), mode);
    if (mode==='live') {
      // 非激活窗口不主动抢焦点。在真实可见窗口上重放已观测到的原生事件序列。
      win.emit('blur');
      win.emit('hide');
      win.emit('show');
    }
    const current=await status();
    assert.deepEqual(current.codexAccount,first);
    assert.equal(current.interruptions.codex,undefined);
    assert.equal(await win.webContents.executeJavaScript('document.querySelector("#ear-codex .ear-value").textContent'),'73%');
    assert.ok(await win.webContents.executeJavaScript(`
      document.querySelector("#ear-codex .ear-glyph").offsetWidth>0 &&
      !document.querySelector("#ear-codex time") &&
      document.querySelector("#meters .quota-row time")?.textContent.includes("后重置")`));
  }
  win.hide();
  await sleep(230);
  assert.equal(win.isVisible(),false);
  const stopped=await status();
  assert.equal(stopped.codexAccount.state,'off');
  assert.equal(stopped.interruptions.codex,'hide');
  win.showInactive();
  await sleep(230);
  assert.equal(win.isFocused(),false);
  assert.equal((await status()).codexAccount.state,'off');
  assert.equal(calls,1);
  assert.equal(startCodex(true),true);
  await sleep(120);
  fixture.power.emit('lock-screen');
  win.emit('show');
  fixture.power.emit('unlock-screen');
  const afterLock=await status();
  assert.equal(afterLock.codexAccount.state,'off');
  assert.equal(afterLock.interruptions.codex,'lock-screen');
  assert.equal(calls,2);
  console.log('PASS 收起时可见窗口重放 hide/show 不重查，实际隐藏和模拟锁屏停用，恢复显示不自动联网');
  assert.deepEqual(faults, []);
  console.log('PASS 可见窗口收起、提醒和重新展开均保持顶边居中、置顶、非激活');
  await win.webContents.executeJavaScript('document.getElementById("quit").click()');
  setTimeout(() => { console.error('点击退出后进程未结束'); app.exit(1); }, 2500).unref();
};
