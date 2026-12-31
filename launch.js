'use strict';

// 只使用当前项目内已安装并通过检查的 Electron。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { parseLaunch } = require('./main/routes');
const { checking } = parseLaunch(process.argv.slice(2));
// 受限命令环境下，macOS 可能在 JS 入口运行前就中止 AppKit。
// 不探测 GUI、不尝试绕过系统限制，也不创建一个空的测试目录。
if (process.platform === 'darwin' && process.env.CODEX_SANDBOX === 'seatbelt') {
  console.error('当前为受限命令环境，已在启动 Electron 前停止。请在可运行 GUI 的本地终端执行。');
  process.exit(2);
}
const runtime = require('./main/electron-runtime').resolveElectron(__dirname);
if (!runtime.executable) {
  console.error(runtime.message);
  process.exit(1);
}
console.log(runtime.message);
function directory(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!fs.lstatSync(dir).isDirectory()) throw Error('拒绝使用符号链接或非目录。');
  return dir;
}
const root = directory(path.join(__dirname, '.runtime'));
const profile = checking ? fs.mkdtempSync(path.join(root, 'check-')) : directory(path.join(root, 'preview'));
const tmp = directory(path.join(profile, 'tmp'));
const child = spawn(runtime.executable, ['--user-data-dir=' + profile, '--disable-background-networking',
  '--disable-component-update', __dirname, ...process.argv.slice(2)], {
  cwd: __dirname, stdio: 'inherit', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: tmp + '/' }
});
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  if (signal) console.error('Electron 因信号退出：', signal, path.basename(profile));
  process.exitCode = code ?? 1;
});
