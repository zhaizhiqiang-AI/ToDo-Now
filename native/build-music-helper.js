'use strict';

// 显式的构建入口。应用运行时不导入本模块，不调用 xcrun、安装器或网络服务。
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { privateProfile } = require('../main/private-profile');
const { spec, source, resource, manifest, imageIssue, hash, readChecked, requireDirectory,
  inspectHelper } = require('../main/music-helper');
const root = path.resolve(__dirname, '..');
const tools = '/Library/Developer/CommandLineTools';
const sdk = tools + '/SDKs/MacOSX.sdk';
const clang = tools + '/usr/bin/clang';

function available() {
  if (process.platform !== spec.platform || process.arch !== spec.arch) return false;
  try {
    for (const file of [clang, tools + '/usr/bin/ld']) fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(sdk).isDirectory();
  } catch { return false; }
}

async function compile(profile, signal, synthetic = false) {
  if (!available()) throw Error('构建需要 Apple Silicon Mac 以及已有的 Clang、ld 和 macOS SDK。');
  if (!path.basename(privateProfile(profile)).startsWith('check-')) throw Error('只允许在隔离构建目录编译。');
  const dir = fs.mkdtempSync(path.join(profile, 'transport-'));
  const out = path.join(dir, synthetic ? 'fake-send' : spec.name);
  const input = path.join(root, synthetic ? 'tests/music-native.m' : source);
  const args = ['-isysroot', sdk, '-arch', spec.arch, '-mmacosx-version-min=' + spec.minMacOS + '.0',
    '-fobjc-arc', '-fno-modules', '-Wall', '-Wextra', '-Werror', '-O2',
    '-framework', 'Foundation', '-framework', 'CoreServices',
    ...(synthetic ? [] : ['-framework', 'AppKit', '-DTN_HELPER_VERSION="' + spec.version + '"']),
    input, '-o', out];
  await exec(clang, args, {
    cwd: dir, timeout: 20000, signal, killSignal: 'SIGKILL', maxBuffer: 16384,
    env: { PATH: '/usr/bin:/bin', TMPDIR: dir + '/', HOME: dir, CLANG_MODULE_CACHE_PATH: dir },
    encoding: 'utf8'
  });
  return out;
}

function buildProfile() {
  const runtime = path.join(root, '.runtime');
  if (!fs.lstatSync(runtime, { throwIfNoEntry: false })) fs.mkdirSync(runtime, { mode: 0o700 });
  requireDirectory(runtime);
  return fs.mkdtempSync(path.join(runtime, 'check-'));
}

async function build() {
  if (process.platform !== spec.platform || process.arch !== spec.arch) throw Error('构建目标仅支持 macOS arm64。');
  if (!available()) throw Error('缺少 Apple Command Line Tools 或 macOS SDK，未尝试安装。');
  requireDirectory(root);
  requireDirectory(__dirname);
  const sourceFile = path.join(root, source);
  const sourceSha256 = hash(readChecked(sourceFile, 256 * 1024).data);
  const profile = buildProfile();
  const built = await compile(profile);
  const { data } = readChecked(built, 2 * 1024 * 1024, true);
  const issue = imageIssue(data);
  if (issue) throw Error(issue);
  if (hash(readChecked(sourceFile, 256 * 1024).data) !== sourceSha256) throw Error('编译期间源码已变更，请重新构建。');
  const info = { ...spec, sourceSha256, size: data.length, sha256: hash(data) };
  const metadata = Buffer.from(JSON.stringify(info, null, 2) + '\n');
  const pending = path.join(profile, 'music-helper.json');
  fs.writeFileSync(pending, metadata, { flag: 'wx', mode: 0o644 });
  const file = path.join(root, resource), config = path.join(root, manifest);
  for (const dir of [path.dirname(path.dirname(file)), path.dirname(file)]) {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o755 });
    requireDirectory(dir);
  }
  // 各文件只在完整构建后替换。同字节跳过，先前产物如有变动则保留在本次私有目录。
  const updates = [[built, file, data], [pending, config, metadata]].filter(([, target, bytes]) => {
    if (!fs.lstatSync(target, { throwIfNoEntry: false })) return true;
    const previous = readChecked(target, 2 * 1024 * 1024);
    return !previous.data.equals(bytes) || (target === file && !(fs.statSync(target).mode & 0o111));
  });
  // 记录每一次成功的移动。首次构建中断时也要将新文件退回暂存区，避免留下半套产物。
  const undo = [];
  function move(from, to) {
    fs.renameSync(from, to);
    undo.push([to, from]);
  }
  try {
    for (const [from, target] of updates) {
      if (fs.lstatSync(target, { throwIfNoEntry: false })) {
        const backup = path.join(profile, 'previous-' + path.basename(target));
        move(target, backup);
      }
      move(from, target);
    }
    const result = inspectHelper({ checkSource: true });
    if (result.status !== 'ready') throw Error(result.status);
    if (result.sha256 !== info.sha256) throw Error('写入后的助手摘要与本次构建不符。');
    return { file, info, profile, changed: updates.length > 0 };
  } catch (error) {
    try {
      for (const [from, to] of undo.reverse()) fs.renameSync(from, to);
    } catch {
      throw Error('构建产物回滚未完成，请先检查隔离构建目录 ' + profile, { cause: error });
    }
    throw error;
  }
}

if (require.main === module) {
  build().then(({ file, info, profile, changed }) => {
    console.log(changed ? '播放助手已构建并通过静态校验' : '播放助手与已有产物一致，已复核');
    console.log(info.version, info.platform, info.arch, 'macOS ' + info.minMacOS + '+', file);
    console.log('SHA-256', info.sha256, '\n隔离构建目录', profile);
  }).catch(error => {
    console.error('播放助手构建失败', error.message);
    process.exitCode = 1;
  });
}
module.exports = { available, compile, build };
