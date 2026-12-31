'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {runInNewContext}=require('node:vm');
const {Item}=require('./clip-cross-app-peer');
const {createFixture}=require('./action-fixtures');
const {pngFixture}=require('./clipboard-fixtures');
const script=require('node:fs').readFileSync(require.resolve('./local-cross-board'),'utf8');

// 只解析测试驱动源码。模块白名单无真实进程、系统剪贴板、原生扩展或 Electron 回退。
async function run(interrupt) {
  const fixture=createFixture(Item), trace=[], logs=[];
  const text='ToDo Now · 合成甲', png=pngFixture();
  let count=0, expected=-1, item;
  const peer=Object.assign(new EventEmitter(),{pid:2,exitCode:null,signalCode:null,
    stdin:new EventEmitter(),stdout:new PassThrough(),kill:()=>trace.push('kill')});
  peer.stdin.write=key=>{
    trace.push(key);
    item=new Item(key==='P'?{'image/png':png}:{'text/plain':key==='T'?text:'baseline'});
    peer.stdout.write(String(++count)+'\n');
    if(key==='P'){peer.stdout.end();peer.exitCode=0;peer.emit('close',0,null);}
  };
  const native={has:fixture.adapters.has,async read(){
    trace.push('read');
    if(interrupt && count===2) count++;
    return [{types:item.types,getType(type){trace.push('unpack');return item.getType(type);}}];
  }};
  function guard(op,value) {
    if(op==='accept') expected=value;
    if(expected<0 || expected!==count) throw Error('synthetic change');
    if(op==='copy' || op==='end') trace.push(value ?? op);
  }
  const modules={
    'node:path':require('node:path'),'node:readline':require('node:readline'),'node:child_process':{spawn:()=>peer},
    '../main/clipboard-capture':require('../main/clipboard-capture'),'../main/actions':require('../main/actions'),
    '../main/system-actions':{systemActions:()=>native},'./local-clipboard.node':guard,'./clipboard-fixtures':{pngFixture},
    electron:{ClipboardItem:Item,nativeImage:{createFromBuffer(bytes){
      assert.deepEqual(bytes,png);
      return {toBitmap:()=>Buffer.alloc(32*24*4),getSize:()=>({width:32,height:24})};
    }}}
  };
  const mod={};
  runInNewContext(script,{module:mod,__dirname:'/trial/hidden-ui/tests',Buffer,Uint8Array,setTimeout,clearTimeout,
    require(name){assert.ok(Object.hasOwn(modules,name));return modules[name];},
    console:{log:s=>logs.push(s)},process:{pid:1,argv:['--adapters-check'],cwd:()=>'/trial/home',
      env:{HOME:'/trial/home',TODO_NOW_BOARD_TRIAL:'synthetic-cross-app-only'}}});
  const task=mod.exports({app:{isPackaged:false,getPath:()=>'/trial/profile'},profile:'/trial/profile',
    win:{isVisible:()=>false,webContents:{session:{getStoragePath:()=>null}}},faults:[],fixture});
  if(interrupt) await assert.rejects(task,{message:'cross-text'});
  else await task;
  assert.deepEqual(logs,Array.from({length:interrupt?1:5},(_,i)=>'PASS cross-'+i));
  assert.deepEqual(trace,['B','read','unpack','T','read',...(interrupt?['kill']:
    ['unpack','P','read','unpack',Buffer.from(text),png,'end'])]);
}

test('内存实测驱动先写基线再读，按序采集与回写两份合成内容，仅返回固定状态',()=>run(false));
test('内存实测驱动第二次读取期间变更立即中止，不再解包、回写或覆盖结束文字',()=>run(true));
