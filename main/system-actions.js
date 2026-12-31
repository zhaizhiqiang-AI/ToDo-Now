'use strict';

// 只在普通预览中装配。构造适配器本身不读取或写入系统剪贴板。
const fs = require('node:fs');
function systemActions(electron) {
  return {
    ClipboardItem: electron.ClipboardItem,
    has: type => electron.clipboard.has(type),
    read: () => electron.clipboard.read(),
    async write(items) {
      // Electron 44 返回 Promise<void>。缺少异步回执或显式拒绝时，不能按复制成功收起。
      const receipt = electron.clipboard.write(items);
      if (typeof receipt?.then !== 'function') return false;
      const result = await receipt;
      return result === undefined || result === true;
    },
    shortcuts: electron.globalShortcut,
    appExists: file => fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === true,
    openPath: file => electron.shell.openPath(file)
  };
}
module.exports = { systemActions };
