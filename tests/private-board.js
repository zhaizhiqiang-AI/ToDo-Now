'use strict';

// 隔离入口注入的写入适配器。读进程只得到本次板名、类型和待比较的合成字节。
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const path=require('node:path');

function check(condition) {
  if (!condition) throw Error('private-board-unavailable');
}
function limit(type) {
  if (type==='text/plain') return 16*1024;
  if (type==='image/png') return 2*1024*1024;
  throw Error('private-board-type');
}
function isolated() {
  check(process.env.TODO_NOW_PRIVATE_BOARD==='isolated');
}

function createPrivateBoard() {
  isolated();
  const writePrivate=require('./local-private.node');
  const name='local.todonow.test.'+randomBytes(16).toString('hex');
  let disposed=false, writing=false, created=false, written=false;

  async function write(items) {
    isolated();
    check(!disposed && !writing && Array.isArray(items) && items.length===1);
    const [item]=items;
    check(item?.types?.length===1);
    const type=item.types[0], max=limit(type);
    writing=true;
    written=false;
    try {
      const blob=await item.getType(type);
      check(!disposed && blob.size>0 && blob.size<=max);
      const data=Buffer.from(await blob.arrayBuffer());
      isolated();
      check(!disposed && data.length===blob.size && data.length<=max);
      created=true;
      check(writePrivate(name,type,data)===true);
      written=true;
      return true;
    } finally {
      writing=false;
    }
  }

  function verify(type,bytes,editor=false) {
    isolated();
    check(!disposed && !writing && written);
    const max=limit(type);
    const input=type==='text/plain' && typeof bytes==='string' ? Buffer.from(bytes,'utf8') : bytes;
    check(input instanceof Uint8Array && input.byteLength>0 && input.byteLength<=max);
    const args=[name,type];
    if (editor) args.push('--check-editor');
    const result=spawnSync(path.join(__dirname,'local-private-reader'),args,{
      cwd:__dirname, env:{HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,TODO_NOW_PRIVATE_BOARD:'isolated'},
      input, stdio:['pipe','ignore','ignore'], timeout:5000
    });
    if (editor && result.status!==0) throw Error('private-editor-'+type+'-'+result.status);
    check(!result.error && result.status===0);
    return true;
  }

  function dispose() {
    if (disposed) return;
    isolated();
    if (created) check(writePrivate(name,'release',Buffer.alloc(0))===true);
    disposed=true;
  }

  function focusBoard() {
    isolated();
    check(process.env.TODO_NOW_FOCUS_TEST==='yes' && !disposed && !writing && written);
    return name;
  }
  return {write,verify,dispose,focusBoard};
}
module.exports={createPrivateBoard};
