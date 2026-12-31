'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDisplayPreferences } = require('../main/display-preferences');

const initial={codex:true,balance:'island'};
const hidden={codex:false,balance:'off',error:true};
const valid=JSON.stringify({v:1,codex:false,balance:'card'});
function fixture() {
  const root=path.resolve(__dirname,'../.runtime');
  assert.equal(fs.realpathSync(root),root);
  const base=fs.mkdtempSync(path.join(root,'display-'));
  const profile=path.join(base,'profile');
  fs.mkdirSync(profile,{mode:0o700});
  const file=path.join(profile,'display-preferences.json');
  const api=createDisplayPreferences(profile);
  return {base,profile,file,...api};
}
function seed(file,data=valid) { fs.writeFileSync(file,data,{mode:0o600,flag:'wx'}); }

test('首次读取无写入，严格限制偏好键值，返回对象互不影响',()=>{
  const {profile,sample,set}=fixture();
  const first=sample();
  assert.deepEqual(first,initial);
  first.codex=false;
  assert.deepEqual(sample(),initial);
  for (const [key,value] of [['v',1],['__proto__',false],['token','EXCLUDED'],['balance',false],
    ['balance','online'],['balance',['card']],['codex',1],['codex','true'],[null,null]]) {
    assert.equal(set(key,value),false);
  }
  assert.deepEqual(sample(),initial);
  assert.deepEqual(fs.readdirSync(profile),[]);
});

test('显示选择独立持久化，写入仅含版本与两个偏好，原子替换且始终 0600',()=>{
  const {profile,file,sample,set}=fixture();
  assert.equal(set('codex',false),true);
  const first=fs.lstatSync(file);
  assert.equal(first.mode&0o7777,0o600);
  assert.deepEqual(sample(),{...initial,codex:false});
  const second=createDisplayPreferences(profile);
  assert.equal(second.set('balance','card'),true);
  assert.notEqual(fs.lstatSync(file).ino,first.ino);
  assert.deepEqual(sample(),{codex:false,balance:'card'});
  for (const balance of ['off','island','card']) {
    assert.equal(set('balance',balance),true);
    assert.deepEqual(createDisplayPreferences(profile).sample(),{codex:false,balance});
    assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{v:1,codex:false,balance});
  }
  assert.equal(second.set('codex',true),true);
  assert.deepEqual(sample(),{codex:true,balance:'card'});
  assert.equal(fs.lstatSync(file).mode&0o7777,0o600);
  assert.equal(fs.lstatSync(file).nlink,1);
  assert.deepEqual(fs.readdirSync(profile),[path.basename(file)]);
});

test('截断、重复键、版本冲突、越界和额外数据一律隐藏并保留原文',()=>{
  for (const bad of ['', '{', 'null', '[]', '{}', valid.replace('1','2'), valid.replace('false','0'),
    valid.replace('card','online'), valid.replace('{','{"token":"EXCLUDED",'),
    valid.replace('{','{"co\\u0064ex":true,'),' '.repeat(260)+valid]) {
    const {file,profile,sample,set}=fixture();
    seed(file,bad);
    assert.deepEqual(sample(),hidden);
    assert.equal(set('codex',true),false);
    assert.equal(fs.readFileSync(file,'utf8'),bad);
    assert.deepEqual(fs.readdirSync(profile),[path.basename(file)]);
  }
});

test('目录和文件的链接、权限、类型及目录替换异常均拒绝，原文件保持不变',()=>{
  for(const mode of ['parent','link','folder','hardlink','permissions','private','changed','absent','directory']) {
    const {file,profile,base,set,sample}=fixture();
    let original=file;
    if(mode==='directory') fs.mkdirSync(file,{mode:0o700});
    else seed(file);
    if(mode==='parent' || mode==='changed') {
      assert.deepEqual(sample(),{codex:false,balance:'card'});
      const moved=path.join(base,'moved');
      fs.renameSync(profile,moved);
      original=path.join(moved,path.basename(file));
      if(mode==='parent') fs.symlinkSync(moved,profile);
      else fs.mkdirSync(profile,{mode:0o700});
    }
    if (mode==='link' || mode==='absent') {
      assert.deepEqual(sample(),{codex:false,balance:'card'});
      original=path.join(base,'copy');
      fs.renameSync(file,original);
      if (mode==='link') fs.symlinkSync(original,file);
    }
    if (mode==='folder') fs.chmodSync(profile,0o755);
    if (mode==='hardlink') fs.linkSync(file,path.join(base,'copy'));
    if (mode==='permissions') fs.chmodSync(file,0o644);
    if (mode==='private') fs.chmodSync(file,0o400);
    assert.deepEqual(sample(),hidden);
    assert.equal(set('balance','island'),false);
    if (mode==='directory') assert.ok(fs.statSync(file).isDirectory());
    else assert.equal(fs.readFileSync(original,'utf8'),valid);
    if (mode==='changed' || mode==='absent') assert.ok(!fs.existsSync(file));
  }
});

test('其他所有者的目录或文件不读取也不覆盖，不触及其他配置',t=>{
  const {file,profile,sample,set}=fixture();
  seed(file);
  const original=fs.lstatSync;
  for (const wrong of [profile,file]) {
    const spy=t.mock.method(fs,'lstatSync',(name,...args)=>{
      const stat=original(name,...args);
      if(name===wrong) stat.uid+=1;
      return stat;
    });
    assert.deepEqual(sample(),hidden);
    assert.equal(set('balance','off'),false);
    spy.mock.restore();
    assert.equal(fs.readFileSync(file,'utf8'),valid);
  }
});

test('保存失败时临时文件清理、旧文件原样保留并保守隐藏，成功重试后可恢复',t=>{
  const {file,profile,sample,set}=fixture();
  seed(file);
  const fault=t.mock.method(fs,'fsyncSync',()=>{throw Error('synthetic');});
  assert.equal(set('balance','off'),false);
  fault.mock.restore();
  assert.equal(fs.readFileSync(file,'utf8'),valid);
  assert.deepEqual(fs.readdirSync(profile),[path.basename(file)]);
  assert.deepEqual(sample(),hidden);
  assert.equal(set('balance','off'),true);
  assert.deepEqual(sample(),{codex:false,balance:'off'});
});

test('检查后另一个写入者新建或替换文件时拒绝覆盖',t=>{
  for (const existing of [false,true]) {
    const {file,profile,sample,set}=fixture();
    if(existing) seed(file);
    const sync=fs.fsyncSync;
    const updated=JSON.stringify({v:1,...initial});
    const race=t.mock.method(fs,'fsyncSync',fd=>{
      sync(fd);
      if(existing) fs.renameSync(file,path.join(profile,'old'));
      seed(file,updated);
    });
    assert.equal(set('balance','off'),false);
    race.mock.restore();
    assert.equal(fs.readFileSync(file,'utf8'),updated);
    assert.deepEqual(sample(),hidden);
    assert.ok(!fs.readdirSync(profile).some(name=>name.startsWith('.display-')));
  }
});
