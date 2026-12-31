'use strict';

// 单向本机 FIFO。只接受本应用的私有目录和固定名称，无端口、无永久样本文件。
// macOS PIPE_BUF 至少为 512，单次写入不超过此值，避免多个上报进程交叉写入。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { providers } = require('./usage');
const MAX_FRAME = 512;
const { privateProfile } = require('./private-profile');
const { O_RDONLY, O_WRONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants;

function endpoint(profile, id) {
  if (!providers.includes(id)) throw Error('provider');
  return path.join(privateProfile(profile), 'todo-now-' + id + '.fifo');
}
function pipe(stat) {
  if (!stat.isFIFO() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
      (stat.mode & 0o777) !== 0o600) throw Error('unsafe');
  return stat;
}
function samePipe(file, original) {
  const current = pipe(fs.lstatSync(file));
  if (current.dev !== original.dev || current.ino !== original.ino) throw Error('changed');
}
function open(file, flags) {
  const before = pipe(fs.lstatSync(file));
  const fd = fs.openSync(file, flags | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stat = pipe(fs.fstatSync(fd));
    if (stat.dev !== before.dev || stat.ino !== before.ino) throw Error('changed');
    samePipe(file, stat);
    return { fd, stat };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

// 先确认有活跃读端，之后才会消费标准输入。持有同一个写端直到完成，停用后无法投递给新会话。
function openWriter(profile, id) {
  const file = endpoint(profile, id);
  const { fd, stat } = open(file, O_WRONLY);
  let closed = false;
  return {
    send(input) {
      if (closed) throw Error('closed');
      const bytes = Buffer.from(JSON.stringify(input) + '\n');
      if (bytes.length > MAX_FRAME) throw Error('size');
      samePipe(file, stat);
      if (fs.writeSync(fd, bytes) !== bytes.length) throw Error('write');
    },
    close() { if (!closed) { closed = true; fs.closeSync(fd); } }
  };
}

function openReader(profile, id) {
  const file = endpoint(profile, id);
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    pipe(existing);
    // 异常退出可留下一个空管道。仅在没有其他读端、且仍是同一管道时移除旧端点。
    try {
      const another = open(file, O_WRONLY);
      fs.closeSync(another.fd);
      throw Error('busy');
    } catch (error) {
      if (error.code !== 'ENXIO') throw error;
    }
    samePipe(file, existing);
    fs.unlinkSync(file);
  }
  execFileSync('/usr/bin/mkfifo', ['-m', '600', file], {
    timeout: 1200, stdio: 'ignore', cwd: profile, env: { PATH: '/usr/bin:/bin' }
  });
  const { fd, stat } = open(file, O_RDONLY);
  let closed = false;
  const buffer = Buffer.alloc(8 * MAX_FRAME);
  return {
    read() {
      if (closed) throw Error('closed');
      samePipe(file, stat);
      let count;
      try { count = fs.readSync(fd, buffer, 0, buffer.length, null); }
      catch (error) {
        if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK') return '';
        throw error;
      }
      // 线上帧只包含数字、固定 ASCII 键和 JSON 标点。
      const chunk = buffer.toString('latin1', 0, count);
      buffer.fill(0, 0, count);
      return chunk;
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        samePipe(file, stat);
        fs.unlinkSync(file);
      } finally {
        fs.closeSync(fd);
        buffer.fill(0);
      }
    }
  };
}
module.exports = { openReader, openWriter, MAX_FRAME };
