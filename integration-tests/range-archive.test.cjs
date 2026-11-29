'use strict';
// Isolated synthetic vaults only. No browser, Obsidian, clipboard, network or model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {crc32,deflateSync} = require('node:zlib');
const {newDraft,saveNote} = require('../integrated/lib/core.cjs');
const {listRange,catalogVault} = require('../integrated/lib/range-read.cjs');
const {archiveOne,archiveLeaf} = require('../integrated/lib/range-archive.cjs');
const reader = require.resolve('../integrated/lib/range-read.cjs'), writer = require.resolve('../integrated/lib/range-archive.cjs');
const range = {from:'2024-04-01',to:'2024-04-01'}, created = '2024-04-01T00:00:00.000+14:00';
const folder = '计划/已审', knowledge = '专题 (测试)/方法 #1([旧]).md';
function fixture(t,draft={}) {
  const parent = fs.realpathSync.native(os.tmpdir()), root = fs.mkdtempSync(path.join(parent,'ssj-range-archive-'));
  const owner = fs.lstatSync(root,{bigint:true});
  t.after(() => {
    assert.equal(path.dirname(root),parent); assert.match(path.basename(root),/^ssj-range-archive-[a-zA-Z0-9]+$/u);
    const now = fs.lstatSync(root,{bigint:true}); assert.ok(now.isDirectory() && now.dev===owner.dev && now.ino===owner.ino);
    assert.equal(fs.realpathSync.native(root),root); fs.rmSync(root,{recursive:true,force:true});
  });
  const vault = path.join(root,'合成库'), cfg = {vault,inbox:'收件 (测试)/摘录#一'};
  fs.mkdirSync(path.join(vault,folder),{recursive:true});
  const known = path.join(vault,knowledge); fs.mkdirSync(path.dirname(known)); fs.writeFileSync(known,'PRIVATE_KNOWLEDGE_BODY');
  const note = saveNote(cfg,{...newDraft('RAW_PRIVATE'),title:'采集标题',created,...draft});
  const [source] = listRange(cfg,range,200), catalog = catalogVault(cfg);
  assert.ok(catalog.notes.includes(knowledge)); assert.ok(catalog.folders.includes(folder));
  const edit = {title:'审定标题',body:'正文',folder,project:'归档项目',tags:['项目/复核','tag-1'],links:[knowledge]};
  const call = (change={},s=source,c=catalog) => archiveOne(cfg,s,{...edit,...change},c);
  return {root,vault,cfg,note:note.path,known,source,catalog,edit,call};
}
function onlyFiles(dir) {
  const out=[]; for (const ent of fs.readdirSync(dir,{withFileTypes:true})) {
    const full=path.join(dir,ent.name); if(ent.isDirectory() && !ent.isSymbolicLink()) out.push(...onlyFiles(full)); else out.push(full);
  } return out;
}
function png() {
  function chunk(name,data) { const b=Buffer.alloc(12+data.length); b.writeUInt32BE(data.length); b.write(name,4,'ascii'); data.copy(b,8); b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4); return b; }
  const hdr=Buffer.from('00000001000000010806000000','hex');
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',hdr),chunk('IDAT',deflateSync(Buffer.from('00ac37c0ff','hex'))),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const expectConflict = {code:'EIDCONFLICT'};

test('publish only reviewed text: real relative backlinks, inert literals and YAML tags, untouched originals',t=>{
  const {cfg,note,known,source,call} = fixture(t);
  const before=[note,known].map(f=>fs.readFileSync(f));
  const body='  代码：\r\n`````js\n<script>alert("x")</script>\n![](https://remote.invalid/i)\n![[嵌入]]\n`````\r\n  ';
  const project='[[项目]] <img src=x>', title='记录 <[标题]> #1', seen=[];
  const open=fs.openSync; const track=t.mock.method(fs,'openSync',(file,...args)=>{seen.push(file);return open(file,...args);});
  let result; try {result=call({body,project,title});} finally {track.mock.restore();}
  assert.ok(!seen.includes(known),'local knowledge note contents never opened');
  assert.deepEqual(result,{file:path.posix.join(folder,archiveLeaf(source,{title})),existing:false});
  assert.match(path.posix.basename(result.file),/^2024-04-01 记录 标题 1-[A-Z0-9]{10}\.md$/u);
  const output=path.join(cfg.vault,result.file), md=fs.readFileSync(output,'utf8');
  assert.ok(md.includes(`type: suishouji-archive-v1\nsource_id: "${source.id}"\nsource_digest: "${source.digest}"\ntags: ["项目/复核", "tag-1"]\n---\n`));
  assert.ok(md.includes('# 记录 &#60;&#91;标题&#93;&#62; &#35;1'));
  assert.ok(md.includes(`\n\`\`\`\`\`\`text\n${body}\n\`\`\`\`\`\`\n`));
  assert.ok(md.includes(`\n\`\`\`text\n${project}\n\`\`\`\n`));
  assert.ok(!md.includes('RAW_PRIVATE') && !md.includes('PRIVATE_KNOWLEDGE_BODY'));
  const active=md.replace(/^(`{3,})text\n[\s\S]*?^\1$/gmu,'');
  assert.doesNotMatch(active,/https?:|<img|<script|!\[|\[\[/u);
  const hrefs=[...active.matchAll(/\]\(([^\s()]+)\)/gu)].map(m=>m[1]); assert.equal(hrefs.length,2);
  assert.ok(hrefs[1].includes('%23') && hrefs[1].includes('%28') && hrefs[1].includes('%29'));
  assert.deepEqual(hrefs.map(h=>path.resolve(path.dirname(output),...h.split('/').map(decodeURIComponent))),[note,known]);
  assert.deepEqual([note,known].map(f=>fs.readFileSync(f)),before);
});

test('same reviewed bytes retry unchanged; cross-folder, edit, move, delete and occupied target never fork or overwrite',t=>{
  const {vault,source,call}=fixture(t);
  const result=call({folder:'.'}); assert.equal(path.posix.dirname(result.file),'.');
  const output=path.join(vault,result.file), old=new Date(1700000000000); fs.utimesSync(output,old,old);
  assert.deepEqual(call({folder:'.'}),{...result,existing:true}); assert.equal(fs.statSync(output).mtimeMs,+old);
  for (const change of [{folder:'.',title:'改名'},{folder:'.',body:'内容改变'},{folder:'.',links:[]},{folder:'.',tags:[]},{}]) assert.throws(()=>call(change),expectConflict);
  fs.appendFileSync(output,'人工补充'); const saved=fs.readFileSync(output); assert.throws(()=>call({folder:'.'}),expectConflict); assert.deepEqual(fs.readFileSync(output),saved);
  const moved=path.join(vault,'手动改名.md'); fs.renameSync(output,moved); assert.throws(()=>call({folder:'.'}),expectConflict); assert.ok(!fs.existsSync(output));
  fs.unlinkSync(moved); assert.throws(()=>call({folder:'.'}),expectConflict); assert.ok(!fs.existsSync(output));
  assert.ok(!onlyFiles(vault).some(f=>f.endsWith(`${source.id.slice(-10)}.md`)));
  const other=fixture(t), target=path.join(other.vault,folder,archiveLeaf(other.source,other.edit));
  fs.writeFileSync(target,'existing unrelated file'); assert.throws(()=>other.call(),expectConflict); assert.equal(fs.readFileSync(target,'utf8'),'existing unrelated file');
});

test('preapproved fallback is created only on approval and remains one relative archive',t=>{
  const {vault,call}=fixture(t), dest=path.join(vault,'随手记整理'); assert.ok(!fs.existsSync(dest));
  const r=call({folder:'随手记整理',links:[],tags:[],project:''}); assert.equal(path.posix.dirname(r.file),'随手记整理');
  assert.deepEqual(call({folder:'随手记整理',links:[],tags:[],project:''}),{...r,existing:true});
  assert.deepEqual(fs.readdirSync(dest),[path.posix.basename(r.file)]);
});

test('reject unsafe edit fields and forged hidden, plugin, absolute or unlisted paths even when catalog is tampered',t=>{
  const {vault,source,catalog,call}=fixture(t), before=onlyFiles(vault);
  for (const change of [{title:' '},{title:'X\ninvalid'},{title:'😀'.repeat(121)},{project:'bad\rfield'},{body:'bad\u0000'},{body:'中'.repeat(90000)},
    {tags:['#test']},{tags:['a\ntags: [x]']},{tags:['x//y']},{tags:['123']},{tags:Array(1)},{tags:['x'.repeat(41)]},{links:Array(6).fill(knowledge)},
    {folder:'未列目录'},{links:['未列笔记.md']}]) assert.throws(()=>call(change),{code:'EBADARCHIVE'});
  for(const p of ['../x','C:/x','//s/x','d\\x','file:///x','x/..','x//y','a./z','x/.obsidian','node_modules/x','坏\n名','%2e%2e','NUL','x:stream']) {
    catalog.folders.push(p); catalog.notes.push(p+'/f.md');
    assert.throws(()=>call({folder:p}),{code:'EBADARCHIVE'}); assert.throws(()=>call({links:[p+'/f.md']}),{code:'EBADARCHIVE'});
  }
  for(const leaf of ['../other.md','.hidden.md','https://else.invalid/n.md','nested/name.md']) assert.throws(()=>call({}, {...source,file:leaf}),{code:'EBADARCHIVE'});
  assert.throws(()=>call({},source,structuredClone(catalog)),{code:'ESTALE'});
  assert.deepEqual(onlyFiles(vault),before);
});

test('source rename, whole-file change, duplicate ID and same-bytes different inode invalidate the review',t=>{
  for(const op of ['rename','edit','ambiguous','replace']) {
    const {note,source,call,vault}=fixture(t), dir=path.dirname(note), dst=path.join(dir,source.id+'.md');
    if(op==='rename') fs.renameSync(note,dst);
    if(op==='edit') fs.appendFileSync(note,'\neditor suffix');
    if(op==='ambiguous') fs.copyFileSync(note,dst);
    if(op==='replace') {fs.renameSync(note,note+'.old');fs.copyFileSync(note+'.old',note);}
    assert.throws(()=>call(),{code:'ESTALE'}); assert.ok(!fs.existsSync(path.join(vault,'.suishouji-archive')));
  }
});

test('pure image capture: verify whole Markdown again without opening the attachment or invoking AI',t=>{
  const {vault,note,source,call}=fixture(t,{raw:'',thoughts:'',imagePng:png()}); assert.equal(source.raw,''); assert.ok(source.issue);
  const open=fs.openSync; const trap=t.mock.method(fs,'openSync',(file,...rest)=>{ assert.ok(!String(file).includes('_attachments')); return open(file,...rest); });
  let result; try {result=call({body:'看过原图后的手动说明'});} finally {trap.mock.restore();}
  const md=fs.readFileSync(path.join(vault,result.file),'utf8'); assert.ok(md.includes('看过原图后的手动说明')); assert.doesNotMatch(md,/!\[|\.png|data:image/iu);
  fs.appendFileSync(note,'changed'); assert.throws(()=>call({body:'看过原图后的手动说明'}),{code:'ESTALE'});
});

test('catalog identities reject replaced ancestor, swapped link, hard-linked target and redirected private index',t=>{
  for(const op of ['folder','knowledge','hardlink','index-junction','linked-destination']) {
    const {root,vault,known,source,edit,call}=fixture(t), dst=path.join(vault,folder,archiveLeaf(source,edit));
    const outside=path.join(root,'outside'); fs.mkdirSync(outside);
    if(op==='folder'){const d=path.join(vault,'计划');fs.renameSync(d,d+'.old');fs.mkdirSync(path.join(d,'已审'),{recursive:true});}
    if(op==='knowledge'){fs.renameSync(known,known+'.old');fs.copyFileSync(known+'.old',known);}
    if(op==='hardlink') fs.linkSync(known,path.join(outside,'also.md'));
    if(op==='index-junction') fs.symlinkSync(outside,path.join(vault,'.suishouji-archive'),process.platform==='win32'?'junction':'dir');
    if(op==='linked-destination') {fs.writeFileSync(path.join(outside,'private'),'private');fs.linkSync(path.join(outside,'private'),dst);}
    assert.throws(()=>call());
    if(op==='linked-destination') assert.equal(fs.readFileSync(dst,'utf8'),'private'); else assert.ok(!fs.existsSync(dst));
    assert.deepEqual(fs.readdirSync(outside),op==='linked-destination'?['private']:op==='hardlink'?['also.md']:[]);
  }
});

// Inject a filesystem change AFTER the archive's file data has been flushed and closed,
// but BEFORE the final no-replace link. No source or knowledge content is rewound.
function afterNoteClose(t,folderPath,fn) {
  const open=fs.openSync, close=fs.closeSync, fds=new Map(); let fired=false;
  const a=t.mock.method(fs,'openSync',(file,...args)=>{
    const fd=open(file,...args); if(typeof file==='string' && path.dirname(file)===folderPath && String(args[0])==='wx') fds.set(fd,file); return fd;
  });
  const b=t.mock.method(fs,'closeSync',fd=>{const tmp=fds.get(fd); fds.delete(fd);close(fd); if(tmp&&!fired){fired=true;fn(tmp);}});
  return ()=>{a.mock.restore();b.mock.restore();assert.ok(fired);};
}
test('source, selected knowledge leaf, target directory and staging file checked after fsync; do not unlink a swapped path',t=>{
  for(const op of ['source','link','directory','staging']) {
    const {root,vault,known,note,source,edit,call}=fixture(t), dir=path.join(vault,folder), dst=path.join(dir,archiveLeaf(source,edit));
    const outside=path.join(root,'outside');fs.mkdirSync(outside);
    let staged; const restore=afterNoteClose(t,dir,tmp=>{
      staged=path.basename(tmp);
      if(op==='source') fs.appendFileSync(note,'late edit');
      if(op==='link') {fs.renameSync(known,known+'.old');fs.copyFileSync(known+'.old',known);}
      if(op==='directory') {fs.renameSync(dir,dir+'.old');fs.symlinkSync(outside,dir,process.platform==='win32'?'junction':'dir');}
      if(op==='staging') {fs.renameSync(tmp,tmp+'.old');fs.writeFileSync(tmp,'replacement');}
    });
    try {assert.throws(()=>call(),{code:'ESTALE'});} finally {restore();}
    assert.ok(!fs.existsSync(dst)); assert.deepEqual(fs.readdirSync(outside),[]);
    if(op==='staging') assert.equal(fs.readFileSync(path.join(dir,staged),'utf8'),'replacement');
  }
});

test('failed write, flush or unsupported no-replace link does not fall back to a partial file',t=>{
  for(const method of ['writeFileSync','fsyncSync','linkSync']) {
    const {vault,note,call}=fixture(t), original=fs.readFileSync(note);
    const patch=t.mock.method(fs,method,()=>{throw Object.assign(Error('synthetic failure'),{code:'ENOTSUP'});});
    try {assert.throws(()=>call(),{code:'ENOTSUP'});} finally {patch.mock.restore();}
    assert.deepEqual(fs.readdirSync(path.join(vault,folder)),[]);assert.ok(!onlyFiles(vault).some(p=>p.endsWith('.tmp')));
    assert.deepEqual(fs.readFileSync(note),original); assert.equal(call().existing,false);
  }
});
test('unpublished reservation permits fresh source and corrected body at the same destination',t=>{
  const {cfg,note,edit,call}=fixture(t), link=fs.linkSync;
  const interrupted=t.mock.method(fs,'linkSync',(from,to)=>{
    if(to.endsWith('.md')) throw Object.assign(Error('synthetic disk failure'),{code:'ENOSPC'}); return link(from,to);
  });
  try {assert.throws(()=>call(),{code:'ENOSPC'});} finally {interrupted.mock.restore();}
  fs.appendFileSync(note,'\nreviewed source change'); const [fresh]=listRange(cfg,range,200), cat=catalogVault(cfg);
  const corrected={...edit,body:'重新审核后的内容'}; assert.equal(archiveOne(cfg,fresh,corrected,cat).existing,false);
  assert.equal(archiveOne(cfg,fresh,corrected,cat).existing,true); assert.throws(()=>archiveOne(cfg,fresh,edit,cat),expectConflict);
});
const childScript=`const fs=require('node:fs'),read=require(process.argv[1]),archive=require(process.argv[2]);
const {cfg,range,edit}=JSON.parse(process.argv[3]),mode=process.argv[4],rows=read.listRange(cfg,range,200),catalog=read.catalogVault(cfg);
if(mode==='before'||mode==='after') {const link=fs.linkSync;fs.linkSync=(a,b)=>{if(b.endsWith('.md')){if(mode==='after')link(a,b);process.exit(75);}return link(a,b);};}
try{process.exitCode=archive.archiveOne(cfg,rows[0],edit,catalog).existing?10:0;}catch(e){process.exitCode=e.code==='EIDCONFLICT'?11:77;}`;
const argsFor=(cfg,edit,mode)=>['-e',childScript,reader,writer,JSON.stringify({cfg,range,edit}),mode];
test('process death on either side of no-replace link: retry produces or recovers precisely one complete archive',t=>{
  for(const mode of ['before','after']) {
    const {cfg,edit,call}=fixture(t); const child=spawnSync(process.execPath,argsFor(cfg,edit,mode),{stdio:'inherit'});
    assert.ifError(child.error); assert.equal(child.status,75);
    assert.equal(call().existing,mode==='after'); assert.equal(call().existing,true);
    assert.equal(fs.readdirSync(path.join(cfg.vault,folder)).filter(n=>n.endsWith('.md')).length,1);
  }
});
test('independent sessions cannot fork one reviewed source into two chosen folders',async t=>{
  const {cfg,edit,source}=fixture(t);
  const results=await Promise.all([folder,'.',folder,'.'].map(f=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,argsFor(cfg,{...edit,folder:f},'normal'),{stdio:'inherit'});
    child.once('error',reject);child.once('exit',resolve);
  })));
  assert.deepEqual(results.sort((a,b)=>a-b),[0,10,11,11]); assert.equal(onlyFiles(cfg.vault).filter(p=>p.endsWith(source.id.slice(-10)+'.md')).length,1);
});
