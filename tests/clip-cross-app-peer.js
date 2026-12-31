'use strict';

// 子进程只持有本次测试的内存板。IPC 传递字节和类型，不使用 Electron 或系统剪贴板。
const path = require('node:path');
const { createFixture } = require('./action-fixtures');
const { pngFixture } = require('./clipboard-fixtures');

class Item {
  constructor(data) {
    this.data = data;
    this.types = Object.keys(data);
  }
  async getType(type) {
    const value = this.data[type];
    if (value == null) throw Error('fixture type');
    return value instanceof Blob ? value : new Blob([value], {type});
  }
}
async function pack([item]) {
  const [type] = item.types;
  const blob = await item.getType(type);
  return {type, bytes:Buffer.from(await blob.arrayBuffer())};
}
function unpack({type,bytes}) {
  return [new Item({[type]:bytes})];
}
module.exports = { Item, pack, unpack };

if (require.main === module) {
  const dir = process.cwd();
  if (!process.send || dir !== process.env.HOME || process.env.TMPDIR !== dir+'/' ||
      path.dirname(dir) !== path.resolve(__dirname,'../.runtime') ||
      !/^clip-peer-[a-zA-Z0-9]{6}$/.test(path.basename(dir))) throw Error('fixture isolation');
  const {board,adapters,copies} = createFixture(Item);
  const values = {
    baseline:'合成基线', text:'合成文本甲\n第二行 🌿', other:'合成文本乙',
    png:pngFixture(29), protected:'EXCLUDED-PRIVATE-MARKER'
  };
  async function handle({op,value}) {
    switch (op) {
      case 'copy': {
        if (!Object.hasOwn(values,value)) throw Error('fixture source');
        const data = values[value];
        board.items = [new Item({[typeof data === 'string' ? 'text/plain' : 'image/png']:data})];
        board.protected = value === 'protected';
        return;
      }
      case 'paste': return pack(board.items);
      case 'has': return await adapters.has(value) && value.includes('org.nspasteboard.ConcealedType');
      case 'read': return pack(await adapters.read());
      case 'write':
        await adapters.write(unpack(value));
        board.protected = false;
        return;
      case 'failRead': board.fail = value; return;
      case 'failWrite': adapters.failCopy = value; return;
      case 'counts': return {pid:process.pid,reads:board.reads,checks:board.checks,writes:copies.length};
      default: throw Error('fixture command');
    }
  }
  process.on('message',message=>handle(message).then(
    value=>process.send({value}), ()=>process.send({failed:true})
  ));
}
