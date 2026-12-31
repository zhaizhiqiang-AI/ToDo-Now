'use strict';

// 只检查登记和释放。空回调不读取输入，不打开窗口，也不能证明按键会投递到本应用。
const fs = require('node:fs');
const path = require('node:path');
const { createClipShortcut } = require('../main/clip-shortcut');
const flag = '--temporary-presets';
const presets = [
  ['shift', 'CommandOrControl+Shift+V', '⌘⇧V'],
  ['option', 'CommandOrControl+Alt+Shift+V', '⌘⌥⇧V']
];

function requireFlag(args) {
  if (!Array.isArray(args) || args.length !== 1 || args[0] !== flag) throw Error('未执行');
}

// 不跨事件循环持有任何组合。拒绝把系统冲突、异常或核对失败当作可用。
function checkPresets(args, registry, until, now = () => performance.now()) {
  requireFlag(args);
  const results = [];
  for (const [id, combo] of presets) {
    if (!(now() < until)) throw Error('超时');
    let attempted = false, accepted = false, result;
    const check = key => {
      if (key !== combo) throw Error('组合不符');
      const held = registry.isRegistered(key);
      if (typeof held !== 'boolean') throw Error('无法核对');
      return held;
    };
    const service = createClipShortcut({
      registry: {
        isRegistered: check,
        register(key) {
          if (key !== combo || attempted || !(now() < until)) throw Error('禁止登记');
          attempted = true;
          accepted = registry.register(key, () => {});
          if (typeof accepted !== 'boolean') throw Error('登记结果异常');
          return accepted;
        },
        unregister(key) {
          if (key !== combo || !attempted) throw Error('禁止释放');
          registry.unregister(key);
        }
      },
      reveal: () => false,
      send: state => { result = state.result; }
    });
    try {
      service.select(id);
      if (result === 'registered') {
        service.select('off');
        if (result !== 'disabled') throw Error('释放失败');
        results.push('released');
      } else if (result === 'conflict' && !accepted) {
        results.push('conflict');
      } else throw Error('登记或核对失败');
    } finally {
      // 释放失败时由产品服务做最后一次清理。若 register 中途抛错，服务尚无登记记录，
      // 仅清理刚通过本进程空闲检查、实际尝试过的那个组合，不触碰其他登记。
      service.dispose();
      if (attempted && accepted !== true) {
        let free = false;
        try { free = check(combo) === false; }
        finally { if (!free) registry.unregister(combo); }
        if (!free) throw Error('登记状态异常');
      }
    }
    if (!(now() < until)) throw Error('超时');
  }
  return results;
}

async function worker() {
  const { app, globalShortcut, session } = require('electron');
  const until = performance.now() + 7000;
  const timer = setTimeout(() => app.exit(1), 7000);
  const { realDirectory, required } = require('./preview-files');
  const args = process.argv.slice(process.argv.indexOf(__filename) + 1);
  requireFlag(args);
  required(process.env.TODO_NOW_SHORTCUT_PRESETS === 'isolated' && !app.isPackaged &&
    process.platform === 'darwin' && process.arch === 'arm64', '未执行');
  const home = realDirectory(process.env.HOME);
  const stage = realDirectory(path.dirname(home));
  const profile = realDirectory(path.join(home, 'profile'));
  required(path.dirname(stage) === path.resolve(__dirname, '../.runtime') &&
    /^pkg-[A-Za-z0-9]{6}$/.test(path.basename(stage)) && /^home-[A-Za-z0-9]{6}$/.test(path.basename(home)) &&
    process.cwd() === home && app.getPath('userData') === profile &&
    process.env.TMPDIR === path.join(stage, 'tmp') + '/', '未隔离');
  for (const name of ['appData', 'sessionData', 'crashDumps']) app.setPath(name, profile);
  app.setAppLogsPath(path.join(home, 'logs'));
  await app.whenReady();
  app.setActivationPolicy('prohibited');
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((_request, done) => done({ cancel: true }));
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
  const results = checkPresets(args, globalShortcut, until);
  fs.writeFileSync(path.join(home, 'presets.json'), JSON.stringify(results), { mode: 0o600, flag: 'wx' });
  clearTimeout(timer);
  app.exit(0);
}

function run(args) {
  requireFlag(args);
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('平台不符');
  const runtime = require('./check-staging-ui').checkedRuntime();
  const stage = require('./mac-preview').makeStage();
  const { env, home } = require('./check-usage').isolate(stage);
  const profile = path.join(home, 'profile');
  fs.mkdirSync(profile, { mode: 0o700 });
  console.log('临时快捷键检查目录', stage);
  const child = require('node:child_process').spawnSync(runtime, [
    '--user-data-dir=' + profile, '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND', __filename, flag
  ], {
    cwd: home, env: { ...env, TODO_NOW_SHORTCUT_PRESETS: 'isolated' }, stdio: 'ignore',
    timeout: 12000, killSignal: 'SIGKILL'
  });
  if (child.error || child.signal || child.status !== 0 ||
      fs.readdirSync(profile).some(file => /^Singleton|\.fifo$/.test(file))) throw Error('退出异常');
  const results = JSON.parse(fs.readFileSync(path.join(home, 'presets.json'), 'utf8'));
  if (!Array.isArray(results) || results.length !== presets.length ||
      !results.every(value => ['released', 'conflict'].includes(value))) throw Error('缺少结果');
  presets.forEach(([, , label], i) => console.log(label, results[i] === 'released'
    ? '已临时登记并确认释放' : '冲突或不可用，未重试'));
  console.log('未发送按键，未验证实际响应、跨应用焦点或系统独占性。');
  return results.includes('conflict') ? 2 : 0;
}

if (process.versions.electron && process.env.TODO_NOW_SHORTCUT_PRESETS === 'isolated') {
  worker().catch(() => require('electron').app.exit(1));
} else if (require.main === module) {
  try { process.exitCode = run(process.argv.slice(2)); }
  catch {
    console.error('临时快捷键检查未完成。仅支持 macOS arm64 和单独参数 ' + flag + '，不能据此认定可用。');
    process.exitCode = 1;
  }
}
module.exports = { checkPresets };
