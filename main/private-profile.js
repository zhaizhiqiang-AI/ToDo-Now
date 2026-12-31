'use strict';
const fs = require('node:fs');
const path = require('node:path');
// 工程和便携预览包各有唯一的可写根。不要从工作目录、页面、环境变量或任意启动参数取路径。
function dataRoot(appRoot, packaged) {
  if (!path.isAbsolute(appRoot) || path.resolve(appRoot) !== appRoot) throw Error('profile');
  if (!packaged) return path.join(appRoot, '.runtime');
  const bundle = path.resolve(appRoot, '../../..');
  if (!bundle.endsWith('.app') || path.join(bundle, 'Contents/Resources/app') !== appRoot) throw Error('bundle');
  return path.join(path.dirname(bundle), '.todo-now');
}

const packaged = require('../package.json').todoNowPreview === true;
const root = dataRoot(path.resolve(__dirname, '..'), packaged);
const preview = path.join(root, 'preview');

function privateDirectory(dir, create = false) {
  if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(dir);
  if (typeof process.getuid !== 'function' || !stat.isDirectory() || stat.uid !== process.getuid() ||
      (stat.mode & 0o077) || fs.realpathSync(dir) !== dir) throw Error('profile');
  return dir;
}

function privateProfile(dir) {
  if (typeof dir !== 'string' || path.dirname(dir) !== root ||
      !/^(preview|check-[0-9a-zA-Z]{6})$/.test(path.basename(dir))) throw Error('profile');
  privateDirectory(root);
  return privateDirectory(dir);
}

// 仅二次启动检查可复用其主进程创建的 check-*。普通包不接受外部指定的数据目录。
function startProfile({ isPackaged, checking, forwarding, requested }) {
  if (isPackaged !== packaged || (forwarding && !checking)) throw Error('bundle');
  let dir = requested;
  if (packaged && !forwarding) {
    if (requested !== undefined || fs.realpathSync(path.dirname(root)) !== path.dirname(root)) throw Error('profile');
    privateDirectory(root, true);
    dir = checking ? fs.mkdtempSync(path.join(root, 'check-')) : privateDirectory(preview, true);
  }
  if (!dir || (checking ? dir === preview : dir !== preview)) throw Error('profile');
  privateProfile(dir);
  privateDirectory(path.join(dir, 'tmp'), packaged && !forwarding);
  return dir;
}

module.exports = { privateProfile, startProfile, dataRoot, root, preview };
