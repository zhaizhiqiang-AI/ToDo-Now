'use strict';

// 仅由 music-helper.test.js 在无 PATH 的独立 Node 子进程中启动。
// 禁止派生任何进程，即使误接了实际发送接口，也不会执行正式助手。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const { privateProfile } = require('../main/private-profile');

async function check() {
  const profile = privateProfile(process.cwd());
  assert.match(path.basename(profile), /^check-[a-zA-Z0-9]{6}$/);
  assert.equal(process.env.PATH,'');
  const attempts = [];
  for (const name of ['spawn','spawnSync','execFile','execFileSync','exec','execSync','fork']) {
    child[name] = () => { attempts.push(name); throw Error('禁止创建进程'); };
  }
  for (const key of ['accessSync','statSync','lstatSync','existsSync','readFileSync','openSync','realpathSync']) {
    const before = fs[key];
    fs[key] = function(name,...args) {
      if (typeof name === 'string' && /CommandLineTools|MacOSX\.sdk|music-transport\.m|xcrun|clang/.test(name)) {
        attempts.push(key);
        throw Object.assign(Error('模拟无开发工具'), { code:'ENOENT' });
      }
      return before.call(fs,name,...args);
    };
  }
  const { createNativeTransport } = require('../main/music-native');
  let calls = 0;
  const driver = createNativeTransport(profile,{},async (file,args) => {
    assert.equal(file,path.resolve(__dirname,'../native/prebuilt/darwin-arm64/music-send'));
    assert.deepEqual(args,['spotify','toggle']);
    calls++;
    return {stdout:'not-running\n'};
  });
  const signal = new AbortController().signal;
  assert.equal(await driver.prepare(signal),'ready');
  assert.equal(calls,0);
  assert.equal(await driver.send('spotify','toggle',signal),'not-running');
  assert.equal(calls,1);
  assert.deepEqual(attempts,[]);
  assert.equal(require.cache[require.resolve('../native/build-music-helper')],undefined);
  console.log('PASS no compiler');
}

check().catch(error => { console.error(error); process.exitCode = 1; });
