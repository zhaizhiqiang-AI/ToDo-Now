'use strict';

// 仅由没有测试模块的预发包使用。先拒绝测试、调试和外部路径参数，再初始化用户目录。
const path = require('node:path');
const { targetTab } = require('./routes');

function accepts(args) {
  const filtered = args.filter(x => !/^-psn_\d+_\d+$/.test(x));
  return args.length - filtered.length <= 1 && (filtered.length === 0 ||
    (filtered.length === 1 && filtered[0].startsWith('--') &&
      (['--aihubmix','--codex-once','--codex-live'].includes(filtered[0]) || !!targetTab(filtered[0].slice(2)))));
}

function launch() {
  const { app } = require('electron');
  const meta = require('../package.json');
  if (!app.isPackaged || meta.todoNowStaging !== true || meta.todoNowPreview ||
      process.platform !== 'darwin' || process.arch !== 'arm64' ||
      process.versions.electron !== meta.runtimeVersion ||
      app.getAppPath() !== path.join(process.resourcesPath,'app') ||
      app.commandLine.hasSwitch('user-data-dir') || !accepts(process.argv.slice(1))) {
    console.error('预发包启动参数或运行环境不兼容。仅支持默认启动或单个工具参数。');
    process.exit(2);
  }

  let profile;
  try {
    const dirs = require('./private-profile');
    if (meta.bundleId !== dirs.id || meta.profileFormat !== dirs.format) throw Error('layout');
    profile = dirs.startProfile({isPackaged:true});
  } catch {
    console.error('预发包无法使用专属 Application Support 目录。请检查目录、链接、所有者和数据版本。已停止，不会改写旧数据。');
    process.exit(2);
  }
  // 仅记录启动阶段，不记录目录、用量、窗口内容、账户或其他个人信息。
  app.once('browser-window-created', (_event,win) => {
    win.webContents.once('preload-error', () => {
      console.error('预加载失败，已停止。');
      app.exit(1);
    });
    win.webContents.once('did-finish-load', () => {
      if (['appData','userData','sessionData','crashDumps'].some(k => app.getPath(k) !== profile) ||
          app.getPath('logs') !== path.join(profile,'logs') || app.getPath('temp') !== path.join(profile,'tmp') ||
          win.webContents.session.getStoragePath() !== null || win.webContents.getTitle() !== meta.productName) {
        console.error('预发包运行目录或页面不一致，已停止。');
        app.exit(2);
        return;
      }
      console.log('ToDo Now staging ready',meta.version,process.arch);
    });
  });
  process.once('SIGTERM', () => app.quit());
  require('../main.js');
}

module.exports = { accepts };
if (require('../package.json').todoNowStaging === true) launch();
