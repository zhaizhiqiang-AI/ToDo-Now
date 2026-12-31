'use strict';

// 只做离线文件核查。树摘要包括相对路径、类型、执行属性、链接目标和文件摘要。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');

function required(ok, reason) {
  if (!ok) throw Error(reason);
}

function realDirectory(dir) {
  const stat = fs.lstatSync(dir);
  required(stat.isDirectory() && fs.realpathSync(dir) === dir && !(stat.mode & 0o022) &&
    (stat.uid === process.getuid() || stat.uid === 0), '目录不安全 ' + dir);
  return dir;
}

function regular(file) {
  const stat = fs.lstatSync(file);
  required(stat.isFile() && stat.nlink === 1 && fs.realpathSync(file) === file &&
    !(stat.mode & 0o6022) && (stat.uid === process.getuid() || stat.uid === 0), '文件不安全 ' + file);
  return stat;
}

function inventory(dir) {
  realDirectory(dir);
  const rows = [];
  function visit(sub) {
    for (const name of fs.readdirSync(path.join(dir, sub)).sort()) {
      const rel = path.join(sub, name);
      const file = path.join(dir, rel);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        realDirectory(file);
        rows.push([rel,'dir']);
        visit(rel);
      } else if (stat.isSymbolicLink()) {
        const link = fs.readlinkSync(file);
        required(!path.isAbsolute(link) && path.resolve(path.dirname(file), link).startsWith(dir + '/') &&
          fs.realpathSync(file).startsWith(dir + '/'), '链接越界 ' + rel);
        rows.push([rel,'link',link]);
      } else {
        const st = regular(file);
        rows.push([rel,st.mode & 0o111 ? 'exec' : 'file',st.size,hash(fs.readFileSync(file))]);
      }
    }
  }
  visit('');
  return { rows, digest:hash(JSON.stringify(rows)) };
}

module.exports = { required, regular, realDirectory, hash, inventory };
