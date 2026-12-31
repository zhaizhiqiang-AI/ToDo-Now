'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {setTimeout:sleep} = require('node:timers/promises');
const {pngFixture} = require('./clipboard-fixtures');

module.exports = async ({app,win,profile,faults,fixture,revealTool,feeds}) => {
  const wc = win.webContents;
  const run = script => wc.executeJavaScript(script,true);
  const target = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const read = (selector,key='textContent') => run(target(selector)+'.'+key);
  const click = selector => read(selector,'click()');
  async function until(condition,label,timeout=4000) {
    const deadline = Date.now()+timeout;
    while (Date.now()<deadline) {
      if (await run(condition)) return;
      await sleep(25);
    }
    const state = await run(`({
      mode:document.querySelector('#island').dataset.mode,focused:document.activeElement.className,
      previewHidden:document.querySelector('#clip-preview').hidden,
      canvas:!!document.querySelector('#clip-content canvas'),
      pending:document.querySelector('#clip-content').textContent.includes('正在显示'),
      failed:document.querySelector('#clip-content').textContent.includes('预览失败')
    })`);
    throw Error(label+' '+JSON.stringify({state,faults}));
  }
  const send = (kind,id,value,expected='') => {
    const out = spawnSync(require('../package.json').cli,[kind,id],{
      cwd:process.env.HOME,env:{HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,PATH:''},
      input:JSON.stringify(value),encoding:'utf8',timeout:3500});
    assert.equal(out.status,0);
    assert.equal(out.stderr,'');
    assert.equal(out.stdout,expected);
  };
  async function activate(selector) {
    const point = await run(`(() => {
      const el=${target(selector)},b=el.getBoundingClientRect();
      const x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2);
      return el.contains(document.elementFromPoint(x,y)) ? {x,y}:null;
    })()`);
    assert.ok(point,'未命中可见控件 '+selector);
    for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({...point,type,button:'left',clickCount:1});
  }
  async function toggle(id,enabled) {
    const selector='[data-feed="'+id+'"]';
    await activate(selector);
    await until(target(selector)+'.ariaPressed==="'+enabled+'"','接收启停失败');
    assert.equal(feeds.samples()[id].enabled,enabled);
  }
  assert.equal(app.getPath('userData'),profile);
  assert.equal(app.isPackaged,false);
  assert.equal(wc.session.getStoragePath(),null);
  assert.ok(!win.isVisible() && !win.isFocused());
  const phase = process.env.TODO_NOW_RECOVERY_TEST;
  if (!phase) assert.equal((await run('window.islandAPI.usage()')).state,'missing');
  revealTool('quota');
  wc.send('todo-now:hover',true);
  await sleep(500);
  if(phase) return require('./recovery')({app,wc,fixture,profile,feeds,phase,read,click,run,until,send,toggle,activate,faults});
  if(require('../package.json').minutes) {
    return require('./stability')({app,win,profile,faults,fixture,revealTool,feeds,wc,run,read,click,
      until,send,activate,toggle});
  }
  const earUpdates=[];
  const trackEars=(event,...sides)=>{ if(event.sender===wc) earUpdates.push(sides); };
  const {ipcMain}=require('electron');
  ipcMain.on('todo-now:ears',trackEars);
  const universal=await run('!!document.querySelector("[data-provider=provider]")');
  assert.equal(universal,true);
  assert.doesNotMatch(await read('#island'),/Claude|恢复接收|状态栏/i);
  assert.equal(await run('document.querySelectorAll("#meters .quota-card").length'),1);
  assert.deepEqual(await run('Array.from(document.querySelectorAll("[data-feed]"),b=>b.dataset.feed)'),['codex']);
  assert.equal(await read('#ear-balance','hidden'),true);
  // 第九版起随包提供显示偏好。用包内模块判定版本，避免控件意外缺失时跳过检查。
  const display=fs.existsSync(require('node:path').join(__dirname,'../main/display-preferences.js'));
  const hasCodex=fs.existsSync(require('node:path').join(__dirname,'../main/codex-account.js'));
  const preferences=()=>require('../main/display-preferences').createDisplayPreferences(profile).sample();
  const option=(key,value)=>'#alert-settings button[data-display="'+key+'"][data-choice="'+value+'"]';
  async function choose(key,value) {
    const button=option(key,value);
    await activate(button);
    await until(target(button)+'.ariaPressed==="true"','显示偏好未生效 '+key+' '+value);
  }
  const backFromBalance=async()=>{ await click('#balance-back'); await click('#source-back'); };
  if (display) {
    assert.deepEqual(preferences(),{codex:true,balance:'island'});
    assert.equal(await read('#ear-codex','hidden'),false);
    assert.equal(await read('#ear-balance .ear-value'),'—');
    await click('#alert-config');
    for (const [key,value] of [['codex',true],['balance','island']]) {
      assert.equal(await read(option(key,value),'ariaPressed'),'true');
    }
    await click(option('codex',false));
    await click(option('balance','off'));
    await sleep(100);
    assert.equal(fs.existsSync(require('node:path').join(profile,'display-preferences.json')),false);
    assert.equal(await read('#ear-codex','hidden'),false);
    await click('#alert-config');
  }
  const settings=async()=>{
    if (universal) {
      await click('#source-state');
      await click('#balance-config');
    } else await click('#balance-open');
  };
  if (require('../package.json').hasBalance) {
    const account = quota=>send('snapshot','aihubmix',quota===null ? {updatedAt:Date.now(),success:false}
      : {updatedAt:Date.now(),success:true,data:{quota}});
    const mode = value=>until('document.querySelector("#island").dataset.mode==="'+value+'"','模式未切换到 '+value,6000);
    const amount = value=>until('document.querySelector("#balance-usd").textContent==="'+value+'"','账户快照未刷新',5200);
    let attempts=0;
    account(6250000);
    assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
    await settings();
    if (await run('!!document.querySelector("#balance-online")')) {
      const hasReceipt=await run('typeof window.islandAPI.onBalanceReceipt==="function"');
      // 预发页面和独立输入页均来自包内。第一个请求等待中止，第二个只返回合成响应。
      const {BrowserWindow}=require('electron');
      const {EventEmitter}=require('node:events');
      let aborted=0;
      fixture.accountRequest=(_url,_options,respond)=>{
        const req=new EventEmitter();
        req.end=()=>{
          if (++attempts===1 || !display) return;
          const res=Object.assign(new EventEmitter(),{
            statusCode:attempts===4?403:200,headers:{'content-type':'application/json'},complete:true,destroy(){}
          });
          respond(res);
          res.emit('data',Buffer.from(JSON.stringify({success:true,data:{quota:10750000,account:'EXCLUDED'}})));
          res.emit('end');
        };
        req.destroy=()=>aborted++;
        return req;
      };
      async function submitSynthetic(fold=false) {
        await activate('#balance-online');
        const end=Date.now()+3500;
        let child;
        while (Date.now()<end) {
          child=BrowserWindow.getAllWindows().find(item=>item!==win)?.webContents;
          if (child?.getURL().endsWith('/account.html') && !child.isLoading()) break;
          await sleep(30);
        }
        assert.ok(child && child.session!==wc.session && child.session.getStoragePath()===null);
        assert.equal(await child.executeJavaScript('document.querySelector("#manage").type'),'password');
        await child.executeJavaScript('document.querySelector("#manage").focus()');
        await child.insertText('synthetic-only');
        if (fold) {
          await click('#fold');
          await mode('live');
          assert.equal(await read('#balance-guide','hidden'),true);
        }
        const p=await child.executeJavaScript(`(()=>{
          const r=document.querySelector("#confirm").getBoundingClientRect();
          return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
        })()`);
        for (const type of ['mouseDown','mouseUp']) child.sendInputEvent({...p,type,button:'left',clickCount:1});
      }
      await submitSynthetic();
      await until('document.querySelector("#balance-state").dataset.state==="pending"','预发替身未收到查询');
      assert.equal(attempts,1);
      await click('#balance-back');
      await click('#source-back');
      await click('#source');
      await click('#source');
      assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
      assert.equal(aborted,1);
      await settings();
      if (hasReceipt) {
        await until(target('#balance-state')+'.textContent==="查询中断"','模拟中断未记录查询步骤');
        assert.match(await read('#balance-time'),/切换模拟/);
      }
      console.log('PASS 预发独立输入、查询替身等待、模拟中断且未回退本机快照');
      if (display) {
        await submitSynthetic(hasReceipt);
        await amount('$21.50');
        if (hasReceipt) {
          await mode('peek');
          await until('!'+target('#balance-guide')+'.hidden','收起后没有再打开余额结果页');
          assert.equal(await read('#balance-state'),'在线余额');
        }
        const result=await run('window.islandAPI.usage()');
        assert.equal(result.balance.online,true);
        assert.doesNotMatch(JSON.stringify(result),/EXCLUDED|synthetic-only/);
        await backFromBalance();
        assert.equal(await read('#ear-balance .ear-value'),'$21.50');
        await click('#alert-config');
        await choose('balance','off');
        await amount('—');
        assert.equal(await read('#ear-balance .ear-value'),'—');
        await choose('balance','island');
        await click('#alert-config');
        assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
        assert.equal(attempts,2);
        await settings();
        if (hasReceipt) {
          await submitSynthetic();
          await amount('$21.50');
          fixture.power.emit('suspend');
          fixture.power.emit('resume');
          await amount('—');
          const stopped=await run('window.islandAPI.usage()');
          assert.deepEqual(stopped.interruptions.balance,{reason:'suspend',phase:'ready'});
          assert.deepEqual(stopped.balance,{state:'off'});
          assert.doesNotMatch(JSON.stringify(stopped),/EXCLUDED|synthetic-only|10750000/);
          assert.equal(await read('#ear-balance .ear-value'),'—');
          await settings();
          assert.equal(await read('#balance-state'),'余额已清除');
          assert.match(await read('#balance-time'),/系统休眠/);
          await submitSynthetic(true);
          await until(target('#balance-state')+'.textContent==="管理密钥无效或无权限"','鉴权错误未显示');
          await mode('peek');
          assert.equal(await read('#balance-guide','hidden'),false);
          assert.equal(await read('#balance-usd'),'—');
          fixture.power.emit('lock-screen');
          fixture.power.emit('unlock-screen');
          await until(target('#balance-state')+'.dataset.state==="off"','鉴权错误后锁屏未停用');
          await settings();
          assert.equal(await read('#balance-state'),'管理密钥无效或无权限');
          assert.match(await read('#balance-time'),/锁屏/);
          assert.equal(attempts,4);
          console.log('PASS 主面板收起后恢复余额结果页、休眠撤下金额、锁屏保留鉴权失败类别且未重试');
        }
        console.log('PASS AIHubMix 独立输入、进程内合成响应、关闭撤下金额且重显不查询');
      }
    }
    if (universal) {
      await click('[data-provider="provider"]');
      assert.equal(await read('#balance-online','hidden'),true);
      send('snapshot','provider',{updatedAt:Date.now(),success:true,usdMicros:13500001});
      await activate('#balance-toggle');
      await amount('$13.500001');
      send('snapshot','provider',{updatedAt:Date.now(),success:true,usdMicros:4999999});
      await click('#balance-refresh');
      await amount('$4.999999');
      assert.match(await read('#toast'),/服务商 余额低于 \$5/);
      await click('#toast');
      await activate('#balance-toggle');
      await amount('—');
      await click('[data-provider="aihubmix"]');
      console.log('PASS 随包通用余额快照、微美元、低余额提醒及切换来源');
    }
    await activate('#balance-toggle');
    await amount('$12.50');
    if (display) {
      const before=attempts;
      await backFromBalance();
      assert.equal(await read('#ear-balance .ear-value'),'$12.50');
      assert.match(await read('#meters #balance-open'),/AIHubMix.*\$12\.50/);
      await click('#alert-config');
      await choose('balance','card');
      assert.equal(await read('#ear-balance .ear-value'),'—');
      assert.doesNotMatch(await read('#ear-balance','title'),/\$12\.50/);
      assert.match(await read('#meters #balance-open'),/\$12\.50/);
      assert.deepEqual(preferences(),{codex:true,balance:'card'});
      await choose('balance','off');
      await amount('—');
      assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
      assert.doesNotMatch(await read('#meters'),/\$12\.50/);
      assert.deepEqual(preferences(),{codex:true,balance:'off'});
      await choose('balance','island');
      await click('#alert-config');
      assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
      assert.equal(await read('#ear-balance .ear-value'),'—');
      assert.doesNotMatch(await read('#meters'),/\$12\.50/);
      assert.equal(attempts,before);
      await settings();
      await activate('#balance-toggle');
      await amount('$12.50');
      console.log('PASS 初始显示、拒绝脚本改偏好、独立账户余额、仅卡片、关闭并重显不重启查询');
    } else assert.equal(await read('#ear-balance .ear-value'),'—');
    await click('[data-tab="focus"]');
    await run('document.querySelector("#minutes").value="0:02"');
    await click('#apply-time');
    await click('#toggle');
    await click('#fold');
    await mode('live');
    await mode('alert');
    account(2250000);
    await amount('$4.50');
    assert.match(await read('#island-alert span'),/专注完成/);
    await click('#island-alert');
    await mode('peek');
    await until('!document.querySelector("#toast").hidden','待处理余额提醒丢失');
    assert.match(await read('#toast'),/AIHubMix.*\$5/);
    await click('#toast');
    await click('#fold');
    await mode('live');
    account(125000);
    await mode('alert');
    assert.match(await read('#island-alert span'),/AIHubMix.*\$1/);
    await click('#island-alert');
    await mode('peek');
    assert.equal(await read('#balance-guide','hidden'),false);
    await amount('$0.25');
    account(null);
    await click('#balance-refresh');
    await amount('—');
    assert.equal(await read('#balance-state','dataset.state'),'failed');
    await click('#balance-back');
    await click('#source-back');
    await click('#source');
    await click('#source');
    assert.equal((await run('window.islandAPI.usage()')).balance.state,'off');
    await sleep(250);
    console.log('PASS 预发账户快照、自动检查、专注提醒优先、两档低余额、点击跳转、失败撤下和模拟停用');
  }
  const time = Date.now(),reset = time+600000;
  const period = used => ({used_percent:used,resets_at:reset});
  send('snapshot','codex',{updatedAt:time,rate_limits:{primary:period(42),secondary:period(10)}});
  await until(`document.querySelector('#ear-codex .ear-value').textContent==='58%'`,'快照未刷新',5000);
  if (hasCodex) {
    let reads=0;
    // 同一屏幕尺寸比较在线查询与切回本地快照后的收起状态。
    const {getIslandLayout}=require('../main/layout');
    const folded=getIslandLayout({bounds:{x:0,y:0,width:1440,height:900},workArea:{y:33}},
      'live',{left:true,right:false},185);
    assert.equal(folded.hotRect.width,237);
    async function foldCodex() {
      await click('#fold');
      await until(target('#island')+'.dataset.mode==="live"','额度面板未能收起');
      wc.send('todo-now:layout',folded.metrics);
      await sleep(350);
      assert.equal(await run('document.querySelector("#strip").offsetWidth'),185);
      assert.equal(await run('document.querySelector("#ear-codex").offsetWidth'),52);
    }
    const row=usedPercent=>({usedPercent,resetsAt:Math.floor(Date.now()/1000)+2300,windowDurationMins:300});
    fixture.codexRequest=async()=>++reads===1 ? {result:{rateLimitsByLimitId:{codex:{primary:row(36)}}}} : {error:'network'};
    await click('#codex-open');
    await click('#codex-live');
    assert.equal(reads,0);
    await activate('#codex-live');
    await until(target('#codex-state')+'.dataset.state==="ready"','在线读取未就绪');
    assert.equal(await read('#codex-at-label'),'首次查询');
    assert.equal(await read('#ear-codex .ear-value'),'64%');
    {
      const rowTime='#meters .quota-card:has(#codex-open) .quota-row time[data-reset]';
      const shown=await read(rowTime);
      assert.match(shown,/^38分\d+秒后重置$/);
      assert.match(await read('#ear-codex','title'),/后重置/);
      await until(target(rowTime)+'.textContent!=='+JSON.stringify(shown),'重置倒计时未随时间变化');
      const original=(await run('window.islandAPI.usage()')).codexAccount;
      await foldCodex();
      assert.ok(await run(`(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const ear=rect('#ear-codex'), glyph=rect('#ear-codex .ear-glyph'), amount=rect('#ear-codex .ear-value');
        const core=rect('#strip');
        return ear.width===52 && ear.height===33 && core.width===185 && ear.right===core.left &&
          core.right-ear.left===237 && ear.left>=0 && ear.bottom<=innerHeight &&
          !document.querySelector('#ear-codex time') && !rect('#ear-codex small').width &&
          getComputedStyle(document.querySelector('#ear-codex .ear-glyph')).color==='rgb(163, 163, 163)' &&
          [glyph,amount].every(b=>b.width>0 && b.height>0 && b.left>=ear.left+3 && b.right<=ear.right-3 &&
            b.top>=ear.top && b.bottom<=ear.bottom) && glyph.right+2<=amount.left &&
          Math.abs(amount.top+amount.height/2-glyph.top-glyph.height/2)<1;
      })()`),'收起时左侧只保留小图标和百分比，同行居中并留出安全间距');
      const failures=await run(`(()=>{
        const copy=document.querySelector('#island').cloneNode(false);
        copy.style.visibility='hidden';
        const left=document.querySelector('#ear-codex').cloneNode(true);
        const right=document.querySelector('#ear-balance').cloneNode(true);
        right.hidden=false;
        copy.append(left,right);
        document.body.append(copy);
        const errors=[];
        function fits(element,name) {
          const box=element.getBoundingClientRect();
          const parts=[...element.children].filter(el=>!el.classList.contains('progress-edge'))
            .map(el=>el.getBoundingClientRect()).filter(b=>b.width);
          if(!parts.length || parts.some(b=>b.left<box.left+2 || b.right>box.right-2 ||
            b.top<box.top+3 || b.bottom>box.bottom-3)) errors.push(name);
        }
        try {
          copy.style.setProperty('--menubar-h','24px');
          const number=left.querySelector('.ear-value'), glyph=left.querySelector('.ear-glyph');
          const label=left.querySelector('small');
          for (const [origin,text] of Object.entries({online:'在线',local:'本地',feed:'上报',demo:'模拟'})) {
            left.dataset.origin=origin;
            label.textContent=text;
            if((label.offsetWidth>0)!==(origin!=='online') || (glyph.offsetWidth>0)!==(origin==='online'))
              errors.push('来源 '+origin);
            for (const value of ['0%','<1%','64%','100%']) {
              number.textContent=value;
              fits(left,origin+' '+value);
            }
          }
          delete left.dataset.reset;
          left.dataset.level='unknown';
          left.dataset.origin='online';
          label.textContent='待查';
          if(number.offsetWidth || !label.offsetWidth) errors.push('未知额度');
          fits(left,'待查');
          for (const cash of ['$0.01','<$0.01','$999.99','$999.9K']) {
            right.querySelector('.ear-value').textContent=cash;
            right.dataset.wide=String(cash.length>5);
            fits(right,cash);
          }
          const dot=document.querySelector('#capture-dot').cloneNode(true);
          copy.append(dot);
          copy.dataset.capturing='true';
          for(const showLeft of [true,false]) for(const showRight of [true,false]) {
            left.hidden=!showLeft;
            right.hidden=!showRight;
            const b=dot.getBoundingClientRect(), core=document.querySelector('#strip').getBoundingClientRect();
            const css=getComputedStyle(copy), edge=name=>parseFloat(css.getPropertyValue(name));
            if(b.width<5 || b.top<copy.getBoundingClientRect().top ||
              b.left<core.left-edge('--left-ear-w') || b.right>core.right+edge('--right-ear-w') ||
              !(b.right<=core.left || b.left>=core.right)) errors.push('采集点 '+showLeft+' '+showRight);
          }
        } finally { copy.remove(); }
        return errors;
      })()`);
      assert.deepEqual(failures,[]);
      console.log('PASS 237 × 33 单行，短菜单栏 16 组来源和余量、待查、4 组金额及 4 种显隐组合的采集点');
      const compact=await read(rowTime);
      await until(target(rowTime)+'.textContent!=='+JSON.stringify(compact),'收起后重置时间未更新');
      assert.equal(await read('#ear-codex .ear-value'),'64%');
      assert.equal(win.isVisible(),false);
      const image=await wc.capturePage();
      assert.ok(!image.isEmpty());
      fs.writeFileSync(require('node:path').join(profile,'codex-fold.png'),image.toPNG(),{flag:'wx',mode:0o600});
      revealTool('quota');
      await until(target('#island')+'.dataset.mode==="peek"','未重新展开额度面板');
      if (!(await read('#codex-guide','hidden'))) await click('#source-back');
      await until(target(rowTime)+'.offsetWidth>0','未能在展开页查看倒计时');
      assert.ok(await run(`(()=>{
        const time=${target(rowTime)}, amount=time.closest('.quota-row').querySelector('strong');
        return time.getBoundingClientRect().left>amount.getBoundingClientRect().right &&
          time.scrollWidth<=time.clientWidth+1 && time.textContent.endsWith('后重置');
      })()`),'展开后倒计时应完整显示在百分比后面');
      await click('#codex-open');
      await until('!'+target('#codex-guide')+'.hidden','重新展开后未能查看查询状态');
      await sleep(300);
      assert.deepEqual((await run('window.islandAPI.usage()')).codexAccount,original);
      assert.equal(reads,1);
      console.log('PASS 收起时只显示合成额度与图标，展开后行尾倒计时继续更新，重开不重查');
    }
    assert.ok((await run('window.islandAPI.usage()')).codexAccount.next);
    await activate('#codex-stop');
    await until(target('#ear-codex .ear-value')+'.textContent==="58%"','主动停止未恢复明确标记的快照');
    assert.equal(await read('#codex-at-label'),'最近查询');
    assert.equal(await read('#codex-at'),'—');
    await foldCodex();
    assert.equal(await read('#ear-codex small'),'本地');
    assert.ok(await read('#ear-codex small','offsetWidth')>0,'回退快照后必须看得见本地标记');
    assert.equal(await run('document.querySelector("#ear-codex .ear-glyph").offsetWidth'),0);
    assert.match(await read('#ear-codex','ariaLabel'),/本地.*58%.*后重置/);
    assert.equal(reads,1);
    const localImage=await wc.capturePage();
    fs.writeFileSync(require('node:path').join(profile,'local-fold.png'),localImage.toPNG(),{flag:'wx',mode:0o600});
    revealTool('quota');
    await until(target('#island')+'.dataset.mode==="peek"','本地标记复验后未能展开');
    if (await read('#codex-guide','hidden')) await click('#codex-open');
    await sleep(300);
    console.log('PASS 在线 64% 停止后切回 58% 合成快照，收起仍可见本地标记，未额外查询');
    await activate('#codex-once');
    await until(target('#codex-state')+'.dataset.state==="failed"','网络错误未标注');
    assert.equal(await read('#ear-codex .ear-value'),'—');
    assert.equal(await run('document.querySelector("#ear-codex").hasAttribute("data-reset")'),false);
    assert.doesNotMatch(await read('#ear-codex','title'),/后重置/);
    console.log('PASS 查询失败撤下旧额度和重置时间');
    assert.equal((await run('window.islandAPI.usage()')).data?.codex,undefined);
    await activate('#codex-stop');
    await until(target('#codex-state')+'.dataset.state==="off"','未停止查询');
    await click('#source-back');
    assert.equal(reads,2);
    console.log('PASS 预发 Codex 账户自动及单次读取、错误不回填本机快照、主动关闭恢复，传输为替身');
  }
  if (display) {
    await click('#alert-config');
    await choose('codex',false);
    assert.equal(await read('#ear-codex','hidden'),true);
    assert.equal(await read('#ear-codex .ear-value'),'');
    assert.equal(await read('#meters','childElementCount'),1);
    assert.doesNotMatch(await read('#meters'),/Codex|58%/);
    assert.match(await read('#meters'),/暂无显示中的额度/);
    await choose('balance','card');
    assert.deepEqual(preferences(),{codex:false,balance:'card'});
    await choose('codex',true);
    assert.equal(await read('#ear-codex','hidden'),false);
    assert.equal(await read('#meters','childElementCount'),1);
    assert.equal(await read('#ear-codex .ear-value'),'58%');
    assert.match(await read('#meters'),/Codex.*58%/);
    await choose('balance','island');
    assert.deepEqual(preferences(),{codex:true,balance:'island'});
    await click('#alert-config');
    console.log('PASS Codex 刘海与卡片同步隐藏和恢复、独立偏好从隔离目录重载');
  }
  await click('#source-state');
  await click('#feed-config');
  {
    await click('#feed-help');
    assert.equal(await read('#feed-setup','hidden'),true);
    await activate('#feed-help');
    await until('!document.querySelector("#feed-setup").hidden','可信点按未打开接入说明');
    assert.equal(await read('#setup-command','readOnly'),true);
    assert.match(await read('#setup-info'),hasCodex ? /在线查询/ : /桌面端未直连/);
    assert.match(await read('#setup-command','value'),/usage-hook\.js' codex$/);
    assert.match(await read('#setup-info'),/token_count/);
    await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
    assert.equal(await read('#setup-command','value'),'');
    assert.equal(await read('#feed-guide','hidden'),false);
    assert.equal(fs.readdirSync(profile).some(f=>f.endsWith('.fifo')),false);
  }
  await toggle('codex',true);
  if (display) {
    await click('#source-back');
    await click('#alert-config');
    await choose('codex',false);
    assert.equal(feeds.samples().codex.enabled,false);
    assert.deepEqual(Object.keys(feeds.samples()),['codex']);
    await choose('codex',true);
    assert.equal(feeds.samples().codex.enabled,false);
    await click('#alert-config');
    await click('#source-state');
    await click('#feed-config');
    await toggle('codex',true);
    console.log('PASS 隐藏 Codex 仅停用对应接收，重新显示后需主动恢复接收');
  }
  {
    assert.equal(await read('#feed-codex','dataset.state'),'waiting');
    send('hook','codex',{type:'event_msg',timestamp:time-500,
      payload:{type:'token_count',rate_limits:{primary:period(99),secondary:period(100)}}});
    await until('document.querySelector("#feed-codex").dataset.state==="file"','较早上报没有标明快照优先');
    assert.equal(await read('#ear-codex .ear-value'),'58%');
    assert.equal(await read('#toast','hidden'),true);
    send('hook','codex',{type:'event_msg',timestamp:Date.now(),payload:{type:'token_count',
      info:{model_context_window:100,last_token_usage:{total_tokens:100}}}});
    await until(target('#feed-codex')+'.dataset.state==="context"','未识别上下文');
    assert.equal(await read('#toast','hidden'),true);
    await sleep(80);
    const resetsAt=Math.floor(reset/1000);
    send('hook','codex',{method:'account/rateLimits/updated',params:{rateLimits:{
      limitId:'codex',planType:'SYNTHETIC-EXCLUDE',primary:{usedPercent:33,windowDurationMins:300,resetsAt},
      secondary:{usedPercent:15,windowDurationMins:10080,resetsAt}}}});
    await until('document.querySelector("#ear-codex .ear-value").textContent==="67%"','App Server 合成通知未展示');
    assert.equal(await read('#ear-codex small'),'上报');
    assert.ok(await read('#ear-codex small','offsetWidth')>0);
    assert.match(await read('#ear-codex','ariaLabel'),/上报.*67%.*后重置/);
    assert.equal(feeds.samples().codex.data.codex.primary.resets_at,resetsAt*1000);
    assert.doesNotMatch(JSON.stringify(feeds.samples()),/SYNTHETIC-EXCLUDE/);
    console.log('PASS 包内命令收到合成 App Server 通知，界面显示余量');
    console.log('PASS 上报入口只读、返回清除命令、较早事件不覆盖快照、上下文用满不触发额度耗尽');
  }
  const submit = used => send('hook','codex',{type:'event_msg',timestamp:Date.now(),
    payload:{type:'token_count',rate_limits:{primary:period(used),secondary:period(7)}}});
  submit(55);
  await until(target('#ear-codex .ear-value')+'.textContent==="45%"','管道未刷新');
  assert.match(await read('#source-list'),/独立上报事件/);
  assert.equal(await run('!!document.querySelector(".api-tokens")'),false);
  submit(99.999);
  await until(`document.querySelector('#ear-codex .ear-value').textContent==='<1%'`,'小于 1% 显示异常');
  assert.doesNotMatch(await read('#toast'),/已用尽/);
  submit(100);
  await until(`!document.querySelector('#toast').hidden && document.querySelector('#toast').textContent.includes('已用尽')`,'没有耗尽提醒');
  await click('#toast');
  await toggle('codex',false);
  assert.equal(await read('#ear-codex .ear-value'),'58%');
  assert.equal(await read('#ear-balance .ear-value'),'—');
  assert.equal(fs.readdirSync(profile).some(f=>f.endsWith('.fifo')),false);
  console.log('PASS 预发命令送达隐藏界面，快照、独立转发、临界值、耗尽提醒、停用回退');

  revealTool('clip');
  await sleep(420);
  await run(`window.pasteFixture = () => {
    const data=new DataTransfer();
    const bytes=Uint8Array.from(atob('${pngFixture().toString('base64')}'),c=>c.charCodeAt(0));
    data.items.add(new File([bytes],'fixture.png',{type:'image/png'}));
    document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
  }; undefined`);
  const loops=40;
  let maxMs=0;
  for(let i=0;i<loops;i++) {
    await run('window.oldRow=document.querySelector(".clip-item"); window.pasteFixture()');
    // 相同图片保留 ID，用 DOM 行更新和缩略图就绪证明本次解码完成。
    await until(`document.querySelector('.thumbnail')?.naturalWidth === 32 &&
      document.querySelector('.clip-item') !== window.oldRow`,'重新导入 PNG 失败 '+i);
    if(!i) await click('.clip-item [aria-label="收藏"]');
    assert.equal(await run('document.querySelectorAll(".clip-item").length'),1);
    assert.equal(await read('.clip-item [aria-pressed]','ariaPressed'),'true');
    for (let step=0;step<3;step++) await click('#clip-filter');
    assert.equal(await read('.clip-item','dataset.kind'),'image');
    await run(`document.querySelector('#entry').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`);
    assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
    const start=Date.now();
    assert.equal(await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}))`),false);
    await until(`document.querySelector('#clip-content canvas')?.height===24`,'空格图片预览失败 '+i);
    assert.equal(await read('#clip-content canvas','width'),32);
    maxMs=Math.max(maxMs,Date.now()-start);
    await run(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
    assert.equal(await read('#clip-preview','hidden'),true);
    assert.equal(await read('#clip-content','childElementCount'),0);
    await click('#clip-filter');
  }
  console.log('PASS PNG 重复粘贴、收藏、筛选、方向键、空格预览和 Esc',loops,'轮，最长观察等待',maxMs,'ms');
  // 手动重复粘贴未解码完时，用户筛选并选中原图。在方向键与空格之间完成异步重绘。
  await run(`document.querySelector('#entry').focus();
    const originalBitmap = window.createImageBitmap;
    window.createImageBitmap = file => new Promise(resolve=>{
      window.resumeImport=()=>{window.createImageBitmap=originalBitmap;resolve(window.createImageBitmap(file))};
    });
    window.pasteFixture();`);
  await until('typeof window.resumeImport==="function"','没有进入手动导入解码');
  for(let n=0;n<3;n++) await click('#clip-filter');
  await run(`document.querySelector('#entry').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    window.oldRow=document.querySelector('.clip-item'); undefined`);
  assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
  const id=await read('.clip-item','dataset.id');
  await run('window.resumeImport()');
  await until('window.oldRow!==document.querySelector(".clip-item") && document.querySelector(".thumbnail")?.naturalWidth===32',
    '重复图片没有完成刷新');
  const state=await run(`({filter:document.querySelector('#clip-filter').textContent,
    focus:document.activeElement.classList.contains('copy'),
    selected:document.activeElement.closest('.clip-item')?.dataset.id||null,
    favorite:document.querySelector('.clip-item [aria-pressed]').ariaPressed})`);
  await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}))`);
  assert.deepEqual({...state,opened:!(await read('#clip-preview','hidden'))},
    {filter:'图片',focus:true,selected:id,favorite:'true',opened:true},'解码完成后不应打断后续筛选与键盘预览');
  await until('document.querySelector("#clip-content canvas")?.height===24','延迟导入后 PNG 预览失败');
  await click('#back-to-clips');
  assert.equal(await run('document.activeElement.classList.contains("copy")'),true);
  assert.equal(await run('document.activeElement.closest(".clip-item").dataset.id'),id);
  console.log('PASS PNG 延迟解码期间主动切换筛选和键盘选中，重绘后仍能按空格预览收藏项');
  ipcMain.off('todo-now:ears',trackEars);
  const {createIslandPlacement}=require('../main/layout');
  if (createIslandPlacement) {
    assert.ok(earUpdates.every(pair=>pair.length===2 && pair.every(x=>typeof x==='boolean')));
    assert.ok(earUpdates.some(([l,r])=>l && r));
    assert.ok(earUpdates.some(([l,r])=>!l && !r));
    assert.deepEqual(earUpdates.at(-1),[true,false]);
    console.log('PASS 显示偏好和余额状态切换后，热区通道仅传两侧可见性');
    // 只向测试窗口转发真实布局模块发出的消息。显示器、指针及窗口定位均为进程内替身。
    const a={id:0,bounds:{x:0,y:0,width:1440,height:900},workArea:{y:37}};
    const b={id:1,bounds:{x:-1500,y:-900,width:1500,height:900},workArea:{y:-876}};
    let displays=[a,b],point={x:720,y:8},bounds;
    const screen={getAllDisplays:()=>displays,getPrimaryDisplay:()=>a,getCursorScreenPoint:()=>point,
      getDisplayNearestPoint:p=>p.x>=0?a:b};
    const placement=createIslandPlacement({screen,onDetach:()=>wc.send('todo-now:conceal-clips'),
      win:{webContents:wc,isDestroyed:()=>false,setBounds:value=>{bounds=value;},setIgnoreMouseEvents(){}}});
    placement.sync('peek');
    placement.poll(true);
    point={x:-1400,y:-490};
    assert.equal(placement.reveal('clip'),true);
    placement.poll(true);
    await sleep(610);
    assert.equal(await read('#island','dataset.mode'),'peek');
    assert.equal(await read('#entry','value'),'');
    assert.equal(await run('document.activeElement.id'),'entry');
    assert.equal(await read('#clip','hidden'),false);
    assert.ok(bounds.x<0);
    await click('.clip-item .take');
    await until('document.querySelector("#clip-content canvas")?.height===24','跨屏后无法预览图片');
    displays=[a];
    placement.reflow(b.id);
    await until('document.querySelector("#clip").hidden && document.querySelector("#island").dataset.mode==="live"',
      '锚点移除后未遮盖剪贴板');
    assert.equal(bounds.height,37);
    assert.equal(await read('#clip-content','childElementCount'),0);
    assert.equal(await read('#clip-preview','hidden'),true);
    wc.send('todo-now:hover',true);
    await until('document.querySelector("#island").dataset.mode==="peek"','退回主屏后悬停无响应');
    assert.equal(await read('#clip','hidden'),true);
    assert.equal(await read('#quota','hidden'),false);
    assert.equal(await read('.clip-item [aria-pressed]','ariaPressed'),'true');
    console.log('PASS 合成跨屏唤起保留空搜索，移除副屏后撤下 PNG 预览，再悬停只展示额度');
  }
  assert.deepEqual(faults,[]);
  assert.equal(fixture.board.reads+fixture.copies.length+fixture.bindings.size+fixture.launches.length+fixture.transport.calls.length,0);
  assert.ok(!win.isVisible() && !win.isFocused());
  console.log('PASS 隐藏界面收尾，无系统读写或播放调用');
};
