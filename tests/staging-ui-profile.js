'use strict';

// 只供 scripts/check-staging-ui.js 装配的临时检查程序使用，非应用目录实现。
const path = require('node:path');
const assert = require('node:assert/strict');
const stage = path.resolve(__dirname,'../..');
const home = process.env.HOME;
assert.match(path.basename(stage),/^pkg-[a-zA-Z0-9]{6}$/);
assert.equal(path.basename(path.dirname(stage)),'.runtime');
assert.equal(path.dirname(home),stage);
assert.match(path.basename(home),/^home-[a-zA-Z0-9]{6}$/);
const dirs = require('./staging-profile').stagingLayout(home);

function startProfile({isPackaged,checking,forwarding,requested}) {
  assert.ok(!isPackaged && checking && !forwarding && process.argv.includes('--adapters-check'));
  assert.equal(requested,dirs.preview);
  return dirs.privateProfile(requested);
}
module.exports = {...dirs,startProfile};
