'use strict';
// 此脚本仅在装配的测试进程中运行。正式渲染器、预加载、IPC 和动作校验不变。
// 不注册全局组合，不发送系统按键，不读取其他应用的窗口或粘贴板。
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {pngFixture}=require('./clipboard-fixtures');

async function until(check,label,timeout=3500) {
  const end=Date.now()+timeout;
  do {
    if(await check()) return;
    await sleep(35);
  } while(Date.now()<end);
  throw Error(label);
}

async function checkFocus({app,win,hotkey,focusIsland,ready,copy,copyImage,folded,boardName,png,bound}) {
  const peer=spawn(path.join(__dirname,'focus-peer'),['--synthetic-focus'],{
    cwd:process.cwd(),env:{HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,TODO_NOW_PRIVATE_BOARD:'isolated',
      TODO_NOW_FOCUS_BOARD:boardName,TODO_NOW_FOCUS_PNG:png.toString('base64')},
    stdio:['pipe','pipe','ignore']
  });
  const finished=new Promise(resolve=>{
    peer.once('close',(code,signal)=>resolve(code===0 && !signal));
    peer.once('error',()=>resolve(false));
  });
  let state,receipt;
  peer.stdin.on('error',()=>{state='closed';});
  createInterface({input:peer.stdout}).on('line',event=>{
    if (event==='image-ok'||event==='text-document-ok') receipt=event;
    else if (event!=='ready') state=event;
  });
  async function reenterWhileFolding(action) {
    const wc=win.webContents;
    wc.send('todo-now:hover',false);
    const run=js=>wc.executeJavaScript(js,true);
    assert.equal(await run('document.querySelector("#island").classList.contains("is-open")'),true);
    await action();
    await until(()=>run('!document.querySelector("#island").classList.contains("is-open")'),
      '复制或 Esc 后未开始收起');
    const animating=await run('document.querySelector("#island").dataset.mode==="peek"');
    if (!animating) {
      assert.ok(await run('matchMedia("(prefers-reduced-motion: reduce)").matches'),'未命中收起动画');
      return;
    }
    wc.send('todo-now:hover',true);
    await sleep(70);
    assert.equal(await run('document.querySelector("#island").classList.contains("is-open")'),false,
      '收起时鼠标折返取消了回焦');
  }
  async function returnAndImport(action,command,expected) {
    assert.equal(state,'blurred');
    assert.ok(win.isFocused());
    if (command==='P') await reenterWhileFolding(action);
    else await action();
    await folded();
    await until(()=>!win.isFocused() && win.isVisible(),'收起后未释放焦点');
    await until(()=>state==='focused','对端未重新获得焦点');
    // 只向自己启动的接收进程发送固定单字节标记，绝不投递粘贴键。
    receipt=null;
    peer.stdin.write(command);
    await until(()=>receipt===expected || peer.exitCode!==null,'未收到回焦导入结果');
    assert.equal(receipt,expected,'回焦导入失败 '+peer.exitCode);
    assert.equal(state,'focused');
    assert.equal(win.isFocused(),false);
  }
  try {
    await until(()=>state==='focused','合成对端未就绪');
    win.setFocusable(true);
    // 仅在本窗口的定向 Esc 测试中放行该键。屏蔽用户输入和系统编辑命令。
    let testingEscape=false;
    win.webContents.on('before-input-event',(event,input)=>{
      if (!testingEscape || input.key!=='Escape' || input.control || input.meta || input.alt || input.shift)
        event.preventDefault();
    });
    const wc=win.webContents;
    const run=script=>wc.executeJavaScript(script,true);
    await run(`(()=>{
      const events=window.focusTrace=[];
      const add=name=>events.push(name+'@'+Math.round(performance.now()));
      window.islandAPI.onLayout(m=>add(m.mode));
      window.islandAPI.onConcealClips(()=>add('conceal'));
      window.islandAPI.onShowTool(()=>add('show'));
      window.addEventListener('focus',()=>add('focus'));
      window.addEventListener('blur',()=>add('blur'));
    })()`);
    let round=0;
    async function openFromPeer() {
      round++;
      assert.equal(state,'focused');
      // 配套窗口已经激活时，上一轮 Electron 的失焦/收起消息也须已送达。
      if (round>1) await until(async()=>state==='focused' && !app.isActive() && !win.isFocused() &&
        !wc.isFocused() && await run('!document.hasFocus() && document.querySelector("#island").dataset.mode==="live"'),
        '上轮焦点交还尚未完成，第 '+round+' 次唤起已停止',1400);
      assert.ok(bound(),'上一轮已停用快捷键替身');
      const shows=()=>run('window.focusTrace.filter(x=>x.startsWith("show@")).length');
      const before=await shows();
      hotkey();
      // 测试窗口只在正式的显式唤起到达后模拟聚焦，不能抢在上一轮隐藏通知之前。
      await until(async()=>await shows()===before+1,'没有收到本轮唤起',900);
      focusIsland();
      win.setIgnoreMouseEvents(true);
      // 原生窗口激活早于网页焦点通知。只等这一轮焦点交接，不重新抢焦点。
      try { await ready(); }
      catch (error) {
        const ui=await run('({mode:document.querySelector("#island").dataset.mode,clip:!document.querySelector("#clip").hidden,active:document.hasFocus(),events:window.focusTrace.slice(-15)})');
        throw Error(error.message+' '+JSON.stringify({round,bound:bound(),visible:win.isVisible(),focused:win.isFocused(),ui}));
      }
      await until(async()=>state==='blurred' && win.isFocused() && wc.isFocused() &&
        await run('document.hasFocus() && document.visibilityState==="visible" && document.activeElement.id==="entry"'),
        '原生窗口与网页键盘焦点没有同时就绪',1400);
    }
    await openFromPeer();
    console.log('PASS 快捷键替身唤起剪贴板，原生测试窗口确实失焦');
    const navigate=key=>run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:'+
      JSON.stringify(key)+',bubbles:true,cancelable:true}))');
    const keyboardState=await run('({focused:document.hasFocus(),search:document.activeElement.id==="entry",'+
      'empty:document.querySelector("#entry").value==="",visible:document.visibilityState==="visible"})');
    assert.deepEqual(keyboardState,{focused:true,search:true,empty:true,visible:true});
    for(const target of ['#entry','.clip-item .copy','#clip-content']) {
      if(target==='.clip-item .copy') await navigate('ArrowDown');
      if(target==='#clip-content') await navigate(' ');
      wc.send('todo-now:hover',true);
      wc.send('todo-now:hover',false);
      await sleep(580);
      assert.ok(win.isFocused());
      assert.ok(await run('document.querySelector("#island").classList.contains("is-open") && '+
        'document.activeElement.matches('+JSON.stringify(target)+')'),'指针移出打断了键盘操作 '+target);
    }
    await navigate('Escape');
    assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
    console.log('PASS 原生窗口有焦点时，移出不打断空搜索、方向键选中或预览');
    await returnAndImport(copyImage,'P','image-ok');
    console.log('PASS 合成窗口已重新取得焦点');
    await openFromPeer();
    await returnAndImport(copy,'T','text-document-ok');
    console.log('PASS 同一原生文稿两次回焦，保留选区，导入合成文字后原图片及绘制不变');
    async function escape() {
      testingEscape=true;
      try {
        for (const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Escape'});
        await sleep(85);
      } finally { testingEscape=false; }
    }
    for (const empty of [true,false]) {
      await openFromPeer();
      if (empty) {
        await run('document.querySelector("#starred").click()');
        assert.match(await run('document.querySelector("#rows").textContent'),/还没有收藏/);
      } else {
        await run(`(()=>{
          document.querySelector('#all').click();
          const entry=document.querySelector('#entry');
          entry.focus();
          entry.value='no-match-3701';
          entry.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        assert.match(await run('document.querySelector("#rows").textContent'),/无匹配项/);
        await escape();
        assert.equal(await run('document.activeElement.id==="entry"'),false);
        assert.equal(await run('document.querySelector("#island").classList.contains("is-open")'),true);
        assert.ok(win.isFocused());
        assert.equal(state,'blurred');
      }
      if (empty) await reenterWhileFolding(escape);
      else await escape();
      await folded();
      await until(()=>!win.isFocused() && win.isVisible(),'Esc 收起后未释放刘海焦点');
      await until(()=>state==='focused','Esc 收起后原生窗口未恢复键盘焦点',1400);
    }
    await run(`(()=>{
      const entry=document.querySelector('#entry');
      entry.value='';
      entry.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    console.log('PASS 空收藏和无匹配时 Esc 最终收起均交还原生窗口，结束编辑不提前回焦');
    console.log('PASS 复制图片与最终 Esc 收起期间鼠标折返不取消回焦');
  } finally {
    peer.stdin.end();
    assert.equal(await finished,true);
  }
}

module.exports=async({app,win,profile,fixture,faults,revealTool,focusIsland,startCodex})=>{
  assert.equal(app.isPackaged,false);
  assert.equal(win.isVisible(),false);
  assert.equal(app.getPath('userData'),profile);
  assert.equal(process.env.TODO_NOW_PRIVATE_BOARD,'isolated');
  assert.equal(process.cwd(),process.env.HOME);
  const wc=win.webContents;
  assert.equal(wc.session.getStoragePath(),null);
  const run=js=>wc.executeJavaScript(js,true);
  const read=(sel,key='textContent')=>run('document.querySelector('+JSON.stringify(sel)+').'+key);
  const click=sel=>read(sel,'click()');
  const mode=()=>read('#island','dataset.mode');
  const folded=()=>until(async()=>await mode()==='live','写回后未收起');
  const ready=async()=>{
    await until(()=>run('document.querySelector("#island").classList.contains("is-open") && !document.querySelector("#clip").hidden'),'剪贴板未打开');
    await sleep(350);
  };
  const open=async()=>{
    revealTool('clip');
    wc.send('todo-now:hover',true);
    await ready();
  };
  const press=async sel=>{
    const pt=await run(`(()=>{
      const el=document.querySelector(${JSON.stringify(sel)}), box=el.getBoundingClientRect();
      const x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
      return el.contains(document.elementFromPoint(x,y))?{x,y}:null;
    })()`);
    assert.ok(pt,'未命中 '+sel);
    for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({...pt,type,button:'left',clickCount:1});
  };
  const text='ToDo Now · 合成文字 🌱';
  const card=process.env.TODO_NOW_CHECKMARK;
  const row='.clip-item .copy', png=card?Buffer.from(card,'base64'):pngFixture();
  const [width,height]=card?[192,128]:[32,24];
  const size=width+' × '+height;
  const thumbWidth=card?80:32,thumbHeight=card?53:24;
  const thumbnailReady=()=>run(`(()=>{const img=document.querySelector(".thumbnail");
    return img?.naturalWidth===${thumbWidth} && img.naturalHeight===${thumbHeight};})()`);
  const privateBoard=require('./private-board').createPrivateBoard();
  const writer = write => require('./writer-adapter').systemActions(
    Object.freeze({clipboard:Object.freeze({write})})).write;
  let writes=0,encodedPng;
  const actual=async items=>{
    const item=items[0],type=item.types[0];
    const bytes=Buffer.from(await (await item.getType(type)).arrayBuffer());
    if(type==='text/plain') assert.ok(bytes.equals(Buffer.from(text)),'非合成文字');
    else {
      assert.equal(type,'image/png');
      const bitmap=b=>require('electron').nativeImage.createFromBuffer(b).toBitmap();
      assert.ok(bitmap(bytes).equals(bitmap(png)),'图片并非合成样本');
      encodedPng=bytes;
    }
    await privateBoard.write(items);
    assert.ok(privateBoard.verify(type,bytes));
    writes++;
  };
  try {
    await open();
    await run('document.querySelector("#entry").value='+JSON.stringify(text));
    await click('#save');
    assert.equal(await read('.take span'),text);
    fixture.adapters.writeFixture=writer(actual);
    assert.equal(await run('window.islandAPI.copy("synthetic")'),false);
    await click(row);
    await sleep(120);
    assert.equal(writes,0);
    await press(row);
    await folded();
    assert.equal(writes,1);
    assert.ok(privateBoard.verify('text/plain',text,true));
    assert.throws(()=>privateBoard.verify('text/plain','另一份合成文字',true),/private-editor-text\/plain-1$/);
    console.log('PASS 隐藏 AppKit 编辑器通过具名板替换选区，Unicode 文字与前后文一致');
    assert.throws(()=>privateBoard.verify('text/plain','故意不匹配'));
    const enter=(modifiers=['meta'])=>{
      for(const type of ['keyDown','keyUp'])
        wc.sendInputEvent({type,keyCode:'Enter',modifiers});
    };
    await open();
    async function refuse(selector,modifiers,total) {
      await read(selector,'focus()');
      assert.equal(await run('document.activeElement.matches('+JSON.stringify(selector)+')'),true);
      enter(modifiers);
      await sleep(125);
      assert.equal(writes,total,'错误组合或焦点仍写入剪贴板');
      assert.equal(await mode(),'peek');
    }
    for (const modifiers of [['control'],['shift'],['alt'],['shift','meta'],['alt','meta']]) {
      await refuse(row,modifiers,1);
    }
    await refuse('#entry',['control','meta'],1);
    await read('#entry','focus()');
    enter();
    await folded();
    assert.equal(writes,2);
    await open();
    await run(`(()=>{
      const data=new DataTransfer();
      const bytes=Uint8Array.from(atob('${png.toString('base64')}'),c=>c.charCodeAt(0));
      data.items.add(new File([bytes],'synthetic.png',{type:'image/png'}));
      document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
    })()`);
    await until(thumbnailReady,'图片导入失败');
    await click('.take');
    await until(()=>run('document.querySelector("#clip-content canvas")?.height==='+height),'未显示 PNG 预览');
    assert.equal(await read('#clip-content canvas','width'),width);
    console.log('PASS 缩略图 '+thumbWidth+' × '+thumbHeight+'，预览保留 '+size+' 像素');
    for(const selector of ['#back-to-clips','#capture-toggle','#shortcut-toggle']) {
      await refuse(selector,['meta'],2);
      assert.equal(await read('#clip-preview','hidden'),false);
    }
    await refuse('#copy-preview',['control'],2);
    await refuse('#clip-content',['alt','meta'],2);
    console.log('PASS 拒绝错用的修饰键及返回、启停控件上的 ⌘↵');
    await press('#copy-preview');
    await folded();
    assert.equal(writes,3);
    assert.ok(privateBoard.verify('image/png',encodedPng,true));
    assert.throws(()=>privateBoard.verify('image/png',pngFixture(113),true),/private-editor-image\/png-1$/);
    assert.throws(()=>privateBoard.verify('text/plain',text,true),/private-editor-text\/plain-1$/);
    console.log('PASS 隐藏 AppKit 编辑器通过具名板插入 PNG 附件，'+size+' 像素与前后文一致');
    console.log('PASS 两种内容均通过 AppKit 自动选型与显式原格式导入，接收窗口未显示');
    console.log('PASS 插入区域在内存中完成绘制，拒绝不匹配的文字、图片和类型');
    await open();
    await click('.take');
    await until(()=>run('document.querySelector("#clip-content canvas")?.height==='+height),'未重开 PNG 预览');
    await read('#clip-content','focus()');
    enter();
    await folded();
    assert.equal(writes,4);
    console.log('PASS 隔离窗口真实输入事件，搜索框与预览内 ⌘↵ 均只写一次');
    console.log('PASS 双进程专用板文字与 PNG 一致');
    console.log('PASS AppKit 接收进程解析 Unicode 文字和 NSImage，'+size+' 像素一致');
    await open();
    const second='.clip-item:nth-child(2)';
    for (const rejectWrite of [()=>undefined, async()=>false, ()=>{ throw Error('synthetic'); },
                              async()=>{ throw Error('synthetic'); }]) {
      let attempts=0;
      fixture.adapters.writeFixture=writer(()=>{attempts++; return rejectWrite();});
      await press(row);
      await until(async()=>attempts===1 && /复制失败/.test(await read('#buffer')),'未正确报告写入失败');
      assert.equal(await mode(),'peek');
      assert.equal(await read(second+' .take span'),text);
      assert.equal(await read('.thumbnail','naturalWidth'),thumbWidth);
      assert.equal(writes,4);
    }
    console.log('PASS 预发适配器拒绝缺失、否定和异常回执，失败后不收起');
    // 隐藏窗口使用 1200ms 超时。同步占用本测试进程，让 Promise 先于定时器交付。
    let delayed=0;
    fixture.adapters.writeFixture=writer(async()=>{
      delayed++;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1250);
    });
    await press(row);
    await until(async()=>delayed===1 && /系统未确认复制/.test(await read('#buffer')),'迟到回执误判为成功');
    assert.equal(await mode(),'peek');
    assert.equal(await read('.thumbnail','naturalWidth'),thumbWidth);
    assert.equal(writes,4);
    console.log('PASS 主线程忙时迟到的写回未收起窗口，没有重试');
    // 请求尚未返回时换预览，成功不能收起新预览，失败也不能覆盖新提示。
    for(const fail of [false,true]) {
      let release,attempts=0;
      fixture.adapters.writeFixture=writer(()=>new Promise((resolve,reject)=>{
        attempts++;
        release=()=>fail?reject(Error('synthetic')):resolve();
      }));
      await press(row);
      await until(()=>!!release,'未进入等待写入状态');
      await press(row);
      await sleep(60);
      assert.equal(attempts,1);
      await click('#toast');
      await click(second+' .take');
      const status=await read('#buffer');
      release();
      await sleep(390);
      assert.equal(await mode(),'peek');
      assert.equal(await read('#clip-preview','hidden'),false);
      assert.equal(await read('#buffer'),status);
      await click('#back-to-clips');
    }
    console.log('PASS 在途重复点按只写一次，旧结果不收起新预览');
    let complete,calls=0;
    fixture.adapters.writeFixture=writer(()=>new Promise(resolve=>{calls++;complete=resolve;}));
    await press(row);
    await until(async()=>/系统未确认/.test(await read('#buffer')),'超时缺少明确反馈',3500);
    await press(row);
    await until(async()=>/未完成/.test(await read('#buffer')),'未拒绝并发写入');
    await click('#capture-toggle');
    await press('#capture-confirm');
    await until(async()=>/暂不能采集/.test(await read('#buffer')),'写入未确认仍可启用');
    complete();
    await sleep(200);
    assert.equal(calls,1);
    assert.equal(await mode(),'peek');
    assert.equal(fixture.board.reads,0);
    await click('#capture-toggle');
    console.log('PASS 超时保留条目，底层返回前拒绝重写和采集，迟到后不自动重启');
    fixture.adapters.writeFixture=writer(actual);
    await click('#shortcut-toggle');
    await press('[data-combo="shift"]');
    await until(()=>fixture.bindings.size===1,'未启用快捷键替身');
    const hotkey=[...fixture.bindings.values()][0];
    await click('#fold');
    await folded();
    const copy=()=>press(second+' .copy');
    const focus=process.env.TODO_NOW_FOCUS_TEST==='yes';
    if(focus) {
      let requests=0;
      fixture.codexRequest=()=>{
        requests++;
        return {result:{rateLimits:{limitId:'codex',primary:{
          usedPercent:27,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+7200}}}};
      };
      assert.equal(startCodex(true),true);
      await until(()=>run('window.islandAPI.usage().then(u=>u.codexAccount.state==="ready")'),'合成额度未就绪');
      const original=(await run('window.islandAPI.usage()')).codexAccount;
      await checkFocus({app,win,hotkey,focusIsland,ready,copy,folded,copyImage:()=>press(row),
        bound:()=>[...fixture.bindings.values()].includes(hotkey),
        boardName:privateBoard.focusBoard(),png});
      await sleep(300);
      assert.deepEqual((await run('window.islandAPI.usage()')).codexAccount,original);
      assert.equal(requests,1);
      assert.equal(fixture.bindings.size,1);
      console.log('PASS 交回前台后刘海仍显示，合成额度刷新和快捷键替身未中断');
    } else {
      hotkey();
      await ready();
      await copy();
      await folded();
    }
    assert.equal(writes,focus?6:5);
    assert.equal(fixture.launches.length+fixture.copies.length+fixture.transport.calls.length+fixture.board.reads,0);
    await open();
    await click('#capture-toggle');
    await press('#capture-confirm');
    await until(async()=>/仅记录新内容/.test(await read('#buffer')),'替身采集未就绪');
    const picture=bytes=>new fixture.adapters.ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})});
    let different=false,observed=false;
    fixture.adapters.writeFixture=writer(async items=>{
      const sent=Buffer.from(await (await items[0].getType('image/png')).arrayBuffer());
      different=!sent.equals(png);
      fixture.board.items=[picture(png)];
      await actual(items);
    });
    const before=fixture.board.reads;
    await press(second+' .copy');
    await folded();
    assert.ok(different,'需要字节不同的同图');
    await until(()=>fixture.board.reads>=before+4,'未采样重编码图片');
    await open();
    assert.doesNotMatch(await read('#buffer'),/已采集|解码失败|无法显示/);
    assert.equal(await run('document.querySelectorAll(".clip-item").length'),2);
    // 系统已拿到图片但写回尚未答复。用户此时删除该行，首份异编码回读不能使它复活。
    let finishWrite;
    fixture.adapters.writeFixture=writer(async items=>{
      await actual(items);
      return new Promise(resolve=>{finishWrite=resolve;});
    });
    await press(row);
    await until(()=>!!finishWrite,'未进入等待写回');
    await click('.clip-item [aria-label="移除"]');
    assert.equal(await run('document.querySelectorAll(".thumbnail").length'),0);
    const paused=fixture.board.reads;
    finishWrite();
    await until(()=>fixture.board.reads>=paused+3,'写回应答后未继续采样');
    assert.equal(await mode(),'peek');
    assert.equal(await run('document.querySelectorAll(".thumbnail").length'),0);
    assert.doesNotMatch(await read('#buffer'),/解码失败|无法显示/);
    await click('#undo-clip');
    await until(thumbnailReady,'手动撤销未恢复图片');
    console.log('PASS 在途写回期间删除图片，重编码回读未复活条目，主动撤销仍可恢复');
    fixture.adapters.writeFixture=writer(async items=>{
      fixture.board.items=[picture(pngFixture(45))];
      observed=true;
      await actual(items);
    });
    await press(row);
    await folded();
    assert.equal(observed,true);
    await until(()=>run('document.querySelectorAll(".clip-item").length===3'),'不同像素被误判为同图');
    await open();
    await click('#capture-toggle');
    await until(async()=>await read('#capture-toggle','ariaPressed')==='false','采集未停止');
    assert.equal(writes,focus?9:8);
    console.log('PASS 写回后重编码同图不回采，像素变化正常入库');
    assert.deepEqual(faults,[]);
  } finally {
    privateBoard.dispose();
  }
  console.log('PASS 私有板已释放');
};
