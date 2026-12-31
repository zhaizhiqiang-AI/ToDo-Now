'use strict';

// 在内存里模拟项目内外的运行时。没有二进制、安装器或实际子进程。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { resolveElectron } = require('../main/electron-runtime');
const pkg = require('../package.json');
const project = path.resolve(__dirname, '../.runtime/check-Fake01/合成 路径/ToDo-Now');
const external = path.resolve(project, '../other-project');
const dist = root => path.join(root,'node_modules/electron/dist');
const bin = root => path.join(dist(root),'Electron.app/Contents/MacOS/Electron');
const fail = code => { throw Object.assign(Error(code), {code}); };

function tree() {
  const nodes = new Map(), probes = [], reads = [];
  function get(file) {
    probes.push(file);
    return nodes.get(file) || fail('ENOENT');
  }
  const io = {
    realpathSync(file) { return get(file).redirect || file; },
    statSync: get,
    lstatSync: get,
    accessSync(file, mode) {
      assert.equal(mode, fs.constants.X_OK);
      if (!get(file).executable) fail('EACCES');
    },
    readFileSync(file, encoding) {
      reads.push(file);
      assert.equal(encoding, 'utf8');
      return get(file).data;
    }
  };
  function installShape(root, { version = '44.0.0', directory = false, executable = true } = {}) {
    nodes.set(dist(root), {});
    nodes.set(bin(root), { isFile: () => !directory, executable });
    nodes.set(path.join(dist(root),'version'), { isFile: () => true, data:version, size:version.length });
  }
  return { nodes, probes, reads, io, installShape, resolve: () => resolveElectron(project,io) };
}

// 执行启动器本身的控制流，文件系统和 spawn 均为内存对象。未列出的依赖一律拒绝。
function simulate(fixture, args, blocked = false) {
  const calls = [], dirs = new Set(), messages = [], halted = {};
  const child = new EventEmitter();
  const proc = {
    argv:['node',path.join(project,'launch.js'),...args], platform:'darwin',
    env:{ CODEX_SANDBOX:blocked ? 'seatbelt' : '', ELECTRON_OVERRIDE_DIST_PATH:'/ignored' },
    exit(code) { this.exitCode = code; throw halted; }
  };
  const modules = {
    './main/routes': require('../main/routes'),
    './main/electron-runtime': { resolveElectron: root => resolveElectron(root,fixture.io) },
    'node:path':path,
    'node:fs': {
      mkdirSync(dir) { dirs.add(dir); },
      mkdtempSync(prefix) { const dir = prefix + 'Key123'; dirs.add(dir); return dir; },
      lstatSync(dir) { return { isDirectory: () => dirs.has(dir) }; }
    },
    'node:child_process': { spawn(...parameters) { calls.push(parameters); return child; } }
  };
  const log = (...args) => messages.push(args.join(' '));
  const src = fs.readFileSync(path.resolve(__dirname, '../launch.js'),'utf8');
  try {
    vm.runInNewContext(src, { __dirname: project, process: proc, console:{log, error:log, warn:log},
      require(name) { assert.ok(Object.hasOwn(modules,name),name); return modules[name]; }
    }, { timeout:1000 });
  } catch (error) { if (error !== halted) throw error; }
  return { calls, dirs, child, proc, message:messages.join('\n') };
}

test('Electron 固定到已核对的版本，只检查项目内的运行时', () => {
  assert.equal(pkg.devDependencies.electron,'44.0.0');
  const fixture = tree();
  fixture.installShape(project,{ version:'v44.0.0\n' });
  fixture.installShape(external);
  const choice = fixture.resolve();
  assert.equal(choice.source,'local');
  assert.equal(choice.executable,bin(project));
  assert.equal(choice.version,pkg.devDependencies.electron);
  assert.ok(fixture.probes.every(file => file.startsWith(project + path.sep)));
  assert.deepEqual(fixture.reads,[path.join(dist(project),'version')]);
});

test('即使外部存在同版本 Electron，项目缺失时也只检查本地路径', () => {
  const fixture = tree();
  fixture.installShape(external);
  const choice = fixture.resolve();
  assert.equal(choice.source,null);
  assert.equal(choice.executable,undefined);
  assert.deepEqual(fixture.probes,[dist(project)]);
  assert.deepEqual(fixture.reads,[]);
});

test('允许包管理器将发行目录链接到本项目 node_modules 内', () => {
  const fixture = tree();
  const target = path.join(project,'node_modules','.pnpm','electron@44.0.0');
  fixture.installShape(target);
  fixture.nodes.set(dist(project),{redirect:dist(target)});
  const choice = fixture.resolve();
  assert.equal(choice.source,'local');
  assert.equal(choice.executable,bin(target));
  assert.ok(fixture.probes.every(file => file.startsWith(project + path.sep)));
});

test('仅有安装包、缺失二进制、无执行权、同名目录、版本错误或缺失均不能冒充本地可用', () => {
  for (const opts of [{missing:'binary'},{executable:false},{directory:true},{version:'43.9.0'},
    {version:'44.0.0\nother'},{version:'x'.repeat(60)},{missing:'marker'}]) {
    const fixture = tree();
    fixture.installShape(project,opts);
    fixture.installShape(external);
    if (opts.missing === 'binary') fixture.nodes.delete(bin(project));
    if (opts.missing === 'marker') fixture.nodes.delete(path.join(dist(project),'version'));
    assert.equal(fixture.resolve().source,null,JSON.stringify(opts));
    assert.ok(fixture.probes.every(file => file.startsWith(project + path.sep)));
    assert.ok(fixture.reads.every(file => path.basename(file) === 'version'));
  }
});

test('拒绝外部链接和版本链接，不使用环境变量指定的程序', () => {
  for (const redirected of ['dist','binary','marker']) {
    const fixture = tree();
    fixture.installShape(project);
    fixture.installShape(external);
    if (redirected === 'dist') fixture.nodes.get(dist(project)).redirect = dist(external);
    if (redirected === 'binary') fixture.nodes.get(bin(project)).redirect = bin(external);
    if (redirected === 'marker') fixture.nodes.get(path.join(dist(project),'version')).isFile = () => false;
    const { calls, dirs, proc } = simulate(fixture,['--smoke']);
    assert.equal(proc.exitCode,1);
    assert.equal(dirs.size,0);
    assert.equal(calls.length,0);
    assert.ok(fixture.probes.every(file => file.startsWith(project + path.sep)));
    assert.deepEqual(fixture.reads,[]);
  }
});

test('运行时不可用时返回 1，列出本地路径、版本和说明，不创建目录或启动进程', () => {
  for (const broken of [false,true]) {
    const fixture = tree();
    if (broken) fixture.installShape(project,{executable:false});
    const { calls, dirs, proc, message } = simulate(fixture,['--smoke']);
    assert.equal(proc.exitCode,1);
    assert.equal(dirs.size,0);
    assert.equal(calls.length,0);
    assert.match(message,/electron@44\.0\.0/);
    assert.match(message,/本项目 node_modules\/electron\/dist/);
    assert.doesNotMatch(message,/\.\.\/|兼容路径/);
    assert.match(message,/不会自动下载或安装/);
    assert.match(message,/docs\/独立运行准备\.md/);
    if (broken) assert.match(message,/不可执行/);
  }
});

test('只启动本地 Electron，工具参数、检查配置、临时目录和进程返回码保持隔离', () => {
  for (const flag of ['', '--clip','--quota','--music','--focus','--smoke','--capture-check','--adapters-check','--window-check']) {
    const fixture = tree();
    fixture.installShape(project);
    const args = flag ? [flag] : [];
    const check = flag === '--smoke' || flag.endsWith('-check');
    const profile = path.join(project,'.runtime',check ? 'check-Key123' : 'preview');
    const { calls, dirs, child, proc } = simulate(fixture,args);
    assert.equal(calls.length,1);
    const [file, argv, options] = calls[0];
    assert.equal(file,bin(project));
    assert.deepEqual(Array.from(argv),['--user-data-dir=' + profile, '--disable-background-networking',
      '--disable-component-update', project,...args]);
    assert.equal(options.cwd,project);
    assert.equal(options.env.TMPDIR,path.join(profile,'tmp') + '/');
    assert.ok([...dirs].every(file => file.startsWith(project + path.sep)));
    assert.equal(options.env.ELECTRON_OVERRIDE_DIST_PATH,undefined);
    child.emit('exit',7,null);
    assert.equal(proc.exitCode,7);
  }
});

test('受限 GUI 环境仍提前停止，不读取运行时、不建立实例或创建用户目录', () => {
  const fixture = tree();
  const { calls, dirs, proc } = simulate(fixture,['--smoke'],true);
  assert.equal(proc.exitCode,2);
  assert.equal(fixture.probes.length,0);
  assert.equal(dirs.size,0);
  assert.equal(calls.length,0);
});
