'use strict';
const { validText, validPng } = require('./clipboard-capture');

// 只在用户点按某个名称后查固定安装位置。页面不能指定路径、URL 或参数。
const players = new Map([
  ['apple', ['/System/Applications/Music.app']],
  ['spotify', ['/Applications/Spotify.app']],
  ['qq', ['/Applications/QQMusic.app', '/Applications/QQ音乐.app']],
  ['netease', ['/Applications/NeteaseMusic.app', '/Applications/网易云音乐.app']],
  ['soda', ['/Applications/汽水音乐.app']],
  ['kugou', ['/Applications/KugouMusic.app', '/Applications/酷狗音乐.app', '/Applications/Kugou.app', '/Applications/酷狗.app']],
  ['kuwo', ['/Applications/KuwoMusic.app', '/Applications/酷我音乐.app', '/Applications/Kuwo.app', '/Applications/酷我.app']]
]);

function createActions({ appExists, openPath, write, ClipboardItem }) {
  let opening = false;
  return {
    async openPlayer(id) {
      if (!players.has(id)) return 'invalid';
      if (opening) return 'busy';
      opening = true;
      try {
        const target = players.get(id).find(appExists);
        if (!target) return 'missing';
        return await openPath(target) ? 'failed' : 'requested';
      } catch {
        return 'failed';
      } finally {
        opening = false;
      }
    },

    // 只写接口。图片由页面解码并重编码为无文件名、无原始附加信息的 PNG。
    async copy(value, canWrite = () => true) {
      try {
        let data;
        if (typeof value === 'string') {
          if (!validText(value)) return false;
          data = { 'text/plain': value };
        } else {
          if (!validPng(value)) return false;
          data = { 'image/png': new Blob([value], { type: 'image/png' }) };
        }
        const item = new ClipboardItem(data);
        return canWrite() && (await write([item])) !== false;
      } catch {
        return false;
      }
    }
  };
}

module.exports = { createActions };
