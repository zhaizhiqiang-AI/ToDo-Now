'use strict';

// 仅保存显示选择，文件中没有余额、账号信息、来源地址或联网授权。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const fileName = 'display-preferences.json';
const defaults = { codex:true, balance:'island' };
const hidden = { codex:false, balance:'off', error:true };
const modes = ['island','card','off'];
const maxBytes = 256;

function check(ok) { if (!ok) throw Error('display-preferences'); }
function same(a,b) { return a.dev===b.dev && a.ino===b.ino; }
function directory(profile) {
  check(typeof profile==='string' && path.isAbsolute(profile) && path.resolve(profile)===profile);
  const st=fs.lstatSync(profile);
  check(st.isDirectory() && st.uid===process.getuid() && (st.mode&0o7777)===0o700 &&
    fs.realpathSync(profile)===profile);
  return st;
}
function regular(st) {
  check(st.isFile() && st.uid===process.getuid() && st.nlink===1 &&
    (st.mode&0o7777)===0o600 && st.size>0 && st.size<=maxBytes);
  return st;
}
function read(file) {
  const before=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!before) return {value:defaults};
  regular(before);
  const fd=fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  try {
    const stat=regular(fs.fstatSync(fd));
    check(same(before,stat) && before.ctimeMs===stat.ctimeMs);
    const buf=Buffer.alloc(stat.size+1);
    check(fs.readSync(fd,buf,0,buf.length,0)===stat.size);
    const after=regular(fs.lstatSync(file));
    check(same(after,stat) && stat.ctimeMs===after.ctimeMs && stat.size===after.size);
    const text=buf.toString('utf8',0,stat.size);
    const data=JSON.parse(text);
    // 三个键与值都不含冒号。额外的分隔符意味着重复键或其他结构。
    check(data?.v===1 && typeof data.codex==='boolean' && modes.includes(data.balance) &&
      Object.keys(data).length===3 && text.split(':').length===4);
    return {stat,text,value:{codex:data.codex,balance:data.balance}};
  } finally { fs.closeSync(fd); }
}

function save(profile,base,file,old,value) {
  const tmp=path.join(profile,'.display-'+randomUUID()+'.tmp');
  const text=JSON.stringify({v:1,...value})+'\n';
  check(same(directory(profile),base));
  const fd=fs.openSync(tmp,'wx',0o600);
  let own;
  try {
    try {
      own=fs.fstatSync(fd);
      fs.writeFileSync(fd,text);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    check(same(directory(profile),base) && same(regular(fs.lstatSync(tmp)),own));
    if (old.stat) {
      const current=read(file);
      check(current.stat && same(current.stat,old.stat) && current.stat.ctimeMs===old.stat.ctimeMs &&
        current.text===old.text);
      fs.renameSync(tmp,file);
      own=null;
    } else {
      // 首次写入不可覆盖在检查之后出现的文件。
      fs.linkSync(tmp,file);
    }
  } finally {
    if (own && same(directory(profile),base) && same(fs.lstatSync(tmp),own)) fs.unlinkSync(tmp);
  }
  check(same(directory(profile),base) && read(file).text===text);
}

function createDisplayPreferences(profile) {
  let base, existed=false, failed=false;
  function load() {
    const dir=directory(profile);
    if (!base) base=dir;
    check(same(base,dir));
    const file=path.join(profile,fileName);
    const old=read(file);
    check(!existed || old.stat);
    if (old.stat) existed=true;
    return {file,old};
  }
  function sample() {
    try { if (!failed) return {...load().old.value}; }
    catch { /* 读取异常时不回退到默认显示 */ }
    return {...hidden};
  }
  function set(key,value) {
    if (!(key==='codex' && typeof value==='boolean') && !(key==='balance' && modes.includes(value))) return false;
    try {
      const {file,old}=load();
      save(profile,base,file,old,{...old.value,[key]:value});
      existed=true;
      failed=false;
      return true;
    } catch { failed=true; return false; }
  }
  return {sample,set};
}
module.exports={createDisplayPreferences};
