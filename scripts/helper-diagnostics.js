'use strict';

// 只统计本次进程的固定 Helper 资源名。不按诊断内容访问文件或保存绝对路径。
const path = require('node:path');
const fs = require('node:fs');

function helperDiagnostics(log,exe) {
  const bundle=path.resolve(exe,'../../..');
  const base=path.join(bundle,'Contents/Frameworks');
  const counts={};
  for (const line of log.split('\n')) {
    if (!line.includes('sandbox_extension_issue_file')) continue;
    let category='unclassified';
    const match=line.match(/sandbox_extension_issue_file failed for (.+): (\d+) \(/);
    if (match && match[1].startsWith(base+'/')) {
      const rel=match[1].slice(base.length+1);
      const helper=rel.match(/^(Electron|ToDo Now) Helper( \((?:GPU|Plugin|Renderer)\))?\.app\/Contents\/Resources$/);
      if (helper) {
        const id=helper[1]+' Helper'+(helper[2]||'');
        // 只在已校验的本次应用内检查预定义目录，禁止解析日志给出的任意路径。
        const dir=path.join(base,id+'.app/Contents/Resources');
        const exists=fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()===true;
        category=id+' / Resources / '+(exists?'present':'missing')+' / '+match[2];
      }
    }
    counts[category]=(counts[category]||0)+1;
  }
  return counts;
}
module.exports={helperDiagnostics};
