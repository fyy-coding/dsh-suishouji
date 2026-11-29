'use strict';
// Explicit compatibility probe against an unpacked, trusted older release, not user data.
// node integration-tests/dated-upgrade.cjs <extracted-2.2.1-package-directory>
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),p=require('node:path');
const old=p.resolve(process.argv[2]||''); assert.equal(require(p.join(old,'package.json')).version,'2.2.1');
const legacy=require(p.join(old,'lib/core.cjs')), legacyBatch=require(p.join(old,'lib/batch.cjs'));
const current=require('../integrated/lib/core.cjs'), batch=require('../integrated/lib/batch.cjs');
const base=fs.mkdtempSync(p.join(os.tmpdir(),'ssj-dated-upgrade-')),cfg={vault:base,inbox:'00 收件箱'},dir=p.join(base,cfg.inbox);
try {
 const a=legacy.newDraft('旧版测试 A'), b=current.newDraft('新摘录 B');
 const suggestion={title:'测试',summary:'离线合成建议',tags:['验证']};
 const oldNote=legacy.saveNote(cfg,a);assert.equal(p.basename(oldNote.path),a.id+'.md');
 const snap={...legacyBatch.readItem(cfg,a.id),suggestion}, bid=legacy.newDraft().id, oldReport=legacyBatch.publishBatch(cfg,bid,[snap]);
 const beforeNote=fs.readFileSync(oldNote.path), beforeReport=fs.readFileSync(oldReport.path);
 assert.equal(current.saveNote(cfg,a).path,oldNote.path);assert.ok(batch.publishBatch(cfg,bid,[snap]).existing);
 b.created='2026-11-29T22:10:23.523+08:00';const bn=current.saveNote(cfg,b);assert.equal(p.basename(bn.path),'2026-11-29 22：10：23 随手记-草稿.md');
 assert.equal(batch.listNotes(cfg).length,2);const fresh=[a,b].map(x=>({...batch.readItem(cfg,x.id),suggestion}));
 const body=fs.readFileSync(batch.publishBatch(cfg,current.newDraft().id,fresh).path,'utf8');
 for(const x of [oldNote,bn])assert.ok(body.includes('(./'+encodeURIComponent(p.basename(x.path))+')'));
 assert.deepEqual(fs.readFileSync(oldNote.path),beforeNote);assert.deepEqual(fs.readFileSync(oldReport.path),beforeReport);
 console.log('PASS actual 2.2.1 ID.md + v1 report unchanged; 2.3.0 dated file, mixed v2 report links, idempotent retry');
} finally {assert.equal(p.dirname(base),os.tmpdir());assert.ok(p.basename(base).startsWith('ssj-dated-upgrade-'));fs.rmSync(base,{recursive:true,force:true});}
