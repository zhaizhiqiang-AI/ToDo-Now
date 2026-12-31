'use strict';
// 只放入本次装配的隔离窗口。没有截图、系统快捷键、自动粘贴或真实外部应用。
const {setTimeout:sleep}=require('node:timers/promises');
const {systemActions}=require('../main/system-actions');
function check(ok,label) { if (!ok) throw Error(label); }

module.exports=async ({app,win,profile,faults,fixture,revealTool})=>{
  check(process.env.TODO_NOW_BOARD_TRIAL==='synthetic-local-only' && !app.isPackaged &&
    !win.isVisible() && app.getPath('userData')===profile && !win.webContents.session.getStoragePath(),
    '隔离窗口不可用');
  const board=require('./local-clipboard.node');
  const native=systemActions(require('electron'));
  const wc=win.webContents;
  const run=js=>wc.executeJavaScript(js,true);
  const target=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const read=(s,k='textContent')=>run(target(s)+'.'+k);
  const click=s=>read(s,'click()');
  const count=()=>run('document.querySelectorAll(".clip-item").length');
  let reads=0,checks=0,blocked=false;
  const source=fn=>async (...args)=>{
    try {
      board('check');
      const result=await fn(...args);
      board('check');
      return result;
    } catch {
      blocked=true;
      throw Error('原生读取已停止');
    }
  };
  // 只换入已校验的两项读方法。任何异常均终止，正式回写、快捷键、播放器仍隔离。
  fixture.adapters.has=source(type=>{ checks++; return native.has(type); });
  fixture.adapters.read=source(()=>{ reads++; return native.read(); });
  async function until(test,label) {
    for(let i=0;i<100;i++) {
      check(!blocked,'原生接口失败或剪贴板已变化');
      if (await test()) return;
      await sleep(30);
    }
    throw Error(label);
  }
  async function start() {
    await click('#capture-toggle');
    const point=await run('(()=>{const b=document.querySelector("#capture-confirm").getBoundingClientRect();'+
      'return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()');
    for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({...point,type,button:'left',clickCount:1});
    await until(async()=>(await read('#buffer')).includes('仅记录新内容'),'未完成基线比对');
  }
  async function stop() {
    await click('#capture-toggle');
    await until(async()=>(await read('#buffer')).includes('已停用'),'未确认停用');
  }
  const search=text=>run('(()=>{const q=document.querySelector("#entry");q.value='+JSON.stringify(text)+
    ';q.dispatchEvent(new Event("input"))})()');
  revealTool('clip');
  wc.send('todo-now:hover',true);
  await sleep(480);
  check(!reads && !checks && await count()===0,'初始状态异常');
  board('start');
  console.log('PASS 本机合成基线已写入，未读取原内容');
  await start();
  check(reads>0 && await count()===0,'基线不应进入历史');
  board('alpha');
  await until(async()=>await count()===1,'未收到合成文本');
  await click('.clip-item [aria-label="收藏"]');
  const first=await read('.clip-item','dataset.id');
  board('beta');
  await until(async()=>await count()===2,'未收到第二条合成文本');
  await search('合成甲');
  check(await count()===1 && await read('.clip-item','dataset.id')===first,'文本检索失败');
  await search('');
  board('alpha');
  await until(async()=>await read('.clip-item','dataset.id')===first,'重复文本未返回首位');
  check(await count()===2 && await read('.clip-item [aria-pressed]','ariaPressed')==='true','重复文本或收藏不符');
  console.log('PASS 系统文字采集、搜索、去重与收藏');
  board('marked');
  await until(async()=>(await read('#buffer')).includes('受保护'),'原生保护标记未生效');
  check(await count()===2,'错误采集保护内容');
  const before=reads;
  await sleep(320);
  check(reads===before && !blocked,'保护期间读取了载荷');
  console.log('PASS 原生 ConcealedType 跳过载荷');
  board('png');
  await until(()=>run('document.querySelector(".thumbnail")?.naturalWidth===32'),'PNG 未采集或解码');
  await click('.clip-item [aria-label="收藏"]');
  const png=await read('.clip-item','dataset.id');
  await click('.take');
  await until(()=>run('!!document.querySelector("#clip-content canvas")'),'PNG 预览失败');
  check(await read('#preview-kind')==='图片 · 32 × 24','PNG 尺寸不符');
  await click('#back-to-clips');
  board('beta');
  await until(async()=>await read('.clip-item','dataset.kind')==='text','图片后文本未到达');
  board('png');
  await until(async()=>await read('.clip-item','dataset.id')===png,'重复图片未返回首位');
  check(await count()===3,'图片未去重');
  await click('#starred');
  check(await count()===2,'收藏数量不符');
  await click('#all');
  console.log('PASS 系统 PNG 采集、32 × 24 预览、跨类型去重与收藏');
  await stop();
  const stopped=reads+checks;
  board('alpha');
  await sleep(400);
  check(reads+checks===stopped && await read('.clip-item','dataset.id')===png,'停用仍有读取');
  await start();
  await sleep(320);
  check(await count()===3 && await read('.clip-item','dataset.id')===png,'重新启动回填了旧内容');
  await stop();
  check(!blocked && !faults.length && !fixture.copies.length && !fixture.launches.length &&
    !fixture.bindings.size && !fixture.transport.calls.length,'界面或隔离断言失败');
  board('end');
  console.log('PASS 停用后零读取、重新开启无回填，留在本机的仅为合成结束文字');
};
