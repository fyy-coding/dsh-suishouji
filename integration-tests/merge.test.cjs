'use strict';

// No Obsidian install, credentials, network or third-party test packages. The real collector
// and publisher supply fixtures; only Obsidian's host objects, DOM and Vault.process are mocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Module } = require('node:module');
const { createHash } = require('node:crypto');
const { newDraft, saveNote } = require('../integrated/lib/core.cjs');
const batch = require('../integrated/lib/batch.cjs');
const { readItem, publishBatch } = batch;
const { organizer } = require('../integrated/lib/organizer.cjs');
const pluginPath = require.resolve('../obsidian-merge/main.js');
const code = fs.readFileSync(pluginPath, 'utf8');
const suggest = {title:'建议题名',summary:'整段建议',tags:['甲','乙']};
const bytes = f => fs.readFileSync(f);
const h = b => createHash('sha256').update(b).digest('hex');
// Frozen historical producer output, including the optional immediate AI area. Only the ID varies.
// Kept inline so this suite also runs in the integrated source archive without the legacy app.
function writeLegacy(loc,id) {
  const dir=path.join(loc.vault,loc.inbox), file=path.join(dir,id+'.md'); fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,[
    '---',`id: "${id}"`,'title: "历史笔记"','created: "2026-01-02T03:04:05.000+08:00"','source: "书"','origin: "manual"','tags: ["旧"]','---',
    '', '# 历史笔记', '', '## 原始摘录', '', '```text','旧摘录\r\n\t','```','','## 我的想法','','```text','当时的想法\n','```',
    '', '## AI 建议（已确认）', '', '### 建议标题', '', '```text','旧标题','```','','### 建议摘要','','```text','旧摘要','```',
    '', '### 建议标签', '', '```text','旧签','```',''
  ].join('\n'),{flag:'wx'}); return file;
}
class TFile { constructor(p) { this.path = p; } }
class MarkdownView { constructor(file) { this.file=file; this.getMode=()=>'preview'; } }
class FileSystemAdapter {
  constructor(dir) { this.dir=dir; }
  getBasePath() { return this.dir; }
  getFullPath(p) { return path.join(this.dir,...p.split('/')); }
}
class El {
  constructor(tag) { this.tag=tag; this.children=[]; this.textContent=''; this.ownerDocument={createElement:n=>new El(n)}; }
  appendChild(child) { this.children.push(child); }
  focus() {}
  replaceChildren() { this.children=[]; }
  nodes() { return [this,...this.children.flatMap(n=>n.nodes())]; }
}
function harness(t, options={}) {
  const base=fs.realpathSync.native(os.tmpdir()), root=fs.mkdtempSync(path.join(base,'ssj-merge-test-'));
  t.after(()=>{
    assert.equal(path.dirname(root),base); assert.match(path.basename(root),/^ssj-merge-test-/);
    fs.rmSync(root,{recursive:true,force:true});
  });
  const loc={vault:path.join(root,'库'),inbox:'收件箱/随手记'}; fs.mkdirSync(loc.vault);
  const batchId=options.batchId||newDraft().id;
  const drafts=Array.from({length:options.n||1},(_,i)=>{
    const d={...newDraft(`摘录 ${i} ![[不要展开]]\r\n\n`),thoughts:'私人想法\n',source:'纸质书'};
    return {...d,...options.note?.(d,i,batchId)};
  });
  const paths=drafts.map((d,i)=>options.legacyFirst && i===0 ? writeLegacy(loc,d.id) : saveNote(loc,d,options.firstAI?suggest:null).path);
  paths.forEach((p,i)=>options.beforePublish?.(p,i,drafts[i].id));
  const orig=paths.map(bytes), ids=drafts.map(x=>x.id);
  const items=ids.map((id,i)=>({...readItem(loc,id),suggestion:options.suggestion?.[i]||suggest}));
  const publication=publishBatch(loc,batchId,items);
  const toRel=file=>path.relative(loc.vault,file).split(path.sep).join('/');
  const files=paths.map(p=>new TFile(toRel(p))), page=new TFile(toRel(publication.path));
  const map=new Map([...files,page].map(f=>[f.path,f]));
  const ctx={root,loc,orig,ids,batchId,paths,files,page,map,items,published:publication.path,modals:[],notices:[],
    touched:[],commits:[],scans:0,commands:[],leaves:[],choice:'确认追加',active:page,view:new MarkdownView(page)};
  const adapter=new FileSystemAdapter(loc.vault);
  const app={vault:{adapter,getAbstractFileByPath:p=>{ctx.lookups=(ctx.lookups||0)+1; return map.get(p)||null;},
    async process(file,fn) {
      ctx.touched.push(file.path); ctx.inside?.(file); const p=adapter.getFullPath(file.path);
      const result=fn(ctx.callbackText ?? fs.readFileSync(p,'utf8'));
      assert.equal(typeof result,'string','callback must return synchronously or throw');
      fs.writeFileSync(p,result); ctx.commits.push(file.path); return result;
    }}, workspace:{getActiveFile:()=>ctx.active,getActiveViewOfType:Type=>ctx.view instanceof Type?ctx.view:null,
      iterateAllLeaves:fn=>{ctx.scans++; ctx.leaves.forEach(fn);}}};
  class Modal {
    constructor() { this.contentEl=new El('root'); }
    open() {
      this.onOpen(); const nodes=this.contentEl.nodes(), labels=nodes.map(n=>n.textContent); ctx.modals.push(labels);
      // Keep interaction asynchronous, like the real confirmation UI. Propagate mock assertion failures separately.
      queueMicrotask(()=>{
        try {
          const isPreview=labels.includes('合入 AI 整理区：写入前确认');
          if (isPreview) ctx.atPreview?.();
          if (isPreview && ctx.choice==='escape') { this.close(); return; }
          const btn=nodes.find(n=>n.tag==='button' && n.textContent.startsWith(isPreview?ctx.choice:'关闭')) || nodes.find(n=>n.tag==='button');
          btn.onclick();
        } catch(error) { ctx.uiError=error; this.close(); }
      });
    }
    close() { this.onClose(); }
  }
  class Plugin { constructor() { this.app=app; } addCommand(c) { ctx.commands.push(c); } }
  class Notice { constructor(s) { ctx.notices.push(s); } }
  const api={Plugin,Modal,Notice,TFile,MarkdownView,FileSystemAdapter};
  const mod=new Module(pluginPath); mod.filename=pluginPath;
  mod.require=id=>{if(id==='obsidian')return api; assert.ok(['fs','path','crypto','util'].includes(id), 'unexpected plugin import: '+id); return require(id);};
  mod._compile(code,pluginPath); ctx.plugin=new mod.exports(); ctx.plugin.onload();
  ctx.app=app;
  ctx.run=async()=>{await ctx.commands[0].callback(); if(ctx.uiError)throw ctx.uiError;};
  ctx.ui=()=>ctx.modals.flat().join('\n')+'\n'+ctx.notices.join('\n');
  return ctx;
}
function rewriteRecord(page,fn) {
  const before=fs.readFileSync(page,'utf8');
  const result=before.replace(/(<!-- ssj-merge-v2:)([A-Za-z0-9_-]+)( -->)/u,(_,a,token,b)=>{
    const x=JSON.parse(Buffer.from(token,'base64url').toString('utf8'));
    const change=fn(x); return a+Buffer.from(typeof change==='string'?change:JSON.stringify(change)).toString('base64url')+b;
  });
  fs.writeFileSync(page,result);
}
test('static desktop manifest, one command only; load makes no vault lookup/scan',t=>{
  const manifest=require('../obsidian-merge/manifest.json'); assert.equal(manifest.minAppVersion,'1.1.1'); assert.equal(manifest.isDesktopOnly,true);
  const a=harness(t); assert.equal(a.commands.length,1); assert.equal(a.scans,0); assert.equal(a.lookups,undefined); assert.deepEqual(a.commits,[]);
});
test('cancel button / Escape / unload at preview make no process call and leave bytes intact',async t=>{
  for (const mode of ['取消','escape','unload']) {
    const a=harness(t); if(mode==='unload')a.atPreview=()=>a.plugin.onunload(); else a.choice=mode;
    await a.run(); assert.deepEqual(a.touched,[]); assert.deepEqual(bytes(a.paths[0]),a.orig[0]); assert.match(a.ui(),/待追加/);
  }
});
test('actual producer compatibility: canonical batch, literal suggestion, append only; repeat no-op',async t=>{
  const s={title:'<img src="https://example.invalid/u">',summary:'````````\n<!-- ssj-merge-v1:bad -->\n![[other]]\n[click](https://example.invalid)\n<iframe></iframe>',tags:[]};
  const a=harness(t,{firstAI:true,suggestion:[s]}); const pageBefore=bytes(a.published);
  await a.run(); assert.deepEqual(a.notices,[]); assert.deepEqual(a.commits,[a.files[0].path]);
  const now=bytes(a.paths[0]); assert.deepEqual(now.subarray(0,a.orig[0].length),a.orig[0]);
  const extra=now.subarray(a.orig[0].length).toString('utf8'); assert.ok(extra.includes(`\n## AI 整理区（已确认）\n`));
  assert.ok(extra.includes('`'.repeat(9)+'text\n'+s.summary+'\n'+'`'.repeat(9))); assert.ok(extra.includes('```text\n'+s.title+'\n```'));
  assert.deepEqual(bytes(a.published),pageBefore); assert.match(a.ui(),/已追加/); assert.ok(a.ui().includes(s.summary));
  await a.run(); assert.match(a.ui(),/已合入/); assert.equal(a.touched.length,1); assert.deepEqual(bytes(a.paths[0]),now);
});
test('one real publication merges old notes and v2.1 raw-only, remark-only and combined notes, byte-for-byte',async t=>{
  const raw='\r\n  摘录 e\u0301 😀\n`````````\n## 我的想法\n<!-- ssj-capture-end -->\r\n\t';
  const remark='  跨行备注\r\n```````\n## 原始摘录\n<!-- ssj-capture-end -->\n';
  const a=harness(t,{n:4,legacyFirst:true,note:(d,i,b)=>({title:'标题 ![[x]]\n<&>',raw:i===2?'':raw,
    thoughts:i===1?' \t\n':remark+`<!-- ssj-applied-v1:${b}:${d.id} -->\r\n`})});
  const expected=a.ids.map((id,i)=>({raw:i===0?'旧摘录\r\n\t':i===2?'':raw,
    remark:i<2?'':remark+`<!-- ssj-applied-v1:${a.batchId}:${id} -->\r\n`}));
  const readFields=id=>{const {raw,remark}=readItem(a.loc,id); return {raw,remark};};
  assert.deepEqual(a.ids.map(readFields),expected);
  assert.ok(!a.orig[0].includes('capture_format:')); assert.ok(a.orig[0].includes('## 我的想法'));
  for(const before of a.orig.slice(1)) assert.ok(before.includes('\ncapture_format: 2\n---\n'));
  assert.ok(!a.orig[1].includes('备注：')); assert.ok(a.orig[2].includes('````````text\n备注：'+remark));
  assert.ok(a.orig[3].includes('``````````text\n'+raw));
  const report=bytes(a.published); await a.run(); assert.deepEqual(a.commits,a.files.map(f=>f.path));
  const merged=a.paths.map(bytes);
  for(const [i,now] of merged.entries()) {
    assert.deepEqual(now.subarray(0,a.orig[i].length),a.orig[i]);
    assert.ok(now.subarray(a.orig[i].length).toString().startsWith('\n## AI 整理区（已确认）\n'));
  }
  assert.deepEqual(a.ids.map(readFields),expected); assert.deepEqual(bytes(a.published),report);
  await a.run(); assert.equal(a.touched.length,4); assert.deepEqual(a.paths.map(bytes),merged);
});
test('frozen v1 report + original ID file: retry with no file snapshot, append once, no migration or rewrite',async t=>{
  const ref='00000000000000000000000001', batchId='00000000000000000000000002';
  const a=harness(t,{legacyFirst:true,batchId,note:()=>({id:ref})});
  // Historical wire fixture, independent of current publish/parse routines. writeLegacy supplies
  // fixed historical source bytes; computing their SHA here lets this fixture also verify CRLF.
  const digest=h(a.orig[0]), token=Buffer.from(JSON.stringify({ref,digest,suggestion:{title:'建议题名',summary:'整段建议',tags:['甲','乙']},batchId})).toString('base64url');
  const old=['---','type: suishouji-batch-v1',`batch_id: "${batchId}"`,'---','',`<!-- ssj-published-v1:${batchId} -->`,'',
    '# AI 批量整理','','已确认 1 条建议。原笔记未被改写，点击来源链接可查看摘录。','','## 1. 整理建议','',`来源笔记：[[${ref}]]`,`笔记 ID：\`${ref}\``,'',
    `<!-- ssj-merge-v1:${token} -->`,'','### 建议标题','','```text','建议题名','```','','### 建议摘要','','```text','整段建议','```','',
    '### 建议标签','','```text','甲，乙','```',''].join('\n');
  fs.writeFileSync(a.published,old);const snapshot={id:ref,digest,suggestion:suggest};
  assert.equal(publishBatch(a.loc,batchId,[snapshot]).existing,true);await a.run();await a.run();
  assert.deepEqual(a.commits,[a.files[0].path]);assert.match(a.ui(),/已合入/u);
  assert.equal(publishBatch(a.loc,batchId,[snapshot]).existing,true);assert.equal(bytes(a.published).toString(),old);
});

test('v2 record must carry one strict same-folder leaf even with matching visible encoded link; never search for a missing target',async t=>{
  const a=harness(t), src=bytes(a.published).toString(), leaf=path.basename(a.paths[0]);
  const link=file=>`[${file.slice(0,-3)}](./${encodeURIComponent(file)})`;
  for(const file of ['../'+leaf,'x\\'+leaf,'C:'+leaf,'%2f'+leaf,leaf+'\n',newDraft().id+'.md',leaf.replace('.md','-01.md'),
    leaf.replace('.md','-9007199254740992.md'),leaf.replace('：',':')]) {
    fs.writeFileSync(a.published,src.replace(link(leaf),link(file)));rewriteRecord(a.published,x=>({...x,file}));
    const before=a.notices.length;await a.run();assert.equal(a.notices.length,before+1,file);assert.deepEqual(a.touched,[]);
  }
  // A well-formed different sibling is NOT a reason to fall back to the internal ID or a vault scan.
  const absent='2026-01-02 03：04：05 随手记-草稿-20.md';
  fs.writeFileSync(a.published,src.replace(link(leaf),link(absent)));rewriteRecord(a.published,x=>({...x,file:absent}));
  await a.run();assert.deepEqual(a.touched,[]);assert.match(a.ui(),/没有名称完全相符/);
});

test('real publisher binds the handwritten tail in the digest; merge skips it instead of appending through it',async t=>{
  const a=harness(t,{n:2,beforePublish:p=>fs.appendFileSync(p,'\n我的后记\n```text\n备注：后写的字\n```\n<!-- ssj-capture-end -->\n'),legacyFirst:true});
  for(const [i,it] of a.items.entries()) assert.equal(it.digest,h(a.orig[i]));
  await a.run(); assert.deepEqual(a.touched,[]); assert.deepEqual(a.paths.map(bytes),a.orig); assert.match(a.ui(),/尾段/u);
});
test('image note: real save → remark-only organizer → published batch → append preserves PNG and exact Markdown',async t=>{
  const imagePng='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQs4n6DwAC5AG0HngVlgAAAABJRU5ErkJggg==';
  const png=Buffer.from(imagePng,'base64'), remark='  图片里的进度\r\n明天核对\t';
  const a=harness(t,{note:()=>({title:'图片摘录',raw:'',thoughts:remark,imagePng})}), id=a.ids[0];
  const file=id+'-'+h(png)+'.png', image=path.join(path.dirname(a.paths[0]),'_attachments',file);
  const ref=`![图片摘录](./_attachments/${file})`;
  assert.deepEqual(bytes(image),png); assert.ok(a.orig[0].toString('utf8').endsWith('<!-- ssj-capture-end -->\n\n'+ref+'\n'));
  // Use the same organizer + real batch API as the host. Only the model response is a stub.
  const sent=[], m=organizer(batch,async input=>{sent.push(input); return suggest;},()=>{});
  m.open(a.loc); await m.generate(a.loc,[id]); assert.deepEqual(sent,[{raw:'',remark}]);
  const out=m.publish(a.loc,[id]), report=bytes(out.path), view=new TFile(path.relative(a.loc.vault,out.path).split(path.sep).join('/'));
  const wire=report.toString('utf8'), token=wire.match(/<!-- ssj-merge-v2:([A-Za-z0-9_-]+) -->/u)[1];
  for(const section of [wire,Buffer.from(token,'base64url').toString('utf8')])
    for(const privateValue of [file,'_attachments',imagePng,remark,a.loc.vault]) assert.ok(!section.includes(privateValue));
  a.map.set(view.path,view); a.active=view; a.view=new MarkdownView(view);
  await a.run(); assert.deepEqual(a.commits,[a.files[0].path]); const merged=bytes(a.paths[0]);
  assert.deepEqual(merged.subarray(0,a.orig[0].length),a.orig[0]);
  assert.ok(merged.subarray(a.orig[0].length).toString().startsWith('\n## AI 整理区（已确认）\n'));
  assert.ok(!a.ui().includes('_attachments')); assert.deepEqual(bytes(out.path),report); assert.deepEqual(bytes(image),png);
  await a.run(); assert.equal(a.touched.length,1); assert.deepEqual(bytes(a.paths[0]),merged); assert.deepEqual(bytes(image),png);
});
test('lookalike image references or misplaced embeds are skipped even in a freshly published snapshot',async t=>{
  const sha='a'.repeat(64);
  const variants=[id=>`![图片摘录](./_attachments/${id}-${sha.toUpperCase()}.png)`,id=>`![图片摘录](../_attachments/${id}-${sha}.png)`,
    ()=>`![图片摘录](./_attachments/${newDraft().id}-${sha}.png)`,id=>`![图片摘录](https://example.invalid/${id}-${sha}.png)`,
    id=>`![图片摘录](./_attachments/${id}-${sha}.png)\n\n![图片摘录](./_attachments/${id}-${sha}.png)`,
    id=>`## 手写尾段\n\n![图片摘录](./_attachments/${id}-${sha}.png)`];
  for(const variant of variants) {
    const a=harness(t,{beforePublish:(p,_i,id)=>fs.appendFileSync(p,'\n'+variant(id)+'\n')});
    assert.equal(a.items[0].digest,h(a.orig[0])); await a.run(); assert.deepEqual(a.touched,[]); assert.deepEqual(bytes(a.paths[0]),a.orig[0]);
  }
});
test('later published batch can append after earlier AI area; earlier batch remains idempotent',async t=>{
  const a=harness(t); await a.run(); const second=newDraft().id;
  const out=publishBatch(a.loc,second,[{...readItem(a.loc,a.ids[0]),suggestion:{...suggest,title:'第二批'}}]);
  const p=new TFile(a.page.path.replace(a.batchId,second)); a.map.set(p.path,p); a.active=p; a.view=new MarkdownView(p); await a.run();
  assert.equal(a.commits.length,2); assert.match(fs.readFileSync(out.path,'utf8'),/第二批/u); const full=bytes(a.paths[0]);
  a.active=a.page; a.view=new MarkdownView(a.page); await a.run(); assert.equal(a.commits.length,2); assert.deepEqual(bytes(a.paths[0]),full);
});
test('mixed batch: exact digest, file id and closed-target checks independently skip; no overwrite',async t=>{
  const a=harness(t,{n:4}); fs.writeFileSync(a.paths[1],a.orig[1].toString('utf8').replace('纸质书','电子书'));
  fs.writeFileSync(a.paths[2],a.orig[2].toString('utf8').replace(a.ids[2],a.ids[1]));
  a.leaves=[{view:{},getViewState:()=>({state:{file:a.files[3].path}})}]; // deferred/non-active editor
  const snapshots=a.paths.map(bytes); await a.run(); assert.deepEqual(a.commits,[a.files[0].path]);
  for(let i=1;i<4;i++){assert.deepEqual(bytes(a.paths[i]),snapshots[i]); assert.ok(a.ui().includes(a.files[i].path));}
  assert.match(a.ui(),/SHA-256/); assert.match(a.ui(),/格式、ID/); assert.match(a.ui(),/打开/);
});
test('change after preview or in process; compare full current text and exact bytes, never no-op save on conflict',async t=>{
  for (const how of ['before','inside-raw','only-callback','invalid-utf8','inside-tail']) {
    const a=harness(t), p=a.paths[0]; let userBytes;
    const change=()=>{const old=a.orig[0].toString('utf8');
      userBytes=how==='invalid-utf8'?Buffer.from([0xff]):Buffer.from(how==='inside-tail'?old+'手写后记':
        how==='inside-raw'?old.replace('```text\n摘录 0','```text\n摘录 1'):old.replace('私人想法','私人推敲'));
      assert.notDeepEqual(userBytes,a.orig[0]); if(how==='only-callback')a.callbackText=userBytes.toString('utf8'); else fs.writeFileSync(p,userBytes);};
    if(how==='before')a.atPreview=change; else a.inside=change;
    await a.run(); assert.equal(a.commits.length,0); assert.deepEqual(bytes(p),how==='only-callback'?a.orig[0]:userBytes);
    assert.equal(a.touched.length,how==='before'?0:1); assert.match(a.ui(),/跳过/);
  }
});
test('open editor after preview or in process refuses entire target, also stops further writes on page drift',async t=>{
  for (const how of ['opened','page-bytes','active-switch','dirty-batch','unloaded']) {
    const a=harness(t); a.inside=()=>{
      if(how==='opened')a.leaves=[{view:{file:a.files[0]},getViewState:()=>({})}];
      if(how==='page-bytes')fs.appendFileSync(a.published,'外部编辑');
      if(how==='active-switch')a.view=new MarkdownView(a.files[0]);
      if(how==='dirty-batch'){a.view.getMode=()=>'source'; a.view.editor={getValue:()=>'未落盘'};}
      if(how==='unloaded')a.plugin.onunload();
    };
    await a.run(); assert.deepEqual(a.commits,[]); assert.deepEqual(bytes(a.paths[0]),a.orig[0]);
  }
});
test('reject tampered/malformed report, hidden-vs-visible mismatch, traversal, noncanonical/duplicate JSON keys, trailing data',async t=>{
  for(const kind of ['path','too-long','extra','hidden','batch','digest','repeat-key','visible','extra-line','padding','crlf','count','unpublished','tail','control','surrogate','empty-tag']){
    const a=harness(t); let body=fs.readFileSync(a.published,'utf8');
    if(['path','too-long','extra','hidden','batch','digest','repeat-key','control','surrogate','empty-tag'].includes(kind)){
      rewriteRecord(a.published,x=>{if(kind==='path')x.ref='../escape'; if(kind==='too-long')x.suggestion.title='a'.repeat(121);
        if(kind==='extra')x.raw='不应传递'; if(kind==='hidden')x.suggestion.summary+='不同'; if(kind==='batch')x.batchId=newDraft().id;
        if(kind==='digest')x.digest='ff'.repeat(33); if(kind==='control')x.suggestion.title='x\u0001'; if(kind==='surrogate')x.suggestion.title='\ud800';
        if(kind==='empty-tag')x.suggestion.tags=[' ']; if(kind==='repeat-key')return '{"ref":"bad",'+JSON.stringify(x).slice(1); return x;});
    }else{if(kind==='visible')body=body.replace('整段建议','只骗预览'); if(kind==='extra-line')body+='<!-- ssj-merge-v1:invalid -->\n';
      if(kind==='padding')body=body.replace(/(ssj-merge-v2:[A-Za-z0-9_-]+) /u,'$1= ');
      if(kind==='crlf')body=body.replaceAll('\n','\r\n'); if(kind==='count')body=body.replace('已确认 1 条','已确认 21 条');
      if(kind==='unpublished')body=body.replace('ssj-published-v2','ssj-draft-v2'); if(kind==='tail')body+='![](https://example.invalid)'; fs.writeFileSync(a.published,body);}
    await a.run(); assert.equal(a.modals.length,0,kind); assert.equal(a.notices.length,1,kind); assert.deepEqual(a.touched,[],kind);
  }
});
test('reject forged fixed structure even when digest matches malformed source, marker in excerpt is not an apply record',async t=>{
  const a=harness(t); const p=a.paths[0]; let txt=a.orig[0].toString('utf8').replace('```text\n摘录 0','```text\n<!-- ssj-applied-v1:'+a.batchId+':'+a.ids[0]+' -->');
  assert.notEqual(txt,a.orig[0].toString('utf8'));
  fs.writeFileSync(p,txt); rewriteRecord(a.published,x=>({...x,digest:h(bytes(p))})); await a.run(); assert.equal(a.commits.length,1);
  txt=txt+'<div>未知未闭合尾段'; fs.writeFileSync(p,txt); rewriteRecord(a.published,x=>({...x,digest:h(bytes(p))})); await a.run();
  assert.equal(a.commits.length,1); assert.equal(fs.readFileSync(p,'utf8'),txt); assert.match(a.ui(),/尾段/);
});
test('v2 merge rejects mismatched H1, flag, fences, misplaced remark or end marker even with a matching digest',async t=>{
  const a=harness(t,{note:()=>({title:'标题',raw:'原文',thoughts:'笔记'})}), p=a.paths[0], src=a.orig[0].toString();
  const end='<!-- ssj-capture-end -->\n', note='```text\n备注：笔记\n```\n\n';
  const cases=[src.replace('capture_format: 2','capture_format: 3'),src.replace('capture_format: 2\n',''),
    src.replace('# 标题','# 其他'), src.replace('备注：笔记','笔记'),src.replace('备注：笔记','备注： \t'),
    src.replace(note,note+note),src.replace(note,'````text\n备注：笔记\n````\n\n'),src.replace('原文\n```','原文\n````'),
    src.replace(end,''),src+end,src.replace(note,'').replace(end,note+end),src.replace(end,'\n'+end),src.replace(end,end.trimEnd())];
  for (const body of cases) {
    assert.notEqual(body,src); fs.writeFileSync(p,body); rewriteRecord(a.published,x=>({...x,digest:h(bytes(p))}));
    await a.run(); assert.deepEqual(a.touched,[]); assert.equal(fs.readFileSync(p,'utf8'),body); assert.match(a.modals.at(-1).join('\n'),/尾段/);
  }
});
test('reject oversized files, hardlinked targets, junction parent and redirected adapter; operate only on the vault file',async t=>{
  for(const kind of ['big-page','big-target','hardlink','junction','redirect','dot','nonlocal']){
    const a=harness(t), outside=path.join(a.root,'outside'); fs.mkdirSync(outside);
    if(kind==='big-page')fs.truncateSync(a.published,1024*1024+1);
    if(kind==='big-target')fs.truncateSync(a.paths[0],300*1024);
    if(kind==='hardlink')fs.linkSync(a.paths[0],path.join(outside,'alias.md'));
    if(kind==='junction'){
      const dir=path.dirname(a.published); assert.equal(dir,path.join(a.loc.vault,...a.loc.inbox.split('/')));
      const target=path.join(outside,'linked'); assert.equal(path.dirname(target),outside);
      fs.renameSync(dir,target); fs.symlinkSync(target,dir,process.platform==='win32'?'junction':'dir');
    }
    if(kind==='redirect')a.app.vault.adapter.getFullPath=()=>path.join(outside,'victim.md');
    if(kind==='dot'){a.page.path='../'+a.page.path; a.map.set(a.page.path,a.page);}
    if(kind==='nonlocal')a.app.vault.adapter={};
    await a.run(); assert.deepEqual(a.commits,[],kind); assert.deepEqual(a.touched,[],kind); assert.ok(a.ui(),kind);
    if(kind==='hardlink')assert.deepEqual(bytes(path.join(outside,'alias.md')),a.orig[0]);
  }
});
test('targets replaced at the same name/bytes after preview; renamed active page; plain active note',async t=>{
  for(const kind of ['replace','rename','plain','non-markdown','duplicate-command']){
    const a=harness(t); let follow;
    if(kind==='replace')a.atPreview=()=>{const old=a.paths[0]; assert.equal(path.dirname(old),path.dirname(a.published)); fs.renameSync(old,old+'.bak'); fs.writeFileSync(old,a.orig[0]);};
    if(kind==='rename')a.atPreview=()=>{a.page.path=a.page.path.replace('整理-','副本-');};
    if(kind==='plain'){a.active=a.files[0]; a.view=new MarkdownView(a.active);}
    if(kind==='non-markdown')a.view={file:a.page}; // getActiveFile() alone may return the most recent note
    if(kind==='duplicate-command')a.atPreview=()=>{follow=a.run();};
    await a.run(); if(follow)await follow; assert.equal(a.commits.length,kind==='duplicate-command'?1:0,kind);
  }
});
