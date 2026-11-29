'use strict';
// Synthetic native frames + throwaway private/vault directories only; never use the OS
// clipboard, Obsidian registry, a DSH profile, native windows, or model services here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateSync } = require('node:zlib');
const { createState } = require('../integrated/lib/state.cjs');
const { newDraft, saveNote } = require('../integrated/lib/core.cjs');
const { createHash } = require('node:crypto');
const { savedDraft } = require('./draft-file-fixture.cjs');

function pixel(red) {
  function chunk(type, body) {
    const c = Buffer.alloc(body.length + 12);
    c.writeUInt32BE(body.length); c.write(type,4,'ascii'); body.copy(c,8);
    c.writeUInt32BE(crc32(c.subarray(4,-4)),c.length-4); return c;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1); ihdr.writeUInt32BE(1,4); ihdr[8]=8; ihdr[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.from([0,red,0,0]))),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const A = pixel(32), B = pixel(77), key = 'Ctrl+Alt+N';
const clip = (imagePng=A) => ({t:'open',origin:'clipboard',raw:'',imagePng});
const manual = {t:'open',origin:'manual',raw:''};
const frame = (d,t,fields={}) => ({t,id:d.id,raw:d.raw,title:d.title,tags:d.tags,source:d.source,thoughts:d.thoughts,...fields});
const json = f => JSON.parse(fs.readFileSync(f,'utf8'));
function fixture(t, opts={}) {
  const temp=fs.realpathSync.native(os.tmpdir()), root=fs.mkdtempSync(path.join(temp,'ssj-img-state-'));
  const home=path.join(root,'private'), vault=path.join(root,'vault'), manifest=path.join(home,'draft.json'), settings=path.join(home,'settings.json');
  fs.mkdirSync(home,{mode:0o700}); fs.mkdirSync(vault);
  const cfg={v:1,vault:opts.configured?vault:'',inbox:'收件箱/随手记',hotkey:key};
  fs.writeFileSync(settings, JSON.stringify(cfg), {mode:0o600});
  let s; const sent=[], calls=[];
  function start(ack=true) {
    s?.dispose(); s=createState({home,platform:'win32',send:m=>sent.push(m),suggest:(...a)=>{calls.push(a);if(opts.suggest)return opts.suggest(...a);throw Error('unexpected model');}});
    s.init(); if(ack)s.onMessage({t:'key',key,ok:true}); return s;
  }
  const msg = m => s.onMessage(m);
  const last=t=>{assert.equal(sent.at(-1)?.t,t,`expected ${t}, got ${sent.at(-1)?.t}: ${sent.at(-1)?.message||''}`);return sent.at(-1);};
  const open=(m=manual)=>{msg(m);return last('editor').draft;};
  const blobs=()=>fs.readdirSync(home).filter(n=>n.startsWith('.draft-image-')).map(n=>path.join(home,n));
  function close(){s?.dispose();s=null;}
  t.after(()=>{try{close();}finally{assert.equal(path.dirname(root),temp);assert.match(path.basename(root),/^ssj-img-state-[\w-]+$/u);fs.rmSync(root,{recursive:true,force:true});}});
  return {home,vault,root,cfg,manifest,settings,sent,calls,start,open,msg,last,blobs,close,get state(){return s;}};
}
function attachment(dir, draft, base64) {
  const digest = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
  return path.join(dir, '_attachments', `${draft.id}-${digest}.png`);
}
function files(dir) {
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const p=path.join(dir,e.name);return e.isDirectory()?files(p):[p];});
}

test('only explicit clipboard open with empty raw can attach; manual, patch and save cannot inject PNG',t=>{
  const x=fixture(t,{configured:true});x.start();
  assert.equal(x.open({...manual,raw:'ignored',imagePng:A}).imagePng,undefined);
  const text=x.open({...clip(),raw:'text takes precedence'}); assert.equal(text.imagePng,undefined);assert.equal(text.raw,'text takes precedence');
  x.msg(frame(text,'patch',{imagePng:B}));x.msg(frame(text,'save',{imagePng:B}));x.last('saved');
  const dir=path.join(x.vault,x.cfg.inbox), first=savedDraft(dir,text);
  assert.deepEqual(files(x.vault).sort(),[first.file,...first.records].sort());assert.deepEqual(x.blobs(),[]);
  for(const bad of ['',null,'data:image/png;base64,'+A,A+' ',Buffer.alloc(8*1024*1024+1).toString('base64')]){
    const d=x.open(clip(bad));assert.equal(d.imagePng,undefined);assert.equal(d.origin,'manual');assert.match(x.last('editor').message,/图片未导入/);assert.equal(x.state.status().pending,false);
  }
  const d=x.open(clip());assert.equal(d.imagePng,A);assert.equal(d.raw,'');assert.equal(d.origin,'clipboard');assert.equal(x.state.status().pending,true);
  x.msg(frame(d,'patch',{imagePng:B,origin:'manual',imageUnavailable:true}));x.msg({t:'hide'});x.last('hide');assert.deepEqual(x.open(),d);
  x.msg(frame(d,'save',{imagePng:B}));x.last('saved');assert.equal(x.state.status().pending,false);
  const ordinal=d.created.slice(0,19)===text.created.slice(0,19)?2:1;
  const second=savedDraft(dir,d,ordinal), png=attachment(dir,d,A);
  assert.deepEqual(files(x.vault).sort(),[first.file,...first.records,second.file,...second.records,png].sort());assert.equal(fs.readFileSync(png).toString('base64'),A);
  assert.deepEqual(x.calls,[]);
});

test('fresh text, failed PNG and repeated/successive PNG captures never revive the Esc image or its fields; saving B preserves A',t=>{
  const x=fixture(t,{configured:true});x.start();
  const a={...x.open({...clip(A),source:'https://private.invalid/'}), raw:'OLD-RAW',thoughts:'OLD-IMAGE-REMARK',title:'OLD-TITLE',tags:'OLD-TAG'};
  x.msg(frame(a,'patch'));x.msg({t:'hide'});x.last('hide');
  const seen=new Set([a.id]);
  function fresh(input,raw,png){
    const d=x.open(input);assert.ok(d.id);assert.ok(!seen.has(d.id));seen.add(d.id);
    assert.deepEqual([d.raw,d.imagePng,d.imageUnavailable,d.thoughts,d.title,d.tags,d.source],[raw,png,undefined,'','','','']);
    const editor=JSON.stringify(x.last('editor'));
    for(const secret of [a.id,a.raw,a.thoughts,a.title,a.tags,a.source,...(png===A?[]:[A])])assert.ok(!editor.includes(secret));
    return d;
  }
  fresh({t:'open',origin:'clipboard',raw:'new text'},'new text',undefined);
  const bad=fresh(clip('not a PNG'),'',undefined);assert.match(x.last('editor').message,/图片未导入/);
  x.msg({t:'hide'});x.last('hide');assert.deepEqual(x.open(),a);
  const same=fresh(clip(A),'',A);x.msg(frame(same,'patch',{thoughts:'previous editor remark'}));
  const other=fresh(clip(B),'',B);x.msg(frame(other,'patch',{thoughts:'previous B remark'}));
  const b=fresh(clip(B),'',B);assert.deepEqual(files(x.vault),[]);
  for(const stale of [a,bad,same,other]){x.msg(frame(stale,'removeImage'));x.msg(frame(stale,'patch'));x.msg(frame(stale,'save'));}
  assert.deepEqual(files(x.vault),[]);
  x.msg(frame(b,'save',{thoughts:'note for B'}));x.last('saved');
  const dir=path.join(x.vault,x.cfg.inbox), {file:md,text:saved,records}=savedDraft(dir,b), png=attachment(dir,b,B);
  assert.deepEqual(files(x.vault).sort(),[md,...records,png].sort());assert.equal(fs.readFileSync(png).toString('base64'),B);
  assert.ok(saved.includes('note for B'));
  for(const secret of [a.id,a.raw,a.thoughts,a.source,'previous B remark'])assert.ok(!saved.includes(secret));
  x.close();x.start();assert.deepEqual(x.open(),a);assert.deepEqual(x.calls,[]);
});

test('private PNG is written once: unchanged bytes, inode and timestamps across text flushes; startup/status do not open it', t=>{
  const x=fixture(t);x.start();const d=x.open(clip()), [file]=x.blobs();assert.ok(file);const mark=fs.statSync(file,{bigint:true});
  assert.equal(fs.readFileSync(file).toString('base64'),A);assert.ok(!fs.readFileSync(x.manifest,'utf8').includes(A));
  for(let i=1;i<=4;i++){
    x.msg(frame(d,'patch',{thoughts:'备注'+i}));x.msg({t:'hide'});x.last('hide');
    assert.equal(json(x.manifest).draft.thoughts,'备注'+i);assert.equal(json(x.manifest).draft.imagePng,undefined);
    assert.deepEqual(fs.statSync(file,{bigint:true}).mtimeNs,mark.mtimeNs);assert.equal(fs.statSync(file,{bigint:true}).ino,mark.ino);
    assert.equal(x.open().imagePng,A);
  }
  x.close();const opened=t.mock.method(fs,'openSync',fs.openSync); x.start();assert.equal(x.state.status().pending,true);
  assert.ok(!opened.mock.calls.some(c=>c.arguments[0]===file));
  const fresh=x.open({t:'open',origin:'clipboard',raw:'new text'});assert.equal(fresh.raw,'new text');assert.notEqual(fresh.id,d.id);assert.equal(fresh.imagePng,undefined);
  assert.ok(!opened.mock.calls.some(c=>c.arguments[0]===file));const restored=x.open();assert.equal(restored.id,d.id);assert.equal(restored.imagePng,A);assert.equal(restored.thoughts,'备注4');
  assert.equal(opened.mock.calls.filter(c=>c.arguments[0]===file).length,1);assert.deepEqual(x.calls,[]);
});

test('no vault: image + final edited remark go through settings and original editor; only another explicit Enter saves', t=>{
  const x=fixture(t);x.start();const d=x.open(clip());
  const save=frame(d,'save',{thoughts:'合成备注\r\n第二行',imagePng:B});x.msg(save);x.last('settings');
  assert.equal(json(x.manifest).draft.thoughts,save.thoughts);assert.equal(x.blobs().length,1);assert.deepEqual(files(x.vault),[]);
  x.msg({t:'configure',...x.cfg,vault:x.vault});x.last('bind');x.msg({t:'key',key,ok:true});
  const restored=x.last('editor').draft;assert.equal(restored.id,d.id);assert.equal(restored.imagePng,A);assert.equal(restored.thoughts,save.thoughts);assert.deepEqual(files(x.vault),[]);
  x.msg(save);x.last('saved');const dir=path.join(x.vault,x.cfg.inbox), note=savedDraft(dir,d), png=attachment(dir,d,A);
  assert.deepEqual(files(x.vault).sort(),[note.file,...note.records,png].sort());assert.ok(note.text.includes(save.thoughts));
  assert.equal(fs.readFileSync(png).toString('base64'),A);assert.equal(fs.existsSync(x.manifest),false);assert.deepEqual(x.blobs(),[]);
});

test('removeImage requires editor and matching ID; durably preserves the final snapshot before clearing PNG; stale actions cannot revive it',t=>{
  const x=fixture(t,{configured:true});x.start();const a=x.open(clip());x.msg({t:'hide'});x.last('hide');
  x.msg(frame(a,'removeImage',{thoughts:'hidden'}));x.last('hide');x.open();
  x.msg(frame({...a,id:newDraft().id},'removeImage'));x.last('editor');assert.equal(x.blobs().length,1);
  x.msg(frame(a,'removeImage',{thoughts:'最终备注',raw:'已编辑原文',imagePng:B}));const cleared=x.last('editor').draft;
  assert.equal(cleared.id,a.id);assert.equal(cleared.imagePng,undefined);assert.equal(cleared.thoughts,'最终备注');assert.equal(json(x.manifest).draft.raw,'已编辑原文');assert.deepEqual(x.blobs(),[]);
  x.close();x.start();assert.deepEqual(x.open(),cleared);x.msg(frame(cleared,'save'));x.last('saved');
  const note=savedDraft(path.join(x.vault,x.cfg.inbox),cleared);assert.deepEqual(files(x.vault).sort(),[note.file,...note.records].sort());
  const b=x.open(clip(B));x.msg(frame(a,'removeImage'));x.msg(frame(a,'save'));x.msg(frame(a,'patch'));assert.deepEqual(x.open(),b);
  x.msg(frame(b,'removeImage'));x.last('editor');assert.equal(x.state.status().pending,false);x.msg({t:'hide'});x.last('hide');assert.equal(fs.existsSync(x.manifest),false);
});

test('damaged referenced PNG: preserve all text, flag preview, refuse silent text-only save; detach never deletes a replacement or its link',t=>{
  const x=fixture(t,{configured:true});x.start();const d=x.open(clip());x.msg(frame(d,'patch',{thoughts:'请保留这段话'}));x.msg({t:'hide'});x.close();
  const [file]=x.blobs(), external=path.join(x.root,'other.png');fs.writeFileSync(external,Buffer.from(B,'base64'));fs.unlinkSync(file);fs.linkSync(external,file);
  const opened=t.mock.method(fs,'openSync', fs.openSync); x.start();const fresh=x.open(clip(B));
  assert.notEqual(fresh.id,d.id);assert.equal(fresh.imagePng,B);assert.equal(fresh.imageUnavailable,undefined);assert.equal(fresh.thoughts,'');
  let restored=x.open();assert.equal(restored.id,d.id);assert.equal(restored.imageUnavailable,true);assert.equal(restored.imagePng,undefined);assert.equal(restored.thoughts,'请保留这段话');assert.match(x.last('editor').message,/不可用/);
  assert.ok(!opened.mock.calls.some(c=>c.arguments[0]===file||c.arguments[0]===external));assert.equal(x.state.status().pending,true);
  x.msg(frame(restored,'save'));x.last('error');assert.deepEqual(files(x.vault),[]);x.msg(frame(restored,'removeImage',{raw:'最后编辑'}));restored=x.last('editor').draft;
  assert.equal(fs.readFileSync(file).toString('base64'),B);assert.equal(fs.readFileSync(external).toString('base64'),B);
  assert.equal(restored.imageUnavailable,undefined);x.msg(frame(restored,'save'));x.last('saved');
  const note=savedDraft(path.join(x.vault,x.cfg.inbox),restored);assert.deepEqual(files(x.vault).sort(),[note.file,...note.records].sort());assert.ok(note.text.includes('请保留这段话'));
});

test('malformed manifest cannot read arbitrary paths; missing and exchanged regular PNG remain pending, including pure-image drafts',t=>{
  const x=fixture(t);x.start();const d=x.open(clip());const original=json(x.manifest),[file]=x.blobs();x.close();
  const other=path.join(x.root,'untouched.png');fs.renameSync(file,other);
  for(const image of [original.image,{...original.image,sha256:other,path:other},{...original.image,witness:'not-a-file-identity'}]){
    fs.writeFileSync(x.manifest,JSON.stringify({...original,image}));x.start();const restored=x.open();assert.deepEqual([restored.id,restored.imageUnavailable,restored.imagePng],[d.id,true,undefined]);assert.equal(x.state.status().pending,true);x.close();
  }
  fs.writeFileSync(file,Buffer.from(B,'base64'),{mode:0o600});fs.writeFileSync(x.manifest,JSON.stringify(original));x.start();const restored=x.open();assert.equal(restored.imageUnavailable,true);
  x.msg(frame(restored,'removeImage'));x.last('editor');assert.equal(fs.readFileSync(file).toString('base64'),B);assert.equal(fs.readFileSync(other).toString('base64'),A);
});

test('failed image acquisition never replaces outside bytes; failing the metadata commit keeps image and typed fields recoverable', t=>{
  const x=fixture(t);x.start();const realLink=fs.linkSync;
  const link=t.mock.method(fs,'linkSync',(a,b)=>{if(String(b).endsWith('.png'))throw Error('simulated full volume');return realLink(a,b);});
  assert.equal(x.open(clip()).imagePng,undefined);assert.equal(x.state.status().pending,false);assert.deepEqual(x.blobs(),[]);assert.equal(fs.existsSync(x.manifest),false);
  link.mock.restore();const d=x.open(clip());const before=json(x.manifest), [file]=x.blobs();
  const realRename=fs.renameSync, rename=t.mock.method(fs,'renameSync',(a,b)=>{if(b===x.manifest)throw Error('simulated manifest failure');return realRename(a,b);});
  x.msg(frame(d,'removeImage',{thoughts:'尚未写成的输入'}));x.last('error');assert.deepEqual(json(x.manifest),before);assert.equal(fs.readFileSync(file).toString('base64'),A);
  rename.mock.restore();x.msg({t:'hide'});x.last('hide');x.close();x.start();const restored=x.open();assert.equal(restored.id,d.id);assert.equal(restored.imagePng,A);assert.equal(restored.thoughts,'尚未写成的输入');
});

test('note published before private cleanup failure: restart + same ID retry is idempotent, no deleting other vault notes/attachments',t=>{
  const x=fixture(t,{configured:true});x.start();const d=x.open(clip());const unrelated=path.join(x.vault,'personal.png');fs.writeFileSync(unrelated,'unrelated');
  const original=fs.unlinkSync, fail=t.mock.method(fs,'unlinkSync',p=>{if(p===x.manifest)throw Error('simulated manifest removal failure');return original(p);});
  x.msg(frame(d,'save'));x.last('error');assert.ok(fs.existsSync(x.manifest));assert.equal(x.blobs().length,1);
  const dir=path.join(x.vault,x.cfg.inbox), note=savedDraft(dir,d), png=attachment(dir,d,A), written=[note.file,...note.records,png,unrelated].sort();
  assert.deepEqual(files(x.vault).sort(),written);
  fail.mock.restore();x.close();x.start();const restored=x.open();assert.deepEqual(restored,d);x.msg(frame(restored,'save'));x.last('saved');
  assert.deepEqual(files(x.vault).sort(),written);assert.equal(savedDraft(dir,d).text,note.text);assert.equal(fs.readFileSync(png).toString('base64'),A);
  assert.equal(fs.readFileSync(unrelated,'utf8'),'unrelated');assert.deepEqual(x.blobs(),[]);assert.equal(fs.existsSync(x.manifest),false);
});

test('failed private commit after publishing image B keeps both drafts recoverable and a retry cannot publish twice',t=>{
  const x=fixture(t,{configured:true});x.start();
  const a={...x.open(clip(A)),thoughts:'Esc A'};x.msg(frame(a,'patch'));x.msg({t:'hide'});x.last('hide');
  const b=x.open(clip(B)),before=fs.readFileSync(x.manifest);const rename=fs.renameSync;
  const fail=t.mock.method(fs,'renameSync',(from,to)=>{if(to===x.manifest)throw Error('simulated manifest commit failure');return rename(from,to);});
  x.msg(frame(b,'save'));x.last('error');
  assert.deepEqual(fs.readFileSync(x.manifest),before);assert.deepEqual(x.blobs().map(f=>fs.readFileSync(f).toString('base64')).sort(),[A,B].sort());
  const dir=path.join(x.vault,x.cfg.inbox), note=savedDraft(dir,b), written=[note.file,...note.records,attachment(dir,b,B)].sort();
  assert.deepEqual(files(x.vault).sort(),written);
  fail.mock.restore();x.msg(frame(b,'save'));x.last('saved');assert.deepEqual(files(x.vault).sort(),written);
  x.close();x.start();assert.deepEqual(x.open(),a);assert.deepEqual(x.calls,[]);
});

test('restore manifest across a crash in first no-replace publish; foreign JSON hard links never count as staging proof',t=>{
  const x=fixture(t);x.start();const d=x.open(clip());x.msg(frame(d,'patch',{thoughts:'崩溃前的输入'}));x.msg({t:'hide'});x.close();
  const outside=path.join(x.root,'external.json');fs.linkSync(x.manifest,outside);
  assert.throws(()=>x.start(),/保留原文件/);x.close();fs.unlinkSync(outside);
  const temp=path.join(x.home,'.state-12345678-1234-4abc-8abc-123456789abc.tmp');fs.linkSync(x.manifest,temp);
  x.start();const restored=x.open();assert.equal(restored.id,d.id);assert.equal(restored.imagePng,A);assert.equal(restored.thoughts,'崩溃前的输入');
  x.msg(frame(restored,'patch',{thoughts:'恢复后的输入'}));x.msg({t:'hide'});x.last('hide');
  assert.equal(json(x.manifest).draft.thoughts,'恢复后的输入');assert.equal(json(temp).draft.thoughts,'崩溃前的输入');
});

test('registered-vault method is internal and first-use only; leaves hotkey, editor, unsent input, inbox and unconfigured vault contents untouched',t=>{
  const x=fixture(t);x.start(false);assert.throws(()=>x.state.selectRegisteredVault(x.vault),/正在进行/);x.msg({t:'key',key,ok:true});
  x.msg({t:'selectRegisteredVault',vault:x.vault});assert.equal(x.state.status().configured,false);
  assert.throws(()=>x.state.selectRegisteredVault(x.home),/独立/);assert.throws(()=>x.state.selectRegisteredVault('relative'),/绝对路径/);
  const d=x.open(clip());x.msg(frame(d,'patch',{thoughts:'待刷新的备注'}));const before=x.sent.length;
  const out={vault:x.vault,inbox:x.cfg.inbox};assert.deepEqual(x.state.selectRegisteredVault(x.vault),out);assert.equal(x.sent.length,before);assert.deepEqual(json(x.settings),{...x.cfg,vault:x.vault});assert.deepEqual(fs.readdirSync(x.vault),[]);
  const stat=fs.statSync(x.settings,{bigint:true});assert.deepEqual(x.state.selectRegisteredVault(x.vault),out);assert.equal(fs.statSync(x.settings,{bigint:true}).ino,stat.ino);
  const other=path.join(x.root,'another');fs.mkdirSync(other);assert.throws(()=>x.state.selectRegisteredVault(other),/其他笔记库/);
  x.msg({t:'hide'});x.last('hide');const restored=x.open();assert.equal(restored.id,d.id);assert.equal(restored.imagePng,A);assert.equal(restored.thoughts,'待刷新的备注');assert.deepEqual(files(x.vault),[]);
  x.msg({t:'settings'});x.last('settings');assert.throws(()=>x.state.selectRegisteredVault(x.vault),/正在进行/);x.open();fs.writeFileSync(x.settings,'user-owned changes');
  assert.throws(()=>x.state.selectRegisteredVault(x.vault),/外部更改/);assert.equal(fs.readFileSync(x.settings,'utf8'),'user-owned changes');
});

test('registered-vault selection is rejected while batch generation is active',async t=>{
  let finish;const x=fixture(t,{configured:true,suggest:()=>new Promise(resolve=>{finish=resolve;})});const item=saveNote(x.cfg,newDraft('测试文本'));x.start();
  x.msg({t:'batch'});x.msg({t:'generate',ids:[item.id]});assert.equal(x.last('batch').running,true);assert.throws(()=>x.state.selectRegisteredVault(x.vault),/正在进行/);
  finish({title:'标题',summary:'摘要',tags:[]});await new Promise(resolve=>setImmediate(resolve));assert.equal(x.last('batch').running,false);
});
