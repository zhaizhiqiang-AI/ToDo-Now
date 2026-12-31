'use strict';

// Electron 44 的 Node 入口在二进制缺失时可能调用安装器。这里只读已存在的 macOS 发行目录。
const fs = require('node:fs');
const path = require('node:path');
const version = require('../package.json').devDependencies.electron;
const binary = 'Electron.app/Contents/MacOS/Electron';

function inspect(root, files) {
  const modules = path.join(root, 'node_modules');
  let missing = '缺少 electron/dist';
  try {
    const dist = files.realpathSync(path.join(modules, 'electron', 'dist'));
    // 允许项目内的包管理器链接，不能把指向其他工程的链接算作本地安装。
    if (!dist.startsWith(modules + path.sep)) return { issue: '发行目录指向项目外' };
    const executable = path.join(dist, binary);
    missing = '缺少 Electron 可执行文件';
    if (files.realpathSync(executable) !== executable || !files.statSync(executable).isFile()) {
      return { issue: '运行时路径不是普通文件或包含外部链接' };
    }
    files.accessSync(executable, fs.constants.X_OK);
    const marker = path.join(dist, 'version');
    missing = '缺少 dist/version 版本信息';
    const stat = files.lstatSync(marker);
    if (!stat.isFile() || stat.size > 48) return { issue: '版本文件无效' };
    const actual = files.readFileSync(marker, 'utf8').trim().replace(/^v/, '');
    if (actual !== version) return { issue: '运行时版本与声明不符' };
    return { executable };
  } catch (error) {
    if (['ENOENT','ENOTDIR'].includes(error.code)) return { issue: missing };
    if (['EACCES','EPERM'].includes(error.code)) return { issue: '文件不可访问或不可执行' };
    return { issue: '运行时检查失败' };
  }
}

function resolveElectron(root = path.resolve(__dirname, '..'), files = fs) {
  const local = inspect(root, files);
  if (local.executable) {
    return { ...local, source: 'local', version, message: '使用 ToDo Now 项目内的 Electron ' + version };
  }
  const relative = 'node_modules/electron/dist/' + binary;
  return { source: null, version, message: [
    '未找到可用的 macOS Electron ' + version + '，已停止启动。',
    '本项目 ' + relative + '（' + local.issue + '）',
    '请在当前项目内安装 electron@' + version + ' 及匹配的 macOS arm64 二进制。启动器不会自动下载或安装。',
    '操作说明见 docs/独立运行准备.md。'
  ].join('\n') };
}

// 离线检查不创建运行目录，不启动 Electron。
if (require.main === module) {
  const result = resolveElectron();
  if (result.executable) console.log(result.message);
  else { console.error(result.message); process.exitCode = 1; }
}
module.exports = { resolveElectron };
