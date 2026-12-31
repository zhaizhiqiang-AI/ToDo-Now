'use strict';

// 运行期只检查随附的文件。准备阶段不派生进程，每次发送前重新校验。
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { inspectHelper } = require('./music-helper');
const { privateProfile } = require('./private-profile');
const { createMusicDeadline } = require('./music-control');

function createNativeTransport(profile, location = {}, run = promisify(execFile)) {
  let selected = null;

  function inspect() {
    try { privateProfile(profile); }
    catch { return { status: 'helper-unsafe' }; }
    return inspectHelper(location);
  }

  return {
    async prepare(signal, limit = createMusicDeadline()) {
      selected = null;
      if (signal.aborted) return 'cancelled';
      if (limit.time() >= limit.checkBy) return 'helper-timeout';
      const result = inspect();
      if (signal.aborted) return 'cancelled';
      if (limit.time() >= limit.checkBy) return 'helper-timeout';
      if (result.status === 'ready') selected = result;
      return result.status;
    },
    async send(player, command, signal, limit = createMusicDeadline()) {
      if (!selected || signal.aborted || !['apple', 'spotify'].includes(player) ||
          !['previous', 'toggle', 'next'].includes(command)) return 'invalid';
      if (limit.time() >= limit.checkBy) return 'helper-timeout';
      const current = inspect();
      // inspect 同步读取和核对文件。堵塞时 AbortSignal 与计时器都可能尚未执行。
      if (signal.aborted) return 'cancelled';
      const at = limit.time();
      const timeout = Math.min(3500, Math.floor(limit.end - at));
      if (at >= limit.checkBy || !(timeout > 0)) return 'helper-timeout';
      if (current.status !== 'ready' || current.id !== selected.id ||
          current.file !== selected.file || current.sha256 !== selected.sha256) {
        selected = null;
        return current.status === 'ready' ? 'helper-changed' : current.status;
      }
      try {
        const { stdout, stderr } = await run(current.file, [player, command], {
          cwd: profile, timeout, signal, killSignal: 'SIGKILL', maxBuffer: 8192,
          env: { PATH: '/usr/bin:/bin', TMPDIR: profile + '/', HOME: profile }, encoding: 'utf8'
        });
        if (signal.aborted) return 'cancelled';
        if (limit.time() >= at + timeout) return 'timeout';
        if (stderr || typeof stdout !== 'string' ||
            !/^(acknowledged|not-running|denied|timeout|ambiguous|changed|unsupported|failed)\n?$/.test(stdout)) {
          return 'failed';
        }
        return stdout.trimEnd();
      } catch (error) {
        if (signal.aborted) return 'cancelled';
        if (limit.time() >= at + timeout) return 'timeout';
        if (error.code === 'ENOENT') return 'helper-missing';
        if (['EPERM','EACCES','ELOOP'].includes(error.code)) return 'helper-unsafe';
        if (error.code === 'EBADARCH') return 'helper-arch';
        if (error.code === 'ENOEXEC') return 'helper-invalid';
        return error.killed ? 'timeout' : 'failed';
      }
    }
  };
}
module.exports = { createNativeTransport };
