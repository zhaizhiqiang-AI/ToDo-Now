'use strict';

// 只读检查。正式程序的清单随应用代码提供，绝不接受来自页面、PATH 或环境变量的助手路径。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const spec = Object.freeze({
  name: 'music-send', version: '1.0.0', appVersion: require('../package.json').version,
  platform: 'darwin', arch: 'arm64', minMacOS: 13
});
const root = path.resolve(__dirname, '..');
const resource = 'native/prebuilt/darwin-arm64/music-send';
const manifest = 'native/music-helper.json';
const source = 'native/music-transport.m';
const hash = data => createHash('sha256').update(data).digest('hex');
const failed = status => ({ status });

// 仅接受构建脚本指定的单架构 Mach-O。核对真实文件，不能只相信目录名或清单。
// mach_header_64、LC_BUILD_VERSION、LC_MAIN 的字段来自本机 SDK 的 mach-o/loader.h。
function imageIssue(data) {
  if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf || data.readUInt32LE(12) !== 2) return 'helper-invalid';
  if (data.readUInt32LE(4) !== 0x0100000c || data.readUInt32LE(8) !== 0) return 'helper-arch';
  const count = data.readUInt32LE(16), end = 32 + data.readUInt32LE(20);
  if (end > data.length || count > 256) return 'helper-invalid';
  let offset = 32, mac = false, main = false;
  for (let i = 0; i < count; i++) {
    if (offset + 8 > end) return 'helper-invalid';
    const cmd = data.readUInt32LE(offset), size = data.readUInt32LE(offset + 4);
    if (size < 8 || size % 8 || offset + size > end) return 'helper-invalid';
    if (cmd === 0x32) {
      if (mac || size < 24) return 'helper-invalid';
      if (data.readUInt32LE(offset + 8) !== 1 || data.readUInt32LE(offset + 12) !== spec.minMacOS * 65536) {
        return 'helper-platform';
      }
      mac = true;
    }
    if (cmd === 0x80000028) {
      if (main || size !== 24) return 'helper-invalid';
      const entry = data.readBigUInt64LE(offset + 8);
      if (entry < end || entry >= data.length) return 'helper-invalid';
      main = true;
    }
    offset += size;
  }
  if (!mac || !main || offset !== end) return 'helper-invalid';
  if (!data.includes('todo-now.music-send/' + spec.version + '\0')) return 'helper-version';
  return null;
}

function trusted(stat) {
  return (stat.uid === process.getuid() || stat.uid === 0) && !(stat.mode & 0o6022);
}
function requireDirectory(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || !trusted(stat) || fs.realpathSync(dir) !== dir) throw Error('helper-unsafe');
}
function identity(stat) {
  return [stat.dev, stat.ino, stat.ctimeMs, stat.size, stat.mode].join('/');
}
function readChecked(file, max, executable = false) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1 || !trusted(before) || fs.realpathSync(file) !== file) {
    throw Error('helper-unsafe');
  }
  if (!before.size || before.size > max) throw Error('helper-invalid');
  if (executable) fs.accessSync(file, fs.constants.X_OK);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const id = identity(before);
    if (id !== identity(fs.fstatSync(fd))) throw Error('helper-changed');
    const data = Buffer.alloc(before.size);
    if (fs.readSync(fd, data, 0, data.length, 0) !== data.length ||
        id !== identity(fs.fstatSync(fd)) || id !== identity(fs.lstatSync(file))) throw Error('helper-changed');
    return { data, id };
  } finally { fs.closeSync(fd); }
}

function inspectHelper({ appRoot = root, packaged = false, resourcesPath, platform = process.platform,
  arch = process.arch, systemVersion = process.getSystemVersion?.(), checkSource = false } = {}) {
  if (platform !== spec.platform) return failed('helper-platform');
  if (arch !== spec.arch) return failed('helper-arch');
  // Electron 返回 macOS 产品版本。独立 Node 检查使用 Darwin 22（macOS 13）及以上。
  const supported = systemVersion == null ? parseInt(os.release(), 10) >= 22
    : /^\d+(?:\.\d+){0,2}$/.test(systemVersion) && parseInt(systemVersion, 10) >= spec.minMacOS;
  if (!supported) return failed('helper-platform');
  const base = packaged ? resourcesPath : appRoot;
  if (![base, appRoot].every(p => typeof p === 'string' && path.isAbsolute(p) && path.resolve(p) === p)) {
    return failed('helper-unsafe');
  }
  try {
    const file = path.join(base, resource);
    const config = path.join(appRoot, manifest);
    requireDirectory(base);
    let bytes;
    if (packaged && appRoot.endsWith('.asar')) {
      // ASAR 内的清单是应用资源，真实的可执行文件永远在归档外。
      if (appRoot !== path.join(base, 'app.asar')) return failed('helper-unsafe');
      const stat = fs.lstatSync(config);
      if (!stat.isFile() || stat.size > 4096) return failed('helper-invalid');
      bytes = fs.readFileSync(config);
    } else {
      if (appRoot !== base) requireDirectory(appRoot);
      requireDirectory(path.join(appRoot, 'native'));
      bytes = readChecked(config, 4096).data;
    }
    const info = JSON.parse(bytes.toString('utf8'));
    const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    if (!info || info.name !== spec.name || !validHash(info.sourceSha256) ||
        !validHash(info.sha256)) return failed('helper-invalid');
    if (info.version !== spec.version || info.appVersion !== spec.appVersion) return failed('helper-version');
    if (info.arch !== spec.arch) return failed('helper-arch');
    if (info.platform !== spec.platform || info.minMacOS !== spec.minMacOS) return failed('helper-platform');
    if (checkSource && hash(readChecked(path.join(appRoot, source), 256 * 1024).data) !== info.sourceSha256) {
      return failed('helper-version');
    }
    for (const dir of ['native', 'native/prebuilt', 'native/prebuilt/darwin-arm64']) {
      requireDirectory(path.join(base, dir));
    }
    const { data, id } = readChecked(file, 2 * 1024 * 1024, true);
    const reason = imageIssue(data);
    if (reason) return failed(reason);
    if (info.size !== data.length || info.sha256 !== hash(data)) return failed('helper-invalid');
    return { status: 'ready', file, id, sha256: info.sha256 };
  } catch (error) {
    if (error.code === 'ENOENT') return failed('helper-missing');
    if (['EACCES','EPERM','ELOOP','ENOTDIR'].includes(error.code)) return failed('helper-unsafe');
    if (['helper-unsafe','helper-changed'].includes(error.message)) return failed(error.message);
    return failed('helper-invalid');
  }
}

if (require.main === module) {
  const result = inspectHelper({ checkSource: true });
  if (result.status === 'ready') {
    console.log('播放助手静态校验通过', spec.version, spec.platform, spec.arch, result.file, result.sha256);
  } else {
    const reasons = {
      'helper-missing': '助手、清单或用于构建核对的源码缺失',
      'helper-platform': '目标系统不匹配，需要 macOS 13 或更高版本',
      'helper-arch': '需要 arm64 进程及对应助手',
      'helper-unsafe': '路径、文件类型或执行权限异常',
      'helper-changed': '文件在校验期间发生变化',
      'helper-version': '助手版本、应用版本或源码摘要不匹配',
      'helper-invalid': '文件格式或完整性校验失败'
    };
    console.error('播放助手不可用', result.status, reasons[result.status], '详见 docs/音乐助手构建与验证.md。');
    process.exitCode = 1;
  }
}
module.exports = { spec, resource, manifest, source, hash, imageIssue, inspectHelper, requireDirectory, readChecked };
