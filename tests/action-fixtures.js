'use strict';

const { EventEmitter } = require('node:events');
// 验证进程不持有系统剪贴板、快捷键或播放器回调。每次检查使用独立对象。
function createFixture(ClipboardItem) {
  const copies = [], launches = [];
  const board = { items: [], checks: 0, reads: 0, protected: false };
  const bindings = new Map();
  const adapters = {
    ClipboardItem,
    shortcuts: {
      isRegistered: combo => bindings.has(combo),
      register(combo, reveal) {
        if (adapters.conflict || bindings.has(combo)) return false;
        bindings.set(combo, reveal);
        return true;
      },
      unregister: combo => bindings.delete(combo)
    },
    async has() { board.checks++; return board.protected; },
    async read() {
      board.reads++;
      if (board.fail) throw Error('synthetic read failure');
      if (board.wait) return board.wait;
      return board.items;
    },
    appExists: file => file === '/System/Applications/Music.app',
    openPath(file) { launches.push(file); return ''; },
    async write([item]) {
      if (adapters.writeFixture) return adapters.writeFixture([item]);
      if (adapters.failCopy) throw Error('fixture refusal');
      const type = item.types[0];
      const blob = await item.getType(type);
      copies.push({ type, bytes: Buffer.from(await blob.arrayBuffer()) });
      board.items = [item];
    }
  };
  const transport = {
    prepared: 0, calls: [], result: 'acknowledged',
    async prepare() { this.prepared++; return this.preparation ?? 'ready'; },
    async send(player, action, signal) {
      this.calls.push({ player, action, signal });
      return this.wait || this.result;
    }
  };
  return { adapters, copies, launches, board, bindings, transport, power: new EventEmitter() };
}

module.exports = { createFixture };
