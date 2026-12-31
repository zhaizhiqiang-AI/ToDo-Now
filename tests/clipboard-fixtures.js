'use strict';
const { crc32, deflateSync } = require('node:zlib');

// 从 RGBA 像素合成 PNG。测试无需桌面截图、剪贴板或本地图片文件。
function chunk(type, data) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
function pngFixture(red = 114) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(32, 0);
  header.writeUInt32BE(24, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = [];
  for (let y = 0; y < 24; y++) {
    rows.push(0);
    for (let x = 0; x < 32; x++) rows.push(red, x < 16 ? 227 : 170, y < 12 ? 203 : 178, 255);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))
  ]);
}
module.exports = { pngFixture };
