'use strict';

// 预发包用此实现替换便携版 private-profile。主进程与独立用量入口使用同一位置。
// 读取路径不会初始化目录。只允许通过应用正常启动建立首次使用的目录结构。
const fs = require('node:fs');
const path = require('node:path');
const id = 'local.todonow.staging';
const format = 1;
const marker = JSON.stringify({ id, format }) + '\n';

function validate(dir, shared = false) {
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & (shared ? 0o022 : 0o077)) ||
      fs.realpathSync(dir) !== dir) throw Error('unsafe-profile');
}
function ensure(dir) {
  if (!fs.lstatSync(dir,{throwIfNoEntry:false})) {
    try { fs.mkdirSync(dir,{mode:0o700}); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  validate(dir);
}

function validateMarker(file) {
  const fd = fs.openSync(file,fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) ||
        st.nlink !== 1 || st.size !== Buffer.byteLength(marker)) throw Error('profile-format');
    const buf = Buffer.alloc(st.size + 1);
    const n = fs.readSync(fd,buf,0,buf.length,0);
    if (n !== st.size || buf.toString('utf8',0,n) !== marker) throw Error('profile-format');
  } finally { fs.closeSync(fd); }
}

function stagingLayout(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home) || home === '/' ||
      path.resolve(home) !== home || home.includes('\0')) throw Error('home');
  const library = path.join(home,'Library');
  const support = path.join(library,'Application Support');
  const root = path.join(support,id);
  const preview = path.join(root,'profile');
  const version = path.join(root,'layout.json');

  function base() {
    // 不创建系统的 Library 或 Application Support，也不跟随重定向或寻找旧版数据。
    for (const parent of [home,library,support]) validate(parent,true);
  }
  function privateProfile(dir) {
    if (dir !== preview) throw Error('profile');
    base();
    validate(root);
    validateMarker(version);
    validate(preview);
    return preview;
  }
  function startProfile({isPackaged,checking,forwarding,requested}) {
    if (!isPackaged || checking || forwarding || requested !== undefined) throw Error('launch');
    base();
    // 只有首次成功建立根目录的进程可以写入格式标记。已有未知目录一律保留。
    let created = false;
    try { fs.mkdirSync(root,{mode:0o700}); created = true; }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    validate(root);
    if (created) fs.writeFileSync(version,marker,{flag:'wx',mode:0o600});
    validateMarker(version);
    ensure(preview);
    for (const name of ['tmp','logs']) ensure(path.join(preview,name));
    return preview;
  }
  return {root,preview,startProfile,privateProfile};
}
module.exports = {id,format,stagingLayout};
if (require('../package.json').todoNowStaging === true) {
  Object.assign(module.exports,stagingLayout(process.env.HOME));
}
