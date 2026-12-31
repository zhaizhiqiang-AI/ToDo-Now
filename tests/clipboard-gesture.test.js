'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../preload-island.js'), 'utf8');

// 单独验证预加载层。页面即便主动调用 copy，也只能在这一次可信控件事件内提交一次。
function fixture() {
  const listeners = [], calls = [];
  let time=100;
  const state = { preview: false, open: true, guide: false };
  const document = {
    activeElement: null,
    hasFocus:()=>!state.blurred,
    addEventListener(type, fn, capture) { listeners.push({type, fn, capture}); },
    querySelector(selector) {
      return state.open && selector.includes(' #clip:not([hidden])') ? {} : null;
    },
    getElementById(id) {
      return { hidden: id === 'clip-preview' ? !state.preview : !state.guide };
    }
  };
  let api;
  const electron = {
    contextBridge: { exposeInMainWorld(key, value) { assert.equal(key,'islandAPI'); api=value; } },
    ipcRenderer: { invoke(...args) { calls.push(args); return Promise.resolve(true); } }
  };
  runInNewContext(source, {document,navigator:{userActivation:{isActive:true}},performance:{now:()=>time},
    require(name) { assert.equal(name,'electron'); return electron; }});
  async function input(id, changes={}, expected=false) {
    const target={id,dataset:{},closest(selector) {
      if (selector==='#rows .copy' && id==='row-copy') return this;
      if (selector==='#copy-preview' && id==='copy-preview') return this;
      return null;
    }};
    document.activeElement=changes.unfocused ? {} : target;
    const event={type:'keydown',key:'Enter',isTrusted:true,eventPhase:2,target,...changes};
    const dispatch=phase=>listeners.filter(x=>x.type===event.type && !!x.capture===phase).forEach(x=>x.fn(event));
    calls.length=0;
    dispatch(true);
    assert.equal(await api.copy('合成条目'),expected,id+' '+JSON.stringify(changes));
    assert.equal(await api.copy('重复调用'),false);
    dispatch(false);
    event.eventPhase=0;
    assert.equal(await api.copy('迟到调用'),false);
    assert.deepEqual(calls,expected ? [['todo-now:copy','合成条目']] : []);
  }
  function key(changes={}) {
    const event={key:'Escape',type:'keydown',isTrusted:true,target:{closest:()=>null},...changes};
    listeners.filter(x=>x.type==='keydown' && x.capture).forEach(x=>x.fn(event));
  }
  return {state,input,key,api,calls,advance:ms=>time+=ms};
}

test('回焦仅消费一次本页真实 Esc，拒绝超时、组合键、长按、脚本、失焦和其他页面',()=>{
  const {state,key,api,calls,advance}=fixture();
  function fold(expected) {
    api.mode('live',false,true);
    assert.deepEqual(calls.pop(),['todo-now:mode','live',false,expected]);
  }
  fold(false);
  key(); advance(350); fold(true); fold(false);
  key(); advance(1000); fold(false);
  key(); key({key:'ArrowDown'}); fold(false);
  key(); api.mode('peek'); fold(false);
  for(const props of [{isTrusted:false},{isComposing:true},{repeat:true},{ctrlKey:true},
    {metaKey:true},{shiftKey:true},{altKey:true}]) { key(props); fold(false); }
  state.blurred=true; key(); fold(false);
  state.blurred=false; state.open=false; key(); fold(false);
});

test('仅允许在当前焦点的搜索、预览正文或复制键上使用对应确认键',async()=>{
  const {state,input}=fixture();
  for (const preview of [false,true]) {
    state.preview=preview;
    const button=preview?'copy-preview':'row-copy', field=preview?'clip-content':'entry';
    await input(button,{},true);
    await input(button,{metaKey:true},true);
    await input(button,{type:'click',detail:1},true);
    await input(field,{metaKey:true},true);
    await input(field);
    for (const id of ['back-to-clips','shortcut-toggle','capture-toggle','clear-clips',
      preview?'entry':'clip-content',preview?'row-copy':'copy-preview']) await input(id,{metaKey:true});
  }
});

test('不在焦点、修饰键不符、组合输入、重复按键、脚本事件、关闭窗口和确认页均不能写入',async()=>{
  const {state,input}=fixture();
  for(const key of ['shiftKey','altKey','ctrlKey']) {
    await input('row-copy',{[key]:true});
    await input('entry',{metaKey:true,[key]:true});
    await input('row-copy',{type:'click',detail:1,[key]:true});
  }
  for(const props of [{unfocused:true},{repeat:true},{isComposing:true},{isTrusted:false},
    {key:' '},{type:'click',detail:2},{type:'click',detail:1,metaKey:true}]) await input('row-copy',props);
  state.guide=true;
  await input('entry',{metaKey:true});
  state.guide=false;
  state.open=false;
  await input('row-copy',{});
});
