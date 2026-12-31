'use strict';
const tabs = new Set(['clip', 'music', 'quota', 'focus']);
function parseLaunch(args) {
  const [arg] = args;
  if (args.length === 0) return { checking: false };
  if (args.length === 1) {
    if (['--smoke', '--capture-check', '--adapters-check', '--window-check'].includes(arg)) return { checking: true };
    if (arg.startsWith('--') && tabs.has(arg.slice(2))) return { checking: false, tab: arg.slice(2) };
  }
  throw Error('只支持默认预览、--clip、--quota、--music、--focus、--smoke、--capture-check、--adapters-check 或 --window-check。');
}
function targetTab(value) {
  return tabs.has(value) ? value : null;
}
module.exports = { parseLaunch, targetTab };
