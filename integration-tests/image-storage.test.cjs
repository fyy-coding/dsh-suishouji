'use strict';

// 从 Suishouji 目录执行：node --test integration-tests/image-storage.test.cjs（Node 24+）。
// 全部写入新建的临时库；不访问系统剪贴板、真实库、网络或模型。调用方传
// saveNote(location, { ...newDraft(), thoughts: '可选备注', imagePng: '<纯 base64>' })。
// 中断后保留相同草稿/ID 重试，不需要删除暂存文件或被占用的附件。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash } = require('node:crypto');
const { crc32, deflateSync } = require('node:zlib');
const { spawnSync, spawn } = require('node:child_process');
const { validateImagePng, MAX_PNG_BYTES, MAX_BASE64_LENGTH } = require('../integrated/lib/image.cjs');
const corePath = require.resolve('../integrated/lib/core.cjs');
const { newDraft, saveNote, saveLegacyDraft } = require(corePath);
const batch = require('../integrated/lib/batch.cjs');
const { organizer } = require('../integrated/lib/organizer.cjs');
const sig = Buffer.from('89504e470d0a1a0a', 'hex');
const sha = b => createHash('sha256').update(b).digest('hex');
const base64 = b => b.toString('base64');
function chunk(type, data = Buffer.alloc(0)) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length); out.write(type, 4, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, out.length - 4)), out.length - 4);
  return out;
}
function hdr({ w = 1, h = 1, depth = 8, color = 6, comp = 0, filter = 0, interlace = 0 } = {}) {
  const b = Buffer.alloc(13); b.writeUInt32BE(w); b.writeUInt32BE(h, 4);
  b.set([depth, color, comp, filter, interlace], 8); return chunk('IHDR', b);
}
const compose = (...chunks) => Buffer.concat([sig, ...chunks]);
const zipped = b => chunk('IDAT', deflateSync(b));
const rows = Buffer.from([0, 120, 30, 155, 255]);
const ihdr = hdr(), idat = zipped(rows), iend = chunk('IEND');
const png = compose(ihdr, idat, iend), data = base64(png);
const imageDraft = (raw = '', thoughts = '') => ({ ...newDraft(raw, 'clipboard'), thoughts, imagePng: data });
const asset = (dir, d, bytes = png) => path.join(dir, '_attachments', `${d.id}-${sha(bytes)}.png`);
const { datedNoteName } = require('../integrated/lib/note-names.cjs');
const datedPath = (dir, d) => path.join(dir, datedNoteName(d.created));
const notes = dir => fs.readdirSync(dir).filter(n => n.endsWith('.md'));
const read = p => fs.readFileSync(p, 'utf8');
function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir()), root = fs.mkdtempSync(path.join(parent, 'ssj-image-'));
  t.after(() => {
    assert.equal(path.dirname(root), parent); assert.match(path.basename(root), /^ssj-image-/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const loc = { vault: path.join(root, 'vault'), inbox: '收件箱 (测试)/摘录#一' };
  fs.mkdirSync(loc.vault);
  return { root, loc, dir: path.join(loc.vault, loc.inbox) };
}

test('validate canonical base64, original bytes and exact digest for normalized single/multi-IDAT PNG', () => {
  assert.deepEqual(validateImagePng(data), { bytes: png, width: 1, height: 1, digest: sha(png) });
  // Every legal PNG filter and supported channels. No unfilter or pixel re-encoding is needed.
  for (const [color, channels] of [[0,1], [2,3], [4,2], [6,4]]) {
    const pixels = Buffer.alloc((channels + 1) * 5); for (let n = 0; n < 5; n++) pixels[n * (channels + 1)] = n;
    const z = deflateSync(pixels), bytes = compose(hdr({ color, h:5 }), chunk('sRGB', Buffer.from([1])),
      chunk('gAMA', Buffer.from('0000b18f', 'hex')), chunk('pHYs', Buffer.from('00000ec400000ec401', 'hex')),
      chunk('IDAT', z.subarray(0, 3)), chunk('IDAT', z.subarray(3)), iend);
    assert.deepEqual(validateImagePng(base64(bytes)), { bytes, width: 1, height: 5, digest: sha(bytes) });
  }
  for (const x of [null, undefined, {}, png, '', 'data:image/png;base64,' + data, data + '\n', data + '====', data.slice(0,-1),
    data.replace('/', '_') === data ? '_' + data.slice(1) : data.replace('/', '_'), 'A'.repeat(MAX_BASE64_LENGTH + 4)]) {
    assert.throws(() => validateImagePng(x), /PNG/);
  }
  // 8 MiB + 1 fits in the SAME base64 character budget as 8 MiB; enforce decoded size too.
  const tooMany = Buffer.alloc(MAX_PNG_BYTES + 1); png.copy(tooMany);
  assert.equal(base64(tooMany).length, MAX_BASE64_LENGTH); assert.throws(() => validateImagePng(base64(tooMany)), /PNG/);
  // Node ignores unused low bits in the last base64 sextet; alternate spelling must fail.
  const padded = [png, compose(ihdr, chunk('sRGB', Buffer.from([0])), idat, iend)].find(b => base64(b).endsWith('='));
  const s = base64(padded), alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const alt = s.replace(/([^=])(=+)$/u, (_, c, pads) => alphabet[alphabet.indexOf(c) + 1] + pads);
  assert.deepEqual(Buffer.from(alt, 'base64'), padded); assert.throws(() => validateImagePng(alt), /PNG/);
});

test('exactly 8 MiB of fully valid PNG is allowed, not just a small image with an oversized header', () => {
  // Grayscale zero rows; build a standard zlib stream with 129 uncompressed DEFLATE
  // blocks. Signature + chunks + zlib wrapper + block headers + pixels = exactly 8 MiB.
  const w=4533, h=1850, raw=(w+1)*h, blocks=[Buffer.from([0x78,0x01]), Buffer.from([0,0,0,255,255])];
  for(let left=raw;left;) {
    const n=Math.min(left,65535), b=Buffer.alloc(5+n); left-=n;
    b[0]=left===0?1:0; b.writeUInt16LE(n,1); b.writeUInt16LE(n^65535,3); blocks.push(b);
  }
  const adler=Buffer.alloc(4); adler.writeUInt32BE((raw%65521)*65536 + 1); blocks.push(adler);
  const bytes=compose(hdr({w,h,color:0}),chunk('IDAT',Buffer.concat(blocks)),iend);
  assert.equal(bytes.length,MAX_PNG_BYTES); assert.equal(validateImagePng(base64(bytes)).digest,sha(bytes));
});

test('strict container, CRC, ordered chunks, format, dimensions, scanline length/filters and complete bounded inflate', () => {
  const z = deflateSync(rows), corrupt = (buf, i) => { const b=Buffer.from(buf); b[i] ^= 1; return b; };
  const bad = [
    corrupt(png, 0), png.subarray(0, 8), png.subarray(0, -1), Buffer.concat([png, Buffer.of(0)]),
    compose(corrupt(ihdr, ihdr.length - 1), idat, iend), compose(ihdr, corrupt(idat, idat.length - 1), iend), compose(ihdr, idat, corrupt(iend, 11)),
    compose(idat, ihdr, iend), compose(ihdr, ihdr, idat, iend), compose(ihdr, iend), compose(ihdr, idat), compose(ihdr, idat, chunk('IEND', Buffer.of(1))),
    compose(chunk('IHDR', Buffer.alloc(12)), idat, iend), compose(ihdr, Buffer.from('ffffffff49444154', 'hex'), iend),
    ...[{ w:0 }, { h:0 }, { w:8193 }, { h:8193 }, { w:4097, h:4096 }, { depth:16 }, { color:3 }, { color:7 }, { comp:1 }, { filter:1 }, { interlace:1 }]
      .map(x => compose(hdr(x), idat, iend)),
    ...['acTL','fcTL','fdAT','iCCP','zTXt','tEXt','iTXt','eXIf','VOID','PLTE','ÉHDR'].map(type => compose(ihdr, chunk(type), idat, iend)),
    compose(ihdr, chunk('gAMA', Buffer.alloc(4)), idat, iend), compose(ihdr, chunk('sRGB', Buffer.of(4)), idat, iend),
    compose(ihdr, chunk('pHYs', Buffer.alloc(8)), idat, iend), compose(ihdr, chunk('sRGB', Buffer.of(0)), chunk('sRGB', Buffer.of(0)), idat, iend),
    compose(ihdr, idat, chunk('sRGB', Buffer.of(0)), chunk('IDAT'), iend), compose(ihdr, ...Array(8200).fill(chunk('IDAT')), idat, iend),
    ...[Buffer.alloc(0), Buffer.from('not deflate'), corrupt(z, z.length-1), z.subarray(0,-1), Buffer.concat([z,z]), Buffer.concat([z, Buffer.of(0)])]
      .map(f => compose(ihdr, chunk('IDAT', f), iend)),
    ...[rows.subarray(1), Buffer.alloc(6), Buffer.from([5,0,0,0,0]), Buffer.alloc(2 * 1024 * 1024)].map(raw => compose(ihdr, zipped(raw), iend)),
  ];
  for (const [i, b] of bad.entries()) assert.throws(() => validateImagePng(base64(b)), /PNG/, `invalid case ${i}`);
  // Exactly 8192 on one edge AND exactly 16,777,216 pixels, with compressible pixels.
  const w = 8192, h = 2048;
  const good = compose(hdr({w,h,color:0}), zipped(Buffer.alloc((w+1)*h)), iend);
  assert.equal(validateImagePng(base64(good)).width, w);
});

test('atomic original PNG + one Markdown; stable same-directory URL outside v2 capture; textual notes unchanged', t => {
  const { loc, dir } = fixture(t); const d = imageDraft();
  const result = saveNote(loc, d), file = asset(dir, d), md = read(result.path), attDir = path.dirname(file);
  assert.deepEqual(result, { path:datedPath(dir,d), id:d.id, existing:false });
  assert.deepEqual(fs.readFileSync(file), png); assert.deepEqual(fs.readdirSync(attDir), [path.basename(file)]);
  assert.match(md, /^title: "图片摘录"$/mu); assert.ok(!md.includes('备注') && !md.includes(data));
  assert.ok(md.endsWith('## 原始摘录\n\n```text\n\n```\n<!-- ssj-capture-end -->\n\n![图片摘录](./_attachments/'+path.basename(file)+')\n'));
  const old = new Date(1700000000000); fs.utimesSync(result.path,old,old); fs.utimesSync(file,old,old);
  assert.equal(saveNote(loc,d).existing,true); assert.equal(fs.statSync(file).mtimeMs,+old); assert.equal(fs.statSync(result.path).mtimeMs,+old);
  const moved = path.join(dir, '同目录手动改的名字.md'); fs.renameSync(result.path,moved);
  assert.deepEqual(saveNote(loc,d),{path:moved,id:d.id,existing:true});
  const f = newDraft('普通文本'), note = saveNote(loc,f); assert.ok(read(note.path).endsWith('<!-- ssj-capture-end -->\n'));
  assert.deepEqual(fs.readdirSync(attDir), [path.basename(file)]);
});

test('invalid inputs make no filesystem changes; image retries cannot match legacy or text-only bytes', t => {
  const { loc,dir } = fixture(t), d = imageDraft('raw','remark');
  for (const fields of [{imagePng:''},{imagePng:null},{imagePng:undefined},{imagePng:base64(png.subarray(0,-1))},{id:'../../x'}]) {
    assert.throws(()=>saveNote(loc,{...d,...fields})); assert.equal(fs.existsSync(dir),false);
  }
  assert.throws(()=>saveLegacyDraft(loc,d)); assert.equal(fs.existsSync(dir),false);
  const { imagePng, ...textDraft }=d; saveLegacyDraft(loc,textDraft);
  assert.throws(()=>saveNote(loc,d),{code:'EIDCONFLICT'}); assert.deepEqual(notes(dir),[datedNoteName(d.created)]);
  const other = newDraft('text'); saveNote(loc,other);
  assert.throws(()=>saveNote(loc,{...other,imagePng}),{code:'EIDCONFLICT'}); assert.equal(fs.existsSync(path.join(dir,'_attachments')),false);
});

test('image-only is skipped before AI; image+remark sends only visible text, never path, image, metadata or appended prose', async t => {
  const { loc, dir } = fixture(t), a = imageDraft(), b = {...imageDraft('', '  我的备注\n'), source:'PRIVATE_SOURCE', title:'PRIVATE_TITLE'};
  const c = imageDraft('可见原文','可见备注'); const published = [a,b,c].map(d => saveNote(loc,d));
  fs.appendFileSync(published[1].path,'\nSECRET_SUFFIX\n');
  const open=fs.openSync, opened=[];
  const track=t.mock.method(fs,'openSync',(file, ...args)=>{ opened.push(String(file)); return open(file,...args); });
  const calls=[], org=organizer(batch, async input=>{ calls.push(input); return {title:'建议',summary:'摘要',tags:[]}; },()=>{});
  try {
    assert.equal(org.open(loc).list.length,3); await org.generate(loc,[a.id,b.id,c.id]);
    assert.deepEqual(calls,[{raw:'',remark:b.thoughts},{raw:c.raw,remark:c.thoughts}]);
    assert.match(org.publicState().results[0].error,/图片不会发送.*OCR/u);
    assert.ok(opened.every(p=>!p.includes('_attachments') && !p.endsWith('.png')));
    const report=org.publish(loc,[b.id,c.id]); assert.ok(!read(report.path).includes('_attachments'));
  } finally { track.mock.restore(); }
});

test('stale/externally edited note or PNG is never replaced; occupied names and foreign hard links are rejected', t => {
  const { root,loc,dir }=fixture(t), a=imageDraft(), out=saveNote(loc,a), img=asset(dir,a);
  fs.writeFileSync(img,'externally edited'); assert.throws(()=>saveNote(loc,a),{code:'EIDCONFLICT'}); assert.equal(read(img),'externally edited');
  fs.appendFileSync(out.path,'TAIL'); assert.throws(()=>saveNote(loc,a),{code:'EIDCONFLICT'}); assert.ok(read(out.path).endsWith('TAIL'));
  const fresh=imageDraft('coexist'); const same=path.join(root,'external.png'); fs.writeFileSync(same,png); fs.linkSync(same,asset(dir,fresh));
  assert.throws(()=>saveNote(loc,fresh),{code:'EIDCONFLICT'}); assert.deepEqual(fs.readFileSync(same),png); assert.deepEqual(notes(dir),[path.basename(out.path)]);
  const b=imageDraft(); fs.writeFileSync(asset(dir,b),'other file');
  assert.throws(()=>saveNote(loc,b),{code:'EIDCONFLICT'}); assert.equal(read(asset(dir,b)),'other file');
});

test('do not follow vault/inbox/attachment directory and leaf symlinks or Windows junctions', t => {
  const { root,loc,dir }=fixture(t), outside=path.join(root,'external'); fs.mkdirSync(outside); fs.mkdirSync(dir,{recursive:true});
  const d=imageDraft(), kind=process.platform==='win32'?'junction':'dir', attDir=path.dirname(asset(dir,d)), vaultLink=path.join(root,'vault-link');
  fs.symlinkSync(loc.vault,vaultLink,kind); assert.throws(()=>saveNote({...loc,vault:vaultLink+path.sep},d));
  fs.symlinkSync(outside,path.join(loc.vault,'jump'),kind); assert.throws(()=>saveNote({...loc,inbox:'jump/nested'},d));
  fs.symlinkSync(outside,attDir,kind); assert.throws(()=>saveNote(loc,d)); fs.unlinkSync(attDir);
  fs.mkdirSync(attDir); fs.symlinkSync(outside,asset(dir,d),kind); assert.throws(()=>saveNote(loc,d));
  assert.deepEqual(fs.readdirSync(outside),[]); assert.equal(fs.existsSync(datedPath(dir,d)),false);
});

test('failed publication after PNG is reusable; re-check PNG after staging Markdown and do not delete external replacements', t => {
  const {loc,dir}=fixture(t), d=imageDraft(), file=asset(dir,d), note=datedPath(dir,d);
  const link=fs.linkSync; let fail=t.mock.method(fs,'linkSync',(a,b)=>{ if (b===note) throw Object.assign(Error('test failure'),{code:'EIO'}); link(a,b); });
  try { assert.throws(()=>saveNote(loc,d),{code:'EIO'}); } finally { fail.mock.restore(); }
  assert.deepEqual(fs.readFileSync(file),png); assert.ok(!fs.existsSync(note));
  const write=fs.writeFileSync; fail=t.mock.method(fs,'writeFileSync',(fd,data,...rest)=>{
    write(fd,data,...rest); if(Buffer.isBuffer(data) && data.includes('ssj-capture-end')) write(file,'EXTERNAL EDIT');
  });
  try { assert.throws(()=>saveNote(loc,d),{code:'EIDCONFLICT'}); } finally { fail.mock.restore(); }
  assert.equal(read(file),'EXTERNAL EDIT'); assert.ok(!fs.existsSync(note));
  const e=imageDraft(); let replaced;
  fail=t.mock.method(fs,'linkSync',(src,dest)=>{
    if (dest===asset(dir,e)) { replaced=src; fs.renameSync(src,src+'.held'); fs.writeFileSync(src,'EXTERNAL TEMP'); throw Error('test stop'); }
    link(src,dest);
  });
  try { assert.throws(()=>saveNote(loc,e),/test stop/); } finally { fail.mock.restore(); }
  assert.equal(read(replaced),'EXTERNAL TEMP'); assert.deepEqual(notes(dir),[]);
});

test('replaced staging parent does not let cleanup unlink an external temp with the same name', t => {
  const {root,loc,dir}=fixture(t), d=imageDraft('race'), attDir=path.dirname(asset(dir,d));
  const outside=path.join(root,'outside'), moved=path.join(root,'moved'), kind=process.platform==='win32'?'junction':'dir';
  fs.mkdirSync(outside);
  let external;
  // Simulate an editor replacing the attachment directory after our stage was closed.
  const link=fs.linkSync, hook=t.mock.method(fs,'linkSync',(source,dest)=>{
    if(dest!==asset(dir,d)) return link(source,dest);
    fs.renameSync(attDir,moved); fs.symlinkSync(outside,attDir,kind);
    external=path.join(outside,path.basename(source)); fs.writeFileSync(external,'DO NOT UNLINK'); throw Error('injected stop');
  });
  try { assert.throws(()=>saveNote(loc,d)); } finally { hook.mock.restore(); }
  assert.equal(read(external),'DO NOT UNLINK'); assert.deepEqual(fs.readdirSync(outside),[path.basename(external)]);
  assert.equal(fs.existsSync(datedPath(dir,d)),false);
});

test('hard exit on either side of each link: no dangling published note and same-ID recovery is idempotent', t => {
  const {root,loc,dir}=fixture(t);
  const script=`const fs=require('node:fs'),core=require(process.argv[1]),d=JSON.parse(fs.readFileSync(process.argv[4],'utf8'));
    const link=fs.linkSync; fs.linkSync=(a,b)=>{const target=b.endsWith('.md')?'md':b.endsWith('.png')?'png':'index';
      if(process.argv[5]==='before-'+target)process.exit(73); link(a,b); if(process.argv[5]==='after-'+target)process.exit(73);};
    core.saveNote({vault:process.argv[2],inbox:process.argv[3]},d);`;
  for(const point of ['before-png','after-png','before-md','after-md']) {
    const d={...imageDraft('',point),created:'2026-11-29T22:10:0'+['before-png','after-png','before-md','after-md'].indexOf(point)+'+08:00'};
    const snap=path.join(root,d.id+'.json'), note=datedPath(dir,d), file=asset(dir,d);
    fs.writeFileSync(snap, JSON.stringify(d));
    const r=spawnSync(process.execPath,['-e',script,corePath,loc.vault,loc.inbox,snap,point],{stdio:'ignore'});
    assert.ifError(r.error); assert.equal(r.status,73); assert.equal(fs.existsSync(note),point==='after-md');
    assert.equal(fs.existsSync(file),point!=='before-png'); if(fs.existsSync(file)) assert.deepEqual(fs.readFileSync(file),png);
    const same=JSON.parse(read(snap)); assert.equal(saveNote(loc,same).existing,point==='after-md');
    assert.equal(saveNote(loc,same).existing,true); assert.deepEqual(fs.readFileSync(file),png); assert.ok(read(note).includes(path.basename(file)));
  }
});

test('concurrent identical image publishers converge to exactly one note and one PNG', async t => {
  const {root,loc,dir}=fixture(t), d=imageDraft('并发'), snap=path.join(root,'snap.json'); fs.writeFileSync(snap,JSON.stringify(d));
  const script=`const c=require(process.argv[1]),d=JSON.parse(require('node:fs').readFileSync(process.argv[4]));
    process.exitCode=c.saveNote({vault:process.argv[2],inbox:process.argv[3]},d).existing?10:0;`;
  const runs=Array.from({length:5},()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['-e',script,corePath,loc.vault,loc.inbox,snap],{stdio:'inherit'});
    child.once('error',reject); child.once('exit',resolve);
  }));
  assert.deepEqual((await Promise.all(runs)).sort((a,b)=>a-b),[0,10,10,10,10]);
  assert.deepEqual(fs.readdirSync(dir).sort(),[datedNoteName(d.created),'_attachments','.suishouji-names'].sort());
  assert.deepEqual(fs.readdirSync(path.join(dir,'_attachments')),[path.basename(asset(dir,d))]);
});
