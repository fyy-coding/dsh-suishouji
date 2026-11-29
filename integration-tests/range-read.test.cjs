'use strict';
// Offline only: generated frontmatter/Markdown in a new real temporary vault per test.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {createHash}=require('node:crypto');
const {encode,saveNote,newDraft}=require('../integrated/lib/core.cjs');
const {listRange,catalogVault,revalidateSource,isSafeFolder,isSafeNote,verifyCatalogEntry}=require('../integrated/lib/range-read.cjs');
const batch=require('../integrated/lib/batch.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
const day=s=>({from:s,to:s}), common='2024-02-29', iso=common+'T12:01:02.123+08:00';
function fixture(t) {
  const parent=fs.realpathSync.native(os.tmpdir()), root=fs.mkdtempSync(path.join(parent,'ssj-rangeread-'));
  t.after(()=>{assert.equal(path.dirname(root),parent);assert.match(path.basename(root),/^ssj-rangeread-/u);fs.rmSync(root,{recursive:true,force:true});});
  const cfg={vault:path.join(root,'vault'),inbox:'收件箱/摘录'}; fs.mkdirSync(cfg.vault);
  const dir=path.join(cfg.vault,cfg.inbox);let next=0;
  function note(created=iso,raw='原文',remark='',options={}) {
    fs.mkdirSync(dir,{recursive:true});
    const id=options.id??encode(BigInt(++next),0n),title=options.title??'测试', file=options.file??id+'.md';
    const rawBlock=s=>{const n=Math.max(3,...(s.match(/`+/gu)??[]).map(r=>r.length+1));const f='`'.repeat(n);return f+'text\n'+s+'\n'+f+'\n';};
    const md=`---\nid: "${id}"\ntitle: ${JSON.stringify(title)}\ncreated: "${created}"\nsource: "PRIVATE_URL"\norigin: "clipboard"\ntags: ["PRIVATE_TAG"]\n`+
      (options.v1?'':'capture_format: 2\n')+`---\n\n# ${title}\n\n`+(!options.v1 && remark?rawBlock('备注：'+remark)+'\n':'')+'## 原始摘录\n\n'+rawBlock(raw)+
      (options.v1?'\n## 我的想法\n\n'+rawBlock('绝不发送的私有想法'):'<!-- ssj-capture-end -->\n')+(options.suffix??'');
    const full=path.join(dir,file);fs.writeFileSync(full,options.crlf?md.replaceAll('\n','\r\n'):md);
    return {id,file,full};
  }
  return {root,cfg,dir,note};
}
function fileAudit(t) {
  const fds=new Map(), bytes=new Map(), originalOpen=fs.openSync, originalRead=fs.readSync;
  t.mock.method(fs,'openSync',function(p,...args){const fd=originalOpen(p,...args);fds.set(fd,p);return fd;});
  t.mock.method(fs,'readSync',function(fd,...args){const n=originalRead(fd,...args),p=fds.get(fd);bytes.set(p,(bytes.get(p)??0)+n);return n;});
  return bytes;
}
test('inclusive recorded days, not UTC, mtime, filenames, ULIDs or a newest-200 shortlist',t=>{
  const {cfg,dir,note}=fixture(t);
  assert.deepEqual(batch.listRange(cfg,day(common),1),[]);assert.equal(fs.existsSync(dir),false);
  const a=note('2024-02-29T00:01:00.000+14:00','第一条'),b=note('2024-03-01T23:59:00-10:00','第二条','备注',{file:'1999-01-01 00：00：01 随手记-草稿.md',crlf:true});
  const outside=Array.from({length:220},()=>note('2024-03-02T00:01:00+14:00','不该逐篇读取'.repeat(600)));
  const before=note('2024-02-28T23:59:00-10:00'),invalid=note('2023-02-29T12:00:00Z');
  fs.utimesSync(a.full,new Date(0),new Date(0));fs.writeFileSync(path.join(dir,'随笔.md'),'not a capture');
  const audit=fileAudit(t), out=listRange(cfg,{from:common,to:'2024-03-01'},2);
  assert.deepEqual(out.map(r=>r.id),[b.id,a.id]);assert.deepEqual(out.map(r=>r.raw),['第二条','第一条']);assert.equal(out[0].remark,'备注');
  for(const n of [...outside,before,invalid]) assert.ok(audit.get(n.full)<=160,'nonmatching body not read');
  assert.equal(audit.has(path.join(dir,'随笔.md')),false);
  assert.equal(out[1].digest,sha(fs.readFileSync(a.full)));assert.equal(out[0].file,b.file);
  assert.equal(revalidateSource(cfg,out[1]),true);
});
test('strict Gregorian inputs AND stored dates; bounds never roll invalid days into another month',t=>{
  const {cfg,note}=fixture(t);
  for(const s of ['2026-02-29','1900-02-29','2100-02-29','2024-04-31','2024-00-01','2024-12-00','2024-2-09','2024-01-01\n','0000-01-01',7])
    assert.throws(()=>listRange(cfg,day(s),1),{code:'EBADRANGE'});
  assert.throws(()=>listRange(cfg,{from:'2024-02-01',to:'2024-01-01'},1),{code:'EBADRANGE'});
  for(const cap of [0,201,2.5,'5']) assert.throws(()=>listRange(cfg,day(common),cap),RangeError);
  for(const stamp of ['1900-02-29T00:00:00Z','2100-02-29T00:00:00Z','2000-02-29T24:00:00Z','2000-02-29T01:20:00+25:00']) note(stamp);
  const yes=note('2000-02-29T00:00:00.1Z');assert.deepEqual(listRange(cfg,{from:'1900-01-01',to:'2101-01-01'},1).map(r=>r.id),[yes.id]);
});
test('cap refuses the whole range before reading any bodies; a conflicting ID is never silently chosen',t=>{
  const {cfg,dir,note}=fixture(t), a=note(iso,'x'.repeat(5000)),b=note(iso,'y'.repeat(5000));
  const audit=fileAudit(t);assert.throws(()=>listRange(cfg,day(common),1),e=>e.code==='ERANGELIMIT' && /拆小/u.test(e.message));
  for(const n of [a,b]) assert.ok(audit.get(n.full)<=160);
  fs.copyFileSync(a.full,path.join(dir,'1998-12-31 04：00：00 随手记-草稿.md'));
  assert.throws(()=>listRange(cfg,day(common),3),{code:'EAMBIGUOUS'});
});
test('v1 private thoughts, editor suffix, attachments and source metadata never enter model input',t=>{
  const {cfg,dir,note}=fixture(t);
  const a=note(iso,'原始','',{v1:true}), b=saveNote(cfg,{...newDraft('原始 😀'),created:iso,thoughts:'点评 #私密'});
  const c=note(iso,'','',{suffix:'\n![图片摘录](./_attachments/private.png)\n'});
  const only=note(iso,'','带图的公开备注',{suffix:'\n![图片摘录](./_attachments/private.png)\n'}),long=note(iso,'😀'.repeat(8192),'x');
  const privateOnly=note(iso,'','',{v1:true});
  const small=note(iso,'😀'.repeat(8192)), corrupt=note();fs.appendFileSync(corrupt.full,Buffer.from([0xff]));
  fs.mkdirSync(path.join(dir,'_attachments'));const picture=path.join(dir,'_attachments','private.png');fs.writeFileSync(picture,'BINARY_SECRET');
  fs.appendFileSync(b.path,'\n## 我的想法\nPRIVATE_SUFFIX\n');const audit=fileAudit(t), all=listRange(cfg,day(common),10);
  const row=n=>all.find(x=>x.id===n.id);
  assert.ok(!JSON.stringify(all).includes('PRIVATE'));assert.equal(audit.has(picture),false);assert.equal(row(a).remark,'');
  assert.equal(row(b).remark,'点评 #私密');assert.equal(row(c).raw,'');assert.match(row(c).issue,/图片.*未送/u);
  assert.equal(row(only).remark,'带图的公开备注');assert.equal(row(only).raw,'');assert.equal(row(only).issue,undefined);
  assert.equal(row(privateOnly).remark,'');assert.match(row(privateOnly).issue,/没有文字原文/u);assert.equal(row(c).canArchive,undefined);
  assert.match(row(long).issue,/32769 UTF-8 字节.*仅显示预览/u);assert.equal(row(long).remark,'x');assert.ok(row(long).raw.length<=4096);
  assert.equal(row(small).issue,undefined);assert.equal(row(small).raw.length,16384);
  for(const n of [a,c,only,long,corrupt]) assert.equal(row(n).digest,sha(fs.readFileSync(n.full)));
  assert.equal(revalidateSource(cfg,row(c)),true);assert.equal(revalidateSource(cfg,row(long)),true);
  assert.match(row(corrupt).issue,/结构或编码/u);assert.equal(row(corrupt).canArchive,false);assert.throws(()=>revalidateSource(cfg,row(corrupt)),{code:'ESTALE'});
  fs.appendFileSync(c.full,'external change');assert.throws(()=>revalidateSource(cfg,row(c)),{code:'ESTALE'});
});
test('unsafe paths never open, safe but individually unreadable rows stay visible; no invented SHA',t=>{
  const {cfg,root,dir,note}=fixture(t), a=note(), large=note(), gone=note(), hard=note();
  const outside=path.join(root,'outside.md');fs.linkSync(hard.full,outside);fs.truncateSync(large.full,2*1024*1024+1);
  const realOpen=fs.openSync;let opens=0;t.mock.method(fs,'openSync',(p,...args)=>{
    assert.notEqual(p,hard.full);assert.notEqual(p,outside);
    if(p===gone.full && ++opens===2) throw Object.assign(Error(),{code:'EACCES'});return realOpen(p,...args);
  });
  const out=listRange(cfg,day(common),4);assert.deepEqual(new Set(out.map(x=>x.id)),new Set([a.id,large.id,gone.id]));
  for(const n of [large,gone]){const r=out.find(x=>x.id===n.id);assert.ok(r.issue);assert.equal(r.digest,'');assert.throws(()=>revalidateSource(cfg,r),{code:'ESTALE'});}
  const source=out.find(x=>x.id===a.id);fs.renameSync(a.full,path.join(dir,'aside.md'));fs.copyFileSync(path.join(dir,'aside.md'),a.full);
  assert.throws(()=>revalidateSource(cfg,source),{code:'ESTALE'}); // same bytes but another inode
});
test('single scan budgets refuse with no silent partial results, even if item count fits',t=>{
  const {cfg,note}=fixture(t);for(let i=0;i<17;i++){const n=note();fs.truncateSync(n.full,2*1024*1024);}
  const audit=fileAudit(t);
  assert.throws(()=>listRange(cfg,day(common),20),{code:'ERANGEIOLIMIT'});
  const total=[...audit.values()].reduce((a,b)=>a+b,0);assert.ok(total<=32*1024*1024+17*160);
});
test('a huge total of even out-of-range date headers fails closed under a separate byte budget',t=>{
  const {cfg,note}=fixture(t);const longTitle='t'.repeat(90000);
  for(let i=0;i<52;i++) note('2001-01-01T00:00:00Z','untouched','',{title:longTitle});
  const audit=fileAudit(t);assert.throws(()=>listRange(cfg,day(common),1),{code:'ERANGEIOLIMIT'});
  assert.ok([...audit.values()].reduce((a,b)=>a+b,0)<=8*1024*1024);
});
test('catalog uses only safe relative names, preserves duplicate basenames, and never reads notes',t=>{
  const {root,cfg,dir,note}=fixture(t);note();const file=(rel,data='SECRET')=>{
    const p=path.join(cfg.vault,rel);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,data);return p;
  };
  const one=file('项目/知识 #1/架构.md'), two=file('工作 (A)/架构.md'), top=file('根笔记.MD');
  for(const rel of ['.obsidian/a.md','plugins/插件.md','a/.hidden/a.md','_attachments/note.md','附件/a.md','assets/a.md','node_modules/a.md','收件箱/摘录/子目录/secret.md','ordinary.txt']) file(rel);
  const outside=path.join(root,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'private.md'),'private');
  fs.symlinkSync(outside,path.join(cfg.vault,'jump'),process.platform==='win32'?'junction':'dir');fs.linkSync(path.join(outside,'private.md'),path.join(cfg.vault,'hard.md'));
  t.mock.method(fs,'openSync',()=>assert.fail('catalog must not open any note or asset'));
  const cat=catalogVault(cfg);assert.deepEqual(cat.notes,[path.basename(top),'工作 (A)/架构.md','项目/知识 #1/架构.md'].sort());assert.equal(cat.truncated,false);
  assert.ok(cat.folders.includes('收件箱'));assert.ok(cat.folders.includes('随手记整理'));assert.ok(!fs.existsSync(path.join(cfg.vault,'随手记整理')));
  assert.equal(verifyCatalogEntry(cfg,cat,'项目/知识 #1/架构.md',{note:true}),true);
  assert.equal(verifyCatalogEntry(cfg,cat,'随手记整理'),true);assert.throws(()=>verifyCatalogEntry(cfg,cat,'不存在'),{code:'ESTALE'});
  assert.throws(()=>verifyCatalogEntry(cfg,{...cat},'.'),{code:'ESTALE'});
  for(const p of ['../坏','.obsidian/插件','随手记/../../坏','abc\\子','con.txt','aux','LPT¹.md','..\\plugins','文件:流','空格结尾 ','a%2fb','folder~1','/ab','a//b','a\u202E.md'])
    assert.equal(isSafeFolder(p,cfg.inbox),false,p);
  assert.equal(isSafeFolder('收件箱/摘录/a','收件箱\\摘录'),false);assert.equal(isSafeNote('项目/知识 #1/架构.md',cfg.inbox),true);assert.equal(isSafeNote('bad.md/just-png.png'),false);
  assert.equal(isSafeFolder('.'),true);assert.equal(isSafeFolder(''),false);assert.equal(isSafeNote('.'),false);
  fs.renameSync(one,one+'.old');fs.copyFileSync(two,one);assert.throws(()=>verifyCatalogEntry(cfg,cat,'项目/知识 #1/架构.md',{note:true}),{code:'ESTALE'});
  assert.ok(fs.existsSync(dir));
});
test('catalog budgets report truncation; fallback cannot be an inbox, occupied file or redirected directory',t=>{
  const {cfg,root}=fixture(t), fallback=path.join(cfg.vault,'随手记整理');const outside=path.join(root,'outside');fs.mkdirSync(outside);
  for(let i=0;i<260;i++) fs.mkdirSync(path.join(cfg.vault,'folder'+i));
  const c=catalogVault(cfg);assert.equal(c.truncated,true);assert.ok(c.folders.length<=256);
  fs.symlinkSync(outside,fallback,process.platform==='win32'?'junction':'dir');assert.throws(()=>verifyCatalogEntry(cfg,c,'随手记整理'),{code:'ESTALE'});
  assert.ok(!catalogVault(cfg).folders.includes('随手记整理'));fs.unlinkSync(fallback);fs.writeFileSync(fallback,'in use');assert.ok(!catalogVault(cfg).folders.includes('随手记整理'));
  fs.unlinkSync(fallback);fs.mkdirSync(fallback);assert.ok(!catalogVault({...cfg,inbox:'随手记整理'}).folders.includes('随手记整理'));
});
