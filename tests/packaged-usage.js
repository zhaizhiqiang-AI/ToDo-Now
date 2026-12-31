'use strict';

// 由 check-staging 在 GUI 刚退出的临时 HOME 中派生。实际使用包内接收模块和独立二进制。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { stagingUsage, stagingDir, name } = require('../scripts/mac-preview');
const { invoke } = require('../scripts/check-usage');
const { realDirectory, regular } = require('../scripts/preview-files');

function checkContext(home,bundle) {
  assert.equal(process.env.PATH,'');
  assert.equal(home,process.cwd());
  assert.equal(path.dirname(path.dirname(home)),path.resolve(__dirname,'../.runtime'));
  assert.match(path.basename(path.dirname(home)),/^pkg-[a-zA-Z0-9]{6}$/);
  assert.match(path.basename(home),/^home-[a-zA-Z0-9]{6}$/);
  assert.equal(bundle,path.join(stagingDir(path.basename(path.dirname(bundle))),name+'.app'));
  realDirectory(home);
  realDirectory(bundle);
}

async function main(home,bundle) {
  checkContext(home,bundle);
  const file = path.join(bundle,'Contents/MacOS',stagingUsage.cli);
  const app = path.join(bundle,'Contents/Resources/app');
  regular(file);
  const meta = require(path.join(app,'package.json'));
  assert.equal(meta.usageCLI,stagingUsage.cli);
  const {preview,privateProfile} = require(path.join(app,'main/private-profile'));
  privateProfile(preview);
  const {createUsageFeed} = require(path.join(app,'main/usage-feed'));
  const {readUsage,localUsageCommands} = require(path.join(app,'main/usage'));
  const commands = localUsageCommands?.(app,meta);
  const ctx = {home,env:{HOME:home,PATH:'',TMPDIR:process.env.TMPDIR}};
  const count = {frames:0,snapshots:0,rejected:0,unread:0,timeout:false};
  const run = (args,data,status=0,stdout='') => {
    const r = invoke(file,ctx,args,data);
    assert.equal(r.status,status,args.join(' '));
    assert.equal(r.stdout,stdout);
    if (!status) assert.equal(r.stderr,'');
    else { assert.doesNotMatch(r.stderr,/EXCLUDED/); count.rejected++; }
  };
  // 只传入合成内容。共享文件偏移证明禁用及退役入口均不消费输入。
  function unread(args,status) {
    const fd = fs.openSync(path.join(home,'synthetic-'+count.unread),'wx+',0o600);
    try {
      fs.writeSync(fd,Buffer.from('EXCLUDED'),0,8,0);
      const r = spawnSync(file,args,{env:ctx.env,cwd:home,
        encoding:'utf8',timeout:5000,stdio:[fd,'pipe','pipe']});
      assert.equal(r.status,status);
      assert.equal(r.stdout,'');
      if (status) {
        count.rejected++;
        assert.doesNotMatch(r.stderr,/EXCLUDED|claude/i);
      } else assert.equal(r.stderr,'');
      const bytes = Buffer.alloc(8);
      assert.equal(fs.readSync(fd,bytes,0,8,null),8);
      assert.equal(bytes.toString(),'EXCLUDED');
      count.unread++;
    } finally {fs.closeSync(fd);}
  }
  assert.deepEqual(commands,{codex:"'"+file.split("'").join("'\\''")+"' hook codex"});
  const pipes = () => fs.readdirSync(preview).filter(f=>f.endsWith('.fifo'));
  assert.equal(readUsage(preview).state,'missing');
  assert.deepEqual(pipes(),[]);
  unread(['hook','codex'],0);
  for (const id of ['claude','claude-api','claude-auto']) {
    unread(['hook',id],2);
    unread(['snapshot',id],2);
  }
  for (const args of [[],['hook'],['--inspect','codex'],['snapshot','other'],['hook','../main'],
    ['hook','codex','--require=EXCLUDED'],['hook','provider'],['hook','aihubmix']]) run(args,'{}',2);
  const feed = createUsageFeed({profile:preview,changed(){}});
  const current = () => readUsage(preview,Date.now(),feed.samples());
  try {
    feed.select('claude',true);
    assert.deepEqual(pipes(),[]);
    feed.select('codex',true);
    assert.deepEqual(pipes(),['todo-now-codex.fifo']);
    const idle = spawn(file,['hook','codex'],{env:ctx.env,cwd:home,stdio:'pipe',timeout:4500});
    let out='',err='';
    idle.stdout.on('data',data=>{out+=data;});
    idle.stderr.on('data',data=>{err+=data;});
    // 故意不送入 EOF。应由命令自身结束等待，不能等到测试超时强制结束。
    assert.deepEqual(await once(idle,'close'),[1,null]);
    assert.equal(out,'');
    assert.equal(err,'');
    count.timeout=true;
    for (const invalid of ['{','x'.repeat(65537),{type:'EXCLUDED'}]) run(['hook','codex'],invalid,1);
    assert.equal(current().state,'missing');
    // 使用真实接收间隔，连续多批合成样本按原采样时间择新。
    for (let batch = 0; batch < 6; batch++) {
      let expected, timestamp;
      for (let i = 1; i <= 5; i++) {
        expected = batch * 5 + i;
        timestamp = Date.now();
        run(['hook','codex'],{type:'event_msg',timestamp,payload:{type:'token_count',info:{
          last_token_usage:{total_tokens:expected},model_context_window:100},ignored:'EXCLUDED'}});
        count.frames++;
      }
      const deadline = Date.now()+3200;
      while (Date.now()<deadline && current().sources.codex.updatedAt!==timestamp) await sleep(50);
      const sample = current();
      assert.equal(sample.sources.codex.kind,'feed');
      assert.equal(sample.sources.codex.updatedAt,timestamp);
      assert.ok(Math.abs(sample.data.codex.context-expected)<1e-8);
      assert.equal(sample.data.codex.estimated,1);
      assert.doesNotMatch(JSON.stringify(sample),/EXCLUDED|claude/i);
    }
    const resetsAt=Math.floor(Date.now()/1000)+600;
    run(['hook','codex'],{method:'account/rateLimits/updated',params:{rateLimits:{
      limitId:'codex',ignored:'EXCLUDED',primary:{usedPercent:0,resetsAt,windowDurationMins:300}
    }}});
    const end=Date.now()+3200;
    while (Date.now()<end && !current().data?.codex.primary) await sleep(50);
    assert.deepEqual(current().data.codex,{primary:{used_percent:0,resets_at:resetsAt*1000,window_minutes:300}});
    assert.deepEqual(fs.readdirSync(preview).filter(n=>n.startsWith('usage-')),[]);
    count.frames++;
    feed.stop('interrupted');
    assert.equal(current().state,'missing');
    unread(['hook','codex'],0);
  } finally { feed.dispose(); }
  assert.deepEqual(pipes(),[]);
  const updatedAt = Date.now();
  const args = ['snapshot','codex'];
  run(args,{updatedAt,context:12});
  count.snapshots++;
  const target = path.join(preview,'usage-codex.json');
  assert.equal(regular(target).mode & 0o777,0o600);
  const before = fs.readFileSync(target);
  assert.deepEqual(JSON.parse(before),{updatedAt,codex:{context:12}});
  for (const invalid of [{updatedAt:updatedAt-1,context:39},{updatedAt,context:10,extra:'EXCLUDED'},
    {updatedAt:updatedAt+900000,context:45},'x'.repeat(4097)]) run(args,invalid,1);
  assert.deepEqual(fs.readFileSync(target),before);
  assert.equal(current().sources.codex.kind,'single');
  for (const [id,input,output] of [
    ['provider',{usdMicros:5000001},{usdMicros:5000001}],
    ['aihubmix',{data:{quota:2400000}},{quota:2400000}]
  ]) {
    const command=['snapshot',id];
    run(command,{updatedAt,success:true,...input});
    const dest=path.join(preview,'usage-'+id+'.json');
    assert.equal(regular(dest).mode&0o777,0o600);
    const data=fs.readFileSync(dest);
    assert.deepEqual(JSON.parse(data),{updatedAt,[id]:output});
    run(command,{updatedAt,success:true,...input,token:'EXCLUDED'},1);
    assert.deepEqual(fs.readFileSync(dest),data);
    count.snapshots++;
  }
  process.stdout.write(JSON.stringify(count));
}

if (require.main === module) {
  main(process.env.HOME,process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});
}
