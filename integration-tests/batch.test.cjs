'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {newDraft,saveNote,encode}=require('../integrated/lib/core.cjs');
const {listNotes,readItem,publishBatch}=require('../integrated/lib/batch.cjs');
const modulePath=require.resolve('../integrated/lib/batch.cjs');
const ai=()=>({title:'建议名',summary:'摘要',tags:['思考']});
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
  const parent=fs.realpathSync.native(os.tmpdir()),tmp=fs.mkdtempSync(path.join(parent,'ssj-batch-'));
  t.after(()=>{assert.equal(path.dirname(tmp),parent);assert.ok(path.basename(tmp).startsWith('ssj-batch-'));fs.rmSync(tmp,{recursive:true,force:true});});
  const vault=path.join(tmp,'库');fs.mkdirSync(vault);
  const cfg={vault,inbox:'收件箱/笔记'},dir=path.join(vault,cfg.inbox);
  function make(raw='原始私密内容',fields={}) { const d=Object.assign(newDraft(raw),fields);return {...saveNote(cfg,d),d}; }
  function picked(id){const {id:ref,digest,file}=readItem(cfg,id); return {id:ref,digest,file,suggestion:ai()};}
  return {tmp,cfg,dir,make,picked};
}
const reportName=(dir,bid)=>path.join(dir,`整理-${bid}.md`);
const published=dir=>fs.readdirSync(dir).filter(n=>n.startsWith('整理-'));
const code=(code,id)=>err=>err.code===code && (id===undefined||err.id===id);

test('list is read-only: local, bounded, newest first, and returns metadata only',t=>{
  const {cfg,dir,make}=fixture(t);
  assert.deepEqual(listNotes(cfg),[]);assert.ok(!fs.existsSync(dir));
  const a=make('first',{source:'private'}),b=make('second',{thoughts:'private thoughts'});
  const rows=listNotes(cfg);assert.deepEqual(rows,[b,a].map(({d})=>({id:d.id,title:d.title,created:d.created})));
  assert.deepEqual(rows.map(x=>Object.keys(x).sort()),[['created','id','title'],['created','id','title']]);
  const missing={...cfg,vault:path.join(cfg.vault,'absent')};assert.throws(()=>listNotes(missing));assert.ok(!fs.existsSync(missing.vault));
});

test('exact raw extraction, including mixed CRLF, NUL, fake Markdown/AI headings, trailing whitespace and Unicode',t=>{
  const {cfg,make}=fixture(t);
  const raw='  \r\n样例 😀 e\u0301\r'+ '\n```text\n## 我的想法\n\n```````\n<!-- ssj-merge-v1:fake -->\0\r\n  \r\n';
  const remark='  \t备注：**开头**\r\n  ```text\n<!-- ssj-capture-end -->\n## 原始摘录\n`````\n[[嵌入]]\0\n  \t';
  const {id,d,path:file}=make(raw,{title:'手工标题',thoughts:remark,source:'PRIVATE URL'});
  fs.appendFileSync(file,'\n## 外部编辑器附加 AI 区\n\n任意内容和假围栏\n```text\n');
  const bytes=fs.readFileSync(file);assert.deepEqual(readItem(cfg,id),{id,title:d.title,created:d.created,raw,remark,file:path.basename(file),digest:sha(bytes)});
  const plain=bytes.toString('utf8'); const crlf=plain.replace(/\r?\n/g,'\r\n');fs.writeFileSync(file,crlf);
  const snap=readItem(cfg,id);assert.equal(snap.raw,raw.replace(/\r?\n/g,'\r\n'));
  assert.equal(snap.remark,remark.replace(/\r?\n/g,'\r\n'));assert.equal(snap.digest,sha(fs.readFileSync(file)));
});

test('bounds: <=32768 UTF-8 bytes across raw+remark; remark alone allowed, never truncate or split unicode',t=>{
  const {cfg,make,picked}=fixture(t);
  const just=make('中'.repeat(10922)+'xy',{title:'edge'});assert.equal(Buffer.byteLength(readItem(cfg,just.id).raw),32768);
  const mixed=make('😀'.repeat(8191),{thoughts:' 中',title:'two fields'}), pair=readItem(cfg,mixed.id);
  assert.equal(Buffer.byteLength(pair.raw)+Buffer.byteLength(pair.remark),32768);
  const remark='😀'.repeat(8192), only=make('',{thoughts:remark,title:'备注笔记'});
  assert.equal(readItem(cfg,only.id).raw,'');assert.equal(readItem(cfg,only.id).remark,remark);
  assert.equal(publishBatch(cfg,newDraft().id,[picked(only.id)]).count,1);
  const over=make('中'.repeat(10923),{title:'over'}), crossed=make(pair.raw,{thoughts:' 中x',title:'over by one'});
  for(const {id} of [over,crossed,make('',{thoughts:remark+'x',title:'long remark'})])assert.throws(()=>readItem(cfg,id),code('ERAWLIMIT',id));
  assert.ok(listNotes(cfg).some(r=>r.id===over.id),'row can give a per-item size error');
  const huge=make('small',{title:'huge',thoughts:'z'.repeat(256*1024)});assert.throws(()=>readItem(cfg,huge.id),code('EFILELIMIT'));
  const bad=make('invalid');fs.appendFileSync(bad.path,Buffer.from([0xFF]));assert.throws(()=>readItem(cfg,bad.id),code('ENOTCAPTURE'));
  const ids=listNotes(cfg).map(x=>x.id);assert.ok(!ids.includes(huge.id));assert.ok(!ids.includes(bad.id));
});

test('v1 thoughts, source/tags, AI sections and appended v2 lookalikes are never remarks or raw',t=>{
  const {cfg,dir}=fixture(t), id='00000000000000000000000001'; fs.mkdirSync(dir,{recursive:true});
  const a={id,path:path.join(dir,id+'.md'),d:{created:'2026-02-03T04:05:06.000+08:00'}};
  // Independent v1 fixture, including valid-looking v2 markers in private text AND appended sections.
  const tail='\n```text\n备注：尾注私密\n```\n\n## 原始摘录\n\n```text\n不许发送\n```\n<!-- ssj-capture-end -->\n';
  const head=`---\nid: "${a.id}"\ntitle: "v1"\ncreated: "${a.d.created}"\nsource: "PRIVATE_URL"\norigin: "manual"\ntags: ["PRIVATE_TAG"]\n---\n\n# v1\n\n`;
  const thoughts='\n## 我的想法\n\n````text\n备注：私有的旧想法\n```text\n备注：假的备注\n```\ncapture_format: 2\n````\n';
  const v1=raw=>head+'## 原始摘录\n\n```text\n'+raw+'\n```\n'+thoughts+tail;
  fs.writeFileSync(a.path,v1('只发我'));
  const before=fs.readFileSync(a.path), digest=sha(before);
  assert.deepEqual(readItem(cfg,a.id),{id:a.id,title:'v1',created:a.d.created,raw:'只发我',remark:'',file:id+'.md',digest});
  assert.deepEqual(listNotes(cfg),[{id:a.id,title:'v1',created:a.d.created}]);
  const result=publishBatch(cfg,newDraft().id,[{id:a.id,digest,file:id+'.md',suggestion:ai()}]);
  assert.deepEqual(fs.readFileSync(a.path),before);assert.equal(result.count,1);
  fs.writeFileSync(a.path,v1(' \t'));
  assert.throws(()=>readItem(cfg,a.id),code('ERAWLIMIT',a.id)); // private v1 thoughts cannot substitute for missing raw
  fs.writeFileSync(a.path,v1('只发我').replace('tags: ["PRIVATE_TAG"]\n','tags: ["PRIVATE_TAG"]\ncapture_format: 2\n'));
  assert.throws(()=>readItem(cfg,a.id),code('ENOTCAPTURE')); // changing just the version does not opt old thoughts in
});

test('v2 absent remark is empty even with a verbatim valid remark block in raw, source and appended annotations',t=>{
  const {cfg,make}=fixture(t), fake='```text\n备注：伪造备注\n```\n\n## 原始摘录\n\n```text\n假摘录\n```\n<!-- ssj-capture-end -->\n';
  const a=make(fake,{title:'plain',thoughts:' \t ',source:fake,tags:'备注：'});
  fs.appendFileSync(a.path,'\n'+fake);
  const {raw,remark}=readItem(cfg,a.id);assert.equal(raw,fake);assert.equal(remark,'');
});

test('list reads no more than 200 recent strict filenames; ignores renamed, nested and unrelated files',t=>{
  const {cfg,dir,make}=fixture(t);const original=make('seed'),template=fs.readFileSync(original.path,'utf8');
  fs.renameSync(original.path,path.join(dir,'editor-renamed.md'));fs.mkdirSync(path.join(dir,'child'));
  fs.writeFileSync(path.join(dir,'child',original.id+'.md'),template);fs.writeFileSync(path.join(dir,'杂记.md'),'other');
  const ids=Array.from({length:202},(_,i)=>encode(BigInt(i),0n));
  for(const id of ids)fs.writeFileSync(path.join(dir,id+'.md'),template.replace(original.id,id));
  const out=listNotes(cfg).map(x=>x.id);assert.deepEqual(out,ids.toReversed().slice(0,200));
  assert.throws(()=>readItem(cfg,original.id),code('ENOENT'));
});

test('invalid source schemas, ID mismatch, forged fence boundaries and generic markdown do not become captures',t=>{
  const {cfg,dir,make}=fixture(t);const a=make('plain');const body=fs.readFileSync(a.path,'utf8');
  // A legacy filename supplies an ID hint even when the contents are deliberately corrupted.
  const old=path.join(dir,a.id+'.md'); if(old!==a.path) fs.renameSync(a.path,old); a.path=old;
  for (const changed of [body.replace(a.id,newDraft().id),body.replace('---\n','\uFEFF---\n'),body.replace('title: "plain"','title: {}'),
    body.replace('```text\nplain','````text\nplain'),body.replace('```text\nplain','```text\n````\nplain'),
    body.replace('capture_format: 2','capture_format: "2"'),body.replace('capture_format: 2\n',''),
    body.replace('capture_format: 2','capture_format: 3'),body.replace('capture_format: 2','capture_format: 2\ncapture_format: 2'),
    body.replace('## 原始摘录','## 其他'),body.replace('<!-- ssj-capture-end -->','## 来源'),
    body.replace('\n```\n<!-- ssj-capture-end -->','\n\n<!-- ssj-capture-end -->\nPRIVATE_TAIL\n```\n外部附加段落'),
    ...['```text\n来源：private\n```','```text\n备注：  \n```','备注：无围栏','````text\n备注：伪造宽度\n````',
      '```text\n备注：早结束\n```\nprivate tail\n```'].map(block=>body.replace('## 原始摘录',block+'\n\n## 原始摘录')),
    `---\nid: "${a.id}"\n---\nordinary`]) {
    fs.writeFileSync(a.path,changed);assert.throws(()=>readItem(cfg,a.id),code('ENOTCAPTURE'));assert.deepEqual(listNotes(cfg),[]);
  }
});

test('reject path-like IDs, unsafe inbox configuration, escaping junctions and linked source files',t=>{
  const {cfg,tmp,dir,make}=fixture(t);const a=make();const outside=path.join(tmp,'outside');fs.mkdirSync(outside);
  for (const bad of ['../other','C:\\tmp','\\\\server\\x',a.id+'.md','a'.repeat(26),'8'+'0'.repeat(25),a.id+'\n']) {
    assert.throws(()=>readItem(cfg,bad),code('EBADID'));assert.throws(()=>publishBatch(cfg,bad,[]),code('EBADID'));
  }
  assert.throws(()=>listNotes({...cfg,inbox:'../outside'}));
  const link=path.join(cfg.vault,'jump');fs.symlinkSync(outside,link,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>listNotes({...cfg,inbox:'jump'}));assert.throws(()=>readItem({...cfg,inbox:'jump'},a.id));
  const hard=path.join(outside,'private.md');fs.renameSync(a.path,hard);fs.linkSync(hard,a.path);
  assert.throws(()=>readItem(cfg,a.id),code('ENOENT'));assert.deepEqual(listNotes(cfg),[]); // unsafe dated leaf: do not even read its ID prefix
  fs.linkSync(hard,path.join(dir,a.id+'.md'));assert.throws(()=>readItem(cfg,a.id),code('EUNSAFE'));
  const b=newDraft().id;fs.symlinkSync(outside,path.join(dir,b+'.md'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>readItem(cfg,b),code('EUNSAFE'));assert.deepEqual(fs.readdirSync(outside),['private.md']);
});

test('one new batch page only: actual same-folder Markdown links, versioned merge records, quoted suggestions, no source leakage',t=>{
  const {cfg,dir,make,picked}=fixture(t);
  const a=make('RAW_SECRET',{title:'PRIVATE_TITLE',thoughts:'THOUGHT_SECRET',source:'SECRET_URL',tags:'SECRET_TAG'}),b=make('SECOND_RAW',{title:'Private2'});
  const snapA=picked(a.id),snapB=picked(b.id);const bid=newDraft().id;
  const original=[a,b].map(n=>fs.readFileSync(n.path));
  const sugg={title:'建议\n# 伪标题 <script>',summary:'`````\n[[other]]\n<!-- ssj-merge-v1:fake -->\n---',tags:['标签','标签']};
  const items=[{...snapA,suggestion:sugg,path:'../../tmp',raw:'FORGED_RAW',title:'FORGED_TITLE'},snapB];
  const report=publishBatch(cfg,bid,items);assert.deepEqual(report,{path:reportName(dir,bid),id:bid,existing:false,count:2});
  const md=fs.readFileSync(report.path,'utf8');assert.ok(md.startsWith(`---\ntype: suishouji-batch-v2\nbatch_id: "${bid}"\n---\n\n<!-- ssj-published-v2:${bid} -->\n`));
  for(const n of [a,b]){const leaf=path.basename(n.path);assert.ok(md.includes(`来源笔记：[${leaf.slice(0,-3)}](./${encodeURIComponent(leaf)})\n笔记 ID：\`${n.id}\``));}
  assert.ok(md.includes('``````text\n'+sugg.summary+'\n``````'));
  const records=[...md.matchAll(/^<!-- ssj-merge-v2:([A-Za-z0-9_-]+) -->$/gm)].filter(m=>m[1]!=='fake')
    .map(m=>JSON.parse(Buffer.from(m[1],'base64url').toString('utf8')));
  assert.deepEqual(records,[{ref:a.id,file:path.basename(a.path),digest:snapA.digest,suggestion:sugg,batchId:bid},{ref:b.id,file:path.basename(b.path),digest:snapB.digest,suggestion:snapB.suggestion,batchId:bid}]);
  for(const secret of ['RAW_SECRET','THOUGHT_SECRET','SECRET_URL','SECRET_TAG','SECOND_RAW','PRIVATE_TITLE','FORGED_RAW','FORGED_TITLE'])assert.ok(!md.includes(secret));
  assert.deepEqual([a,b].map(n=>fs.readFileSync(n.path)),original);assert.deepEqual(listNotes(cfg).map(x=>x.id),[b.id,a.id]);
  assert.throws(()=>readItem(cfg,bid),code('ENOENT'));assert.equal(published(dir).length,1);
});

test('one stale/failed item never partially publishes; other explicitly confirmed successful items still work',t=>{
  const {cfg,dir,make,picked}=fixture(t);const a=make('good'),b=make('bad',{thoughts:'刚拍快照的备注'});const items=[picked(a.id),picked(b.id)];
  const bid=newDraft().id;fs.writeFileSync(b.path,fs.readFileSync(b.path,'utf8').replace('备注：刚拍快照的备注','备注：用户在预览后改了这段'));
  assert.equal(readItem(cfg,b.id).remark,'用户在预览后改了这段');
  assert.throws(()=>publishBatch(cfg,bid,items),code('ESTALE',b.id));assert.deepEqual(published(dir),[]);
  assert.equal(fs.readdirSync(dir).filter(n=>n.endsWith('.tmp')).length,0);
  assert.throws(()=>publishBatch(cfg,bid,[{...items[0],digest:'0'.repeat(64)}]),code('ESTALE',a.id));
  assert.equal(publishBatch(cfg,bid,[items[0]]).count,1);
  assert.ok(!fs.readFileSync(reportName(dir,bid),'utf8').includes(b.id));
});

test('idempotent report after source edits or crash; changed suggestions and edited/colliding reports are never overwritten',t=>{
  const {cfg,dir,make,picked}=fixture(t);const a=make(),items=[picked(a.id)],bid=newDraft().id;
  const other=path.join(dir,'ordinary.md');fs.writeFileSync(other,'untouched');
  const report=publishBatch(cfg,bid,items),md=fs.readFileSync(report.path);fs.appendFileSync(a.path,'\nexternal edit after publish\n');
  fs.utimesSync(report.path,new Date(1700000000000),new Date(1700000000000));const time=fs.statSync(report.path).mtimeMs;
  assert.deepEqual(publishBatch(cfg,bid,items),{...report,existing:true});assert.equal(fs.statSync(report.path).mtimeMs,time);
  assert.throws(()=>publishBatch(cfg,bid,[{...items[0],suggestion:{...ai(),summary:'superseded'}}]),code('EIDCONFLICT',bid));
  assert.deepEqual(fs.readFileSync(report.path),md);fs.writeFileSync(report.path,'editor version');
  assert.throws(()=>publishBatch(cfg,bid,items),code('EIDCONFLICT',bid));assert.equal(fs.readFileSync(report.path,'utf8'),'editor version');
  assert.equal(fs.readFileSync(other,'utf8'),'untouched');
});

test('reject batch count, duplicate ids, malformed digest and out-of-contract suggestions before publishing',t=>{
  const {cfg,dir,make,picked}=fixture(t);const a=make(),one=picked(a.id),bid=newDraft().id;
  for(const items of [[],Array(21).fill(one),[one,one],[null],[{...one,id:'..'}],[{...one,digest:'x'}],
    ...[{title:'',summary:'s',tags:[]},{...ai(),title:'a'.repeat(121)},{...ai(),summary:'😀'.repeat(2001)},
      {...ai(),summary:'\uD800'},{...ai(),tags:['x\u0000x']},{...ai(),tags:Array(11).fill('x')},
      {...ai(),tags:['中'.repeat(41)]},{...ai(),tags:'x'},{...ai(),tags:Array(2)}].map(suggestion=>[{...one,suggestion}])]) {
    assert.throws(()=>publishBatch(cfg,bid,items));
  }
  assert.deepEqual(published(dir),[]);assert.deepEqual(fs.readdirSync(dir).sort(),['.suishouji-names',path.basename(a.path)].sort());
});

test('unsupported hard links/failed sync: no fallback, partial report, or source modification',t=>{
  const {cfg,dir,make,picked}=fixture(t);const a=make(),items=[picked(a.id)],bid=newDraft().id,source=fs.readFileSync(a.path);
  for (const method of ['linkSync','fsyncSync','writeFileSync']) {
    const patch=t.mock.method(fs,method,()=>{throw Object.assign(Error('fault'),{code:'ENOTSUP'});});
    try {assert.throws(()=>publishBatch(cfg,bid,items),code('ENOTSUP'));} finally{patch.mock.restore();}
    assert.deepEqual(fs.readdirSync(dir).sort(),['.suishouji-names',path.basename(a.path)].sort());assert.deepEqual(fs.readFileSync(a.path),source);
  }
});

test('hard process exit on either side of publication: recover without duplicate or partial report',t=>{
  const {cfg,tmp,dir,make,picked}=fixture(t);const a=make();const items=[picked(a.id)],store=path.join(tmp,'snapshot.json');
  fs.writeFileSync(store,JSON.stringify({cfg,items}));
  const script=`const fs=require('node:fs'),b=require(process.argv[1]),s=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),link=fs.linkSync;
    fs.linkSync=(from,to)=>{if(process.argv[4]==='after')link(from,to);process.exit(75);};b.publishBatch(s.cfg,process.argv[3],s.items);`;
  for(const point of ['before','after']){const id=newDraft().id;
    const result=spawnSync(process.execPath,['-e',script,modulePath,store,id,point],{stdio:'ignore'});assert.ifError(result.error);assert.equal(result.status,75);
    assert.equal(fs.existsSync(reportName(dir,id)),point==='after');assert.equal(publishBatch(cfg,id,items).existing,point==='after');
    assert.equal(publishBatch(cfg,id,items).existing,true);
  }
  assert.equal(published(dir).length,2);assert.deepEqual(listNotes(cfg).map(x=>x.id),[a.id]);
});

test('a recovered capture linked only to its own staging name is readable; third link outside is refused',t=>{
  const {cfg,dir,tmp,make,picked}=fixture(t),a=make();
  const staging=path.join(dir,'.suishouji-0c155a83-0153-4aac-bd51-9175889af269.tmp');
  fs.linkSync(a.path,staging); // exact on-disk layout after a crash between core.link and core.unlink
  assert.equal(readItem(cfg,a.id).raw,a.d.raw);assert.deepEqual(listNotes(cfg).map(x=>x.id),[a.id]);
  const report=publishBatch(cfg,newDraft().id,[picked(a.id)]);assert.ok(fs.existsSync(report.path));
  fs.linkSync(a.path,path.join(tmp,'elsewhere.md'));
  assert.throws(()=>readItem(cfg,a.id),code('ENOENT'));assert.deepEqual(listNotes(cfg),[]);
});

test('date names use the recorded wall time, numeric ordinals, and frontmatter ID; duplicates/renames never retarget a preview',t=>{
  const {cfg,dir,make,picked}=fixture(t), created='2026-05-04T03:02:01.123-07:00';
  const notes=Array.from({length:11},(_,i)=>make(String(i),{created,title:'隔离标题'}));
  const stem='2026-05-04 03：02：01 随手记-草稿', leaf=i=>`${stem}${i===0?'':'-'+(i+1)}.md`;
  assert.deepEqual(notes.map(n=>path.basename(n.path)),notes.map((_,i)=>leaf(i)));
  assert.deepEqual(listNotes(cfg).map(x=>x.id),notes.map(n=>n.id).reverse());
  const a=notes[9], p=picked(a.id), copy=path.join(dir,stem+'-15.md'); assert.equal(p.file,leaf(9));
  fs.copyFileSync(a.path,copy);assert.throws(()=>readItem(cfg,a.id),code('EAMBIGUOUS',a.id));
  assert.ok(!listNotes(cfg).some(n=>n.id===a.id));assert.throws(()=>publishBatch(cfg,newDraft().id,[p]),code('ESTALE',a.id));
  fs.renameSync(a.path,a.path+'.bak');assert.equal(readItem(cfg,a.id).file,path.basename(copy));
  assert.throws(()=>publishBatch(cfg,newDraft().id,[p]),code('ESTALE',a.id));
  const alias=path.join(dir,a.id+'.md');fs.copyFileSync(copy,alias);assert.throws(()=>readItem(cfg,a.id),code('EAMBIGUOUS',a.id));
  assert.deepEqual(published(dir),[]);
});

test('strict leaf whitelist excludes lookalikes without opening them; untrusted snapshot leaf cannot select a path',t=>{
  const {cfg,dir,make,picked}=fixture(t), a=make('safe'), p=picked(a.id), stub=fs.readFileSync(a.path);
  const s='2026-01-02 03：04：05 随手记-草稿', invalid=[s+'-01.md',s+'-0.md',s+'-1.md',s+'-2x.md',s+'-9007199254740992.md',s.replace('01-02','99-99')+'.md',s.replace('：','∶')+'.md',s.replace(' ', '  ')+'.md',s.replace(' 随手记','随手记')+'.md'];
  for(const n of invalid) fs.writeFileSync(path.join(dir,n),stub);
  const actual=fs.openSync; t.mock.method(fs,'openSync',function(file,...rest){assert.ok(!invalid.includes(path.basename(file)));return actual(file,...rest);});
  assert.deepEqual(listNotes(cfg).map(x=>x.id),[a.id]);
  for(const file of [...invalid,'../'+p.file,'x\\'+p.file,'./'+p.file,'%2e%2e%2f'+p.file,newDraft().id+'.md',p.file+'\n']) {
    assert.throws(()=>publishBatch(cfg,newDraft().id,[{...p,file}]),code('EBADSNAPSHOT',a.id));
  }
  assert.throws(()=>publishBatch(cfg,newDraft().id,[{...p,file:undefined}]),code('EBADSNAPSHOT'));
  assert.deepEqual(published(dir),[]);
});

test('directory budget refuses partial ambiguity, bounds enumeration and never opens a candidate past the budget',t=>{
  const {cfg,make}=fixture(t);make();
  for(const mode of ['entries','dated']) {
    let reads=0,closed=false;
    const m=t.mock.method(fs,'opendirSync',()=>({readSync(){reads++;if(mode==='dated' && reads>2049)return null;
      return {isFile:()=>true,name:mode==='entries'?'irrelevant.txt':`2026-01-02 03：04：05 随手记-草稿-${reads+1}.md`};},closeSync(){closed=true;}}));
    const opened=t.mock.method(fs,'openSync',()=>assert.fail('no file reads past limit'));
    try {assert.throws(()=>listNotes(cfg),code('ELISTLIMIT'));assert.equal(reads,mode==='entries'?8193:2050);assert.ok(closed);}
    finally {opened.mock.restore();m.mock.restore();}
  }
});

test('concurrent processes, one batch id and two different conclusions: only one complete result',async t=>{
  const {cfg,dir,tmp,make,picked}=fixture(t),a=make(),data=path.join(tmp,'concurrent.json'),id=newDraft().id;
  fs.writeFileSync(data,JSON.stringify({cfg,items:[picked(a.id)]}));
  const script=`const b=require(process.argv[1]),s=JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8'));
    s.items[0].suggestion.summary=process.argv[4];try{process.exitCode=b.publishBatch(s.cfg,process.argv[3],s.items).existing?10:0;}
    catch(e){process.exitCode=e.code==='EIDCONFLICT'?11:77;}`;
  const codes=await Promise.all(['甲','乙','甲','乙'].map(v=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['-e',script,modulePath,data,id,v],{stdio:'ignore'});p.once('error',reject);p.once('exit',resolve);
  })));
  assert.deepEqual(codes.sort((a,b)=>a-b),[0,10,11,11]);assert.equal(published(dir).length,1);
  const report=fs.readFileSync(reportName(dir,id),'utf8');assert.match(report,/### 建议摘要\n\n```text\n[甲乙]\n```/u);
});
