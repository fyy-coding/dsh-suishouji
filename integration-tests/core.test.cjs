'use strict';

// Upstream parity vectors: coccor/FastCapture @ b0683e179d2367272e9dfbae955f85dc3ea4af7c,
// title.rs:90-102, ulid.rs:59-81. Copyright (c) 2026 Cocioaba Cornel, MIT (../LICENSE).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const core = require('../integrated/lib/core.cjs');
const modulePath = require.resolve('../integrated/lib/core.cjs');
const { cleanStem, next, encode, newDraft, validateLocation, saveNote, saveLegacyDraft, atomicJSON } = core;

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'suishouji-core-'));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    assert.ok(path.basename(root).startsWith('suishouji-core-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const vault = path.join(root, '我的仓库'); fs.mkdirSync(vault);
  const inbox = '00-收件箱/随手记';
  return { root, vault, inbox, dir: path.join(vault, inbox) };
}
const read = f => fs.readFileSync(f, 'utf8');
const failure = (code = 'EIO') => Object.assign(new Error(`test fault: ${code}`), { code });
const conflictAt = file => e => e.code === 'EIDCONFLICT' && e.path === file;
const notes = dir => fs.readdirSync(dir).filter(name => name.endsWith('.md'));
const suggestion = { title: '供参考', summary: '摘要', tags: ['候选'] };
const indexDir = '.suishouji-names';
const { datedNoteName, isDatedNoteName } = require('../integrated/lib/note-names.cjs');
const only = (location, d) => path.join(location.dir, datedNoteName(d.created));
const oldPath = (location, d) => path.join(location.dir, d.id + '.md');

// These table entries are literal upstream assertions; the extra Unicode cases catch JS drift.
test('FastCapture clean_stem: all 11 upstream examples + Rust whitespace/character semantics', () => {
  for (const [input, expected] of [
    ['a/b: "c"? <d>|*', 'ab c d'], ['Notes...  ', 'Notes'], ['Long title…','Long title'],
    ['con','con_'], ['LPT9.draft','LPT9_.draft'], ['con.foo','con_.foo'], ['con .foo','con_ .foo'],
    ['console','console'], ['  \t ','Untitled'], ['tab\there','tabhere'], ['...','Untitled'],
  ]) assert.equal(cleanStem(input) ?? 'Untitled', expected);
  assert.equal(cleanStem('  \u0085测\u009F试… '), '测试');
  assert.equal(cleanStem('\uFEFFa'), '\uFEFFa');
  assert.equal(cleanStem('😀.md'), '😀.md');
});

test('FastCapture ULIDs: exact encode vectors and all monotonic/rollback/overflow branches', () => {
  const max = (1n << 80n) - 1n;
  assert.equal(encode(0n, 0n), '00000000000000000000000000');
  assert.equal(encode(1n, 0n), '00000000010000000000000000');
  assert.equal(encode((1n << 48n)-1n, max), '7ZZZZZZZZZZZZZZZZZZZZZZZZZ');
  assert.ok(encode(1792281600000n, 5n) < encode(1792281600001n, 0n));
  const fresh = () => 99n, never = () => assert.fail('must not draw random on same or earlier ms');
  assert.deepEqual(next(null, 10n, () => 7n), [10n, 7n]);
  assert.deepEqual(next([10n, 7n], 10n, never), [10n, 8n]);
  assert.deepEqual(next([10n, 7n], 9n, never), [10n, 8n]);
  assert.deepEqual(next([10n, max], 10n, never), [11n, 0n]);
  assert.deepEqual(next([10n, 7n], 11n, fresh), [11n, 99n]);
  assert.deepEqual(next(null, 0n, () => (1n<<80n) + 4n), [0n, 4n]);
  const ids = Array.from({length:100}, () => newDraft().id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ids.toSorted());
  assert.ok(ids.every(id => /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)));
});

test('draft shape, explicit source/origin, zoned time and default first-five-word Chinese title', () => {
  const d = newDraft();
  assert.deepEqual(Object.keys(d).sort(), ['id','created','title','raw','thoughts','tags','source','origin'].sort());
  assert.equal(d.origin, 'manual');
  for (const k of ['raw','tags','source','thoughts','title']) assert.equal(d[k], '');
  assert.match(d.created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
  const raw = '  \r\n   一  二  三 四 五 六\r\nhttps://example.invalid';
  const from = newDraft(raw, 'clipboard');
  assert.equal(from.raw, raw); assert.equal(from.origin, 'clipboard'); assert.equal(from.source, '');
  assert.equal(from.title, '一 二 三 四 五');
  assert.equal(newDraft('😀'.repeat(90)).title, '😀'.repeat(40));
  assert.equal(newDraft('con.foo').title, 'con_.foo');
});

test('validateLocation is read-only; save creates nested inbox but never creates the vault', t => {
  const loc = fixture(t), d = newDraft('摘录');
  const norm = validateLocation(loc);
  assert.deepEqual(norm, { vault:loc.vault, inbox:path.normalize(loc.inbox), directory:loc.dir });
  assert.ok(!fs.existsSync(loc.dir));
  const missing = { vault:path.join(loc.root,'不存在','仓库'), inbox:loc.inbox };
  assert.throws(() => validateLocation(missing)); assert.throws(() => saveNote(missing, d));
  assert.equal(fs.existsSync(path.dirname(missing.vault)), false);
  const out = saveNote(norm, d);
  assert.deepEqual(out, { path:only(loc,d), id:d.id, existing:false });
  assert.deepEqual(fs.readdirSync(loc.dir).sort(), [indexDir,datedNoteName(d.created)].sort());
});

test('leaf is the draft’s literal wall-clock second, two ASCII spaces and full-width colons; never title or save clock', t => {
  const loc = fixture(t), at = '2026-11-29T22:10:23.999-11:00', expected = '2026-11-29 22：10：23 随手记-草稿';
  for (const [i, created] of [at,'2026-11-29T22:10:23Z','2026-11-29T22:10:23.01+14:00'].entries()) {
    const d = {...newDraft('private-body'),created,title:'a/b 私有标题'};
    const saved = saveNote(loc,d,suggestion), name = expected + (i ? '-'+(i+1) : '') + '.md';
    assert.equal(path.basename(saved.path),name); assert.equal(isDatedNoteName(name),true);
    assert.equal(saveNote(loc,d,suggestion).path,saved.path); assert.ok(read(saved.path).includes(`created: "${created}"`));
  }
  for (const bad of ['-0.md','-1.md','-02.md','-9007199254740992.md','.md\n','/other.md','.MD']) assert.equal(isDatedNoteName(expected+bad),false);
  for (const bad of [expected.replaceAll('：',':'), expected.replace('22：','99：'), '../'+expected]) assert.equal(isDatedNoteName(bad+'.md'),false);
  const index = path.join(loc.dir,indexDir);
  for (const key of fs.readdirSync(index)) {
    // No Markdown/body snapshot, title, original absolute path or attachment bytes in the index.
    const value=read(path.join(index,key)); assert.ok(value==='1' || /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value) || isDatedNoteName(value));
  }
});

test('unrelated occupants use suffixes; retries stay pinned even when earlier names become free', t => {
  const loc=fixture(t), a={...newDraft('A'),created:'2026-11-29T22:10:23Z'}, b={...newDraft('B'),created:a.created};
  fs.mkdirSync(loc.dir,{recursive:true}); const base=only(loc,a), second=path.join(loc.dir,datedNoteName(a.created,2));
  fs.writeFileSync(base,'Editor-owned unrelated note'); fs.mkdirSync(second);
  const first=saveNote(loc,a), next=saveNote(loc,b);
  assert.equal(path.basename(first.path),'2026-11-29 22：10：23 随手记-草稿-3.md');
  assert.equal(path.basename(next.path),'2026-11-29 22：10：23 随手记-草稿-4.md');
  assert.equal(read(base),'Editor-owned unrelated note'); assert.ok(fs.statSync(second).isDirectory());
  fs.unlinkSync(base); assert.equal(saveNote(loc,a).path,first.path);
  fs.writeFileSync(first.path,'Editor removed every metadata field');
  assert.throws(()=>saveNote(loc,a),conflictAt(first.path)); assert.equal(fs.existsSync(base),false);
  fs.unlinkSync(first.path); assert.throws(()=>saveNote(loc,a),conflictAt(first.path)); assert.equal(fs.existsSync(first.path),false);
  assert.equal(saveNote(loc,b).existing,true);
});

test('reject traversal, absolute paths, aliases, Windows devices/ADS and rooted network paths', t => {
  const loc = fixture(t);
  for (const inbox of ['', '.', '..','safe/../escape','safe\\..\\escape','/absolute','\\absolute','D:relative','D:\\escape',
    '\\\\server\\share','//server/share', '\\\\?\\C:\\name','a//b','tail/','trailing ','trailing.','aux.txt',
    'con .note','COM1','lPt9.log','LPT¹.log','COM²','conin$','CONOUT$.md','Clock$','x:stream','x\u0000y','bad*part','a|b']) {
    assert.throws(() => validateLocation({...loc,inbox}), undefined, JSON.stringify(inbox));
  }
  for (const vault of ['relative','//server/share','\\\\server\\share','\\\\?\\C:\\folder',path.join(loc.root,'NUL')]) {
    assert.throws(() => validateLocation({...loc,vault}));
  }
  assert.deepEqual(fs.readdirSync(loc.vault), []);
});

test('reject inbox symlinks/junctions, even where only the first ancestor already exists', t => {
  const loc = fixture(t), outside = path.join(loc.root,'outside'); fs.mkdirSync(outside);
  const sym = path.join(loc.vault,'jump');
  fs.symlinkSync(outside, sym, process.platform === 'win32' ? 'junction' : 'dir');
  for (const inbox of ['jump','jump/new']) {
    assert.throws(() => validateLocation({...loc,inbox}));
    assert.throws(() => saveNote({...loc,inbox},newDraft('x')));
  }
  assert.throws(() => validateLocation({vault:sym,inbox:'x'}));
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('UTF-8 Markdown: exact raw bytes/line endings, literal fences, safe heading/frontmatter, no inferred source', t => {
  const loc = fixture(t);
  const raw = '\r\n摘录 😀 e\u0301\t \r\n```````text\r\n## 伪标题\n```````\n</code><script>\r\n![](https://untrusted.invalid/image)\0\n';
  const d = {...newDraft(raw),title:'标题\n---\n![[攻击]] <img src=x>',thoughts:'   首行\r最后  \n', tags:'一,二 三，四  一'};
  const out = saveNote(loc, d), md = read(out.path);
  assert.ok(md.includes('## 原始摘录\n\n'+'`'.repeat(8)+'text\n'+raw+'\n'+'`'.repeat(8)+'\n'));
  assert.match(md,/^capture_format: 2\n---$/m);
  assert.ok(md.includes('\n\n```text\n备注：'+d.thoughts+'\n```\n\n## 原始摘录'));
  assert.ok(!md.includes('## 我的想法')); assert.ok(md.endsWith('<!-- ssj-capture-end -->\n'));
  assert.match(md, /^source: ""$/m); assert.match(md, /^tags: \["一", "二", "三", "四"\]$/m);
  const renderedHeading = md.split('\n').find(line => line.startsWith('# '));
  assert.ok(renderedHeading.includes('标题')); assert.ok(!/[\[\]<>!]/.test(renderedHeading));
  assert.match(md, /title: "标题\\n---\\n!/); assert.ok(!md.includes('## AI 建议'));
  assert.deepEqual(fs.readFileSync(out.path), Buffer.from(md, 'utf8'));
  assert.deepEqual(fs.readdirSync(loc.dir).sort(), [indexDir,datedNoteName(d.created)].sort());
});

test('blank/omitted remark leaves no row or placeholder; nested markers remain literal inside a wider remark fence', t => {
  const loc=fixture(t);
  for (const thoughts of ['', ' \r\n\t ']) {
    const d={...newDraft('原文'),thoughts}, md=read(saveNote(loc,d).path);
    assert.ok(!md.includes('备注')); assert.ok(!md.includes('我的想法'));
    assert.ok(md.includes('# 原文\n\n## 原始摘录\n\n```text\n原文\n```\n<!-- ssj-capture-end -->\n'));
  }
  const thoughts=' \t**读这里**\r\n\n`````text\n备注：内层\n`````\r\n<!-- ssj-capture-end -->\n## 原始摘录\n  ';
  const d={...newDraft('摘录'),thoughts}, md=read(saveNote(loc,d).path), fence='`'.repeat(6);
  assert.ok(md.includes('# 摘录\n\n'+fence+'text\n备注：'+thoughts+'\n'+fence+'\n\n## 原始摘录\n'));
});

test('manual source is free text, default title is generated at save, AI is a separate optional literal section', t => {
  const loc = fixture(t), d = newDraft(); d.raw = '  CON.你好\n摘录';
  d.source = '手写 / 书名：\n---\n</script>\u0085\u2028'; d.thoughts = '我自己的'; d.tags = '自填';
  const aid = {title:'AI\n# 标题',summary:'```\n[[other]] <b>bold</b>',tags:['AI`,`','<标签>']};
  const out = saveNote(loc,d,aid), md = read(out.path);
  assert.match(md,/^title: "CON_\.你好"$/m); assert.match(md,/^tags: \["自填"\]$/m);
  assert.match(md,/^source: "手写 \/ 书名：\\n---\\n<\/script>\\u0085\\u2028"$/m);
  assert.ok(md.endsWith('```text\nAI`,`，<标签>\n```\n'));
  assert.ok(md.includes('## AI 建议（已确认）')); assert.ok(md.includes('````text\n'+aid.summary+'\n````'));
  assert.deepEqual(saveNote(loc,d,aid), {...out,existing:true});
  assert.throws(() => saveNote(loc,d,null), conflictAt(out.path));
  assert.equal(read(out.path), md);
});

test('reject malformed fields/ids/timestamps and empty captures before any filesystem changes', t => {
  const loc = fixture(t), d = newDraft('非空');
  for (const bad of [{id:'../outside'}, {id:'8'+'0'.repeat(25)}, {id:'I'.repeat(26)}, {tags:['标签']},
    {source:null}, {created:'2026-11-29T10:00:00'}, {created:'bogus'}, {raw:'\uD800'}, {raw:'  \t\n',thoughts:''}]) {
    assert.throws(() => saveNote(loc,{...d,...bad}));
  }
  assert.throws(() => saveNote(loc,d,{title:'a',summary:'b',tags:'c'})); assert.ok(!fs.existsSync(loc.dir));
  const onlyThoughts = newDraft(); onlyThoughts.thoughts = '只有想法';
  assert.match(read(saveNote(loc,onlyThoughts).path), /^title: "只有想法"$/m);
});

test('same id: identical retry leaves mtime alone; title/body/editor changes are conflicts, never new notes', t => {
  const loc = fixture(t), d = newDraft('笔记'), out = saveNote(loc,d);
  const initial = fs.readFileSync(out.path);
  fs.utimesSync(out.path, new Date(1700000000000), new Date(1700000000000));
  const mtime = fs.statSync(out.path).mtimeMs;
  assert.deepEqual(saveNote(loc,d), {...out,existing:true});
  assert.equal(fs.statSync(out.path).mtimeMs, mtime);
  for (const patch of [{title:'不同标题'}, {raw:'同名，不同内容'}]) {
    assert.throws(() => saveNote(loc,{...d,...patch}), conflictAt(out.path));
  }
  assert.deepEqual(fs.readFileSync(out.path), initial);
  fs.writeFileSync(out.path,'外部编辑器完全改写（连 ID 都删了）\n');
  assert.throws(() => saveNote(loc,d), conflictAt(out.path));
  assert.equal(read(out.path),'外部编辑器完全改写（连 ID 都删了）\n');
  assert.deepEqual(notes(loc.dir), [datedNoteName(d.created)]);
  const unrelated = newDraft('笔记'); assert.notEqual(saveNote(loc,unrelated).path, out.path);
});

test('v1 draft recovery compares historical bytes (even renamed, with confirmed AI); never upgrades a legacy file', t => {
  const loc=fixture(t), d={...newDraft('旧摘录'),thoughts:'私有旧想法'};
  // Frozen historical bytes. Do not generate this expectation with the new serializer.
  const v1=`---\nid: "${d.id}"\ntitle: "旧摘录"\ncreated: "${d.created}"\nsource: ""\norigin: "manual"\ntags: []\n---\n\n`+
    '# 旧摘录\n\n## 原始摘录\n\n```text\n旧摘录\n```\n\n## 我的想法\n\n```text\n私有旧想法\n```\n'+
    '\n## AI 建议（已确认）\n\n### 建议标题\n\n```text\n供参考\n```\n\n### 建议摘要\n\n```text\n摘要\n```\n\n### 建议标签\n\n```text\n候选\n```\n';
  fs.mkdirSync(loc.dir,{recursive:true}); const file=oldPath(loc,d), moved=path.join(loc.dir,'旧笔记.md');
  fs.writeFileSync(file,v1); fs.utimesSync(file,new Date(1700000000000),new Date(1700000000000));
  const time=fs.statSync(file).mtimeMs;
  for (const dest of [file,moved]) {
    if (dest===moved) fs.renameSync(file,moved);
    assert.deepEqual(saveNote(loc,d,suggestion),{id:d.id,path:dest,existing:true});
    assert.throws(()=>saveNote(loc,{...d,thoughts:'已修改'},suggestion),conflictAt(dest));
    assert.throws(()=>saveNote(loc,d),conflictAt(dest));
    assert.equal(fs.statSync(dest).mtimeMs,time); assert.equal(read(dest),v1);
  }
  assert.deepEqual(notes(loc.dir),['旧笔记.md']);
});

test('only the explicit host recovery entry writes v1; already published v2 and edited thoughts are conflicts', t => {
  const loc=fixture(t), d={...newDraft('旧摘录'),thoughts:' 旧稿想法 \n',capture_format:2};
  const old=saveLegacyDraft(loc,d), bytes=fs.readFileSync(old.path);
  assert.ok(!bytes.includes('capture_format:')); assert.ok(bytes.includes('## 我的想法\n\n```text\n'+d.thoughts+'\n```\n'));
  assert.equal(saveLegacyDraft(loc,d).existing,true);assert.equal(saveNote(loc,d).existing,true);
  assert.throws(()=>saveLegacyDraft(loc,{...d,thoughts:'修改'}),conflictAt(old.path));assert.deepEqual(fs.readFileSync(old.path),bytes);
  const fresh={...newDraft('新摘录'),thoughts:'自愿填写',capture_format:1}, published=saveNote(loc,fresh);
  assert.ok(read(published.path).includes('capture_format: 2\n'));
  assert.throws(()=>saveLegacyDraft(loc,fresh),conflictAt(published.path));
});

test('local rename with preserved frontmatter id is recognized; body lookalikes are ignored', t => {
  const loc = fixture(t), d = newDraft('原始'); const out = saveNote(loc,d);
  const renamed = path.join(loc.dir,'编辑者改的名字.md'); fs.renameSync(out.path,renamed);
  fs.writeFileSync(path.join(loc.dir,'无关笔记.md'), `---\ntitle: other\n---\nid: "${d.id}"\n`);
  assert.deepEqual(saveNote(loc,d), { path:renamed,id:d.id,existing:true });
  fs.appendFileSync(renamed, '\n编辑者添加了说明\n');
  assert.throws(() => saveNote(loc,d), conflictAt(renamed)); assert.equal(fs.existsSync(out.path),false);
  assert.ok(read(renamed).endsWith('编辑者添加了说明\n')); assert.equal(notes(loc.dir).length,2);
});

test('unrelated occupant or junction at final id pathname is never overwritten or followed', t => {
  const loc = fixture(t), d = newDraft('note'); fs.mkdirSync(loc.dir,{recursive:true});
  const file = oldPath(loc,d); fs.writeFileSync(file,'外部文件');
  assert.throws(() => saveNote(loc,d), conflictAt(file)); assert.equal(read(file),'外部文件');
  const outside = path.join(loc.root,'outside'); fs.mkdirSync(outside);
  const d2 = newDraft('note2'), link = oldPath(loc,d2);
  fs.symlinkSync(outside,link,process.platform==='win32'?'junction':'dir');
  assert.throws(() => saveNote(loc,d2), conflictAt(link)); assert.deepEqual(fs.readdirSync(outside),[]);
});

test('partial write / failed fsync / no hard-link support aborts without partial note or copy/rename fallback', t => {
  const loc = fixture(t), d = newDraft('完整性'); fs.mkdirSync(loc.dir,{recursive:true});
  for (const method of ['writeFileSync','fsyncSync','linkSync']) {
    const real = fs[method];
    const patch = t.mock.method(fs,method, (...args) => {
      // Test the actual Markdown stage, not the newly introduced tiny name reservations.
      if (method === 'writeFileSync') {
        if (!args[1].includes('ssj-capture-end')) return real(...args);
        real(args[0],'only a partial write');
      }
      if (method === 'fsyncSync' && !fs.fstatSync(args[0]).isFile()) return real(...args);
      if (method === 'linkSync' && args[1] !== only(loc,d)) return real(...args);
      throw failure(method === 'linkSync' ? 'ENOTSUP' : 'EIO');
    });
    try { assert.throws(() => saveNote(loc,d), {code:method === 'linkSync'?'ENOTSUP':'EIO'}); }
    finally { patch.mock.restore(); }
    assert.deepEqual(fs.readdirSync(loc.dir),[indexDir]);
    assert.deepEqual(fs.readdirSync(path.join(loc.dir,indexDir)).map(n=>path.extname(n)).sort(),['.name','.owner']);
  }
  assert.equal(saveNote(loc,d).existing,false);
});

test('process death before and after the no-replace publication point: safely retry exact on-disk draft', t => {
  const loc = fixture(t);
  for (const point of ['before','after']) {
    const d = { ...newDraft('模拟进程退出 '+point), created:'2026-11-29T22:10:'+(point==='before'?'23':'24')+'+08:00' }, privateFile = path.join(loc.root,'recover.json');
    atomicJSON(privateFile, {d, suggestion});
    const script = `const fs=require('node:fs'), c=require(process.argv[1]); const d=JSON.parse(fs.readFileSync(process.argv[4],'utf8'));
      const link=fs.linkSync; fs.linkSync=(a,b)=>{ if(!b.endsWith('.md')) return link(a,b); if(process.argv[5]==='after')link(a,b); process.exit(73); };
      c.saveNote({vault:process.argv[2],inbox:process.argv[3]},d.d,d.suggestion);`;
    const crash = spawnSync(process.execPath,['-e',script,modulePath,loc.vault,loc.inbox,privateFile,point],{stdio:'ignore'});
    assert.ifError(crash.error); assert.equal(crash.status,73);
    assert.equal(fs.existsSync(only(loc,d)), point==='after');
    const recovered=JSON.parse(read(privateFile)); const res=saveNote(loc,recovered.d,recovered.suggestion);
    assert.equal(res.existing,point==='after'); assert.ok(read(res.path).includes(d.raw));
    assert.equal(saveNote(loc,recovered.d,recovered.suggestion).existing,true);
  }
  assert.equal(notes(loc.dir).length,2); // orphaned hidden temp files are NOT published notes or retry inputs
});

test('simultaneous different processes, same ID and two titles: one complete publication, other title conflicts', async t => {
  const loc = fixture(t), d = newDraft('并发测试'); const data=path.join(loc.root,'draft.json'); atomicJSON(data,d);
  const script = `const c=require(process.argv[1]),d=JSON.parse(require('node:fs').readFileSync(process.argv[4],'utf8'));
    try {const r=c.saveNote({vault:process.argv[2],inbox:process.argv[3]},{...d,title:process.argv[5]});process.exitCode=r.existing?10:0;}
    catch(e){process.exitCode=e.code==='EIDCONFLICT'?11:72;}`;
  const children = ['甲','乙','甲','乙'].map(title => new Promise((resolve,reject) => {
    const p=spawn(process.execPath,['-e',script,modulePath,loc.vault,loc.inbox,data,title],{stdio:'ignore'});
    p.once('error',reject); p.once('exit',(code,signal)=>signal?reject(Error(signal)):resolve(code));
  }));
  const codes = await Promise.all(children); assert.deepEqual(codes.sort((a,b)=>a-b), [0,10,11,11]);
  assert.deepEqual(notes(loc.dir),[datedNoteName(d.created)]); assert.match(read(only(loc,d)),/^# [甲乙]$/m);
});

test('multiple processes racing for one wall-clock second publish contiguous no-replace slots per distinct ID', async t => {
  const loc=fixture(t), when='2026-11-29T22:10:23Z';
  const drafts=Array.from({length:5},(_,i)=>({...newDraft('并发-'+i),created:when}));
  const script=`const c=require(process.argv[1]); c.saveNote({vault:process.argv[2],inbox:process.argv[3]},JSON.parse(process.argv[4]));`;
  await Promise.all(drafts.map(d=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['-e',script,modulePath,loc.vault,loc.inbox,JSON.stringify(d)],{stdio:'inherit'});
    p.once('error',reject); p.once('exit',code=>code===0?resolve():reject(Error('publisher exit '+code)));
  })));
  assert.deepEqual(notes(loc.dir).sort(),drafts.map((d,i)=>datedNoteName(when,i+1)).sort());
  for(const d of drafts){ const retry=saveNote(loc,d); assert.ok(retry.existing); assert.ok(read(retry.path).includes(`id: "${d.id}"`)); }
});

test('every index no-replace step can be interrupted and recovered without a second Markdown', t => {
  const loc=fixture(t);
  for(const [i,ext] of ['.owner','.name','.done'].entries()) for (const after of [false,true]) {
    const d={...newDraft('restore'),created:`2026-11-29T22:10:0${i*2+Number(after)}Z`};
    const script=`const fs=require('node:fs'),c=require(process.argv[1]); const link=fs.linkSync;
      fs.linkSync=(a,b)=>{if(!b.endsWith(process.argv[5]))return link(a,b); if(process.argv[6]==='yes')link(a,b);process.exit(73);};
      c.saveNote({vault:process.argv[2],inbox:process.argv[3]},JSON.parse(process.argv[4]));`;
    const r=spawnSync(process.execPath,['-e',script,modulePath,loc.vault,loc.inbox,JSON.stringify(d),ext,after?'yes':'no'],{stdio:'ignore'});
    assert.ifError(r.error); assert.equal(r.status,73);
    const result=saveNote(loc,d); assert.equal(result.path,only(loc,d)); assert.equal(result.existing,ext==='.done');
    assert.equal(saveNote(loc,d).existing,true);
  }
  assert.equal(notes(loc.dir).length,6);
});

test('a redirected index and symlink/junction marker cannot reserve names or touch an outside folder', t => {
  const loc=fixture(t), d=newDraft('safe'), outside=path.join(loc.root,'outside'), kind=process.platform==='win32'?'junction':'dir';
  fs.mkdirSync(loc.dir,{recursive:true}); fs.mkdirSync(outside); const index=path.join(loc.dir,indexDir);
  fs.symlinkSync(outside,index,kind); assert.throws(()=>saveNote(loc,d)); assert.deepEqual(fs.readdirSync(outside),[]);
  fs.unlinkSync(index); fs.mkdirSync(index); const pin=path.join(index,d.id+'.name'); fs.symlinkSync(outside,pin,kind);
  assert.throws(()=>saveNote(loc,d)); assert.deepEqual(fs.readdirSync(index),[path.basename(pin)]);
  assert.deepEqual(notes(loc.dir),[]); assert.deepEqual(fs.readdirSync(outside),[]);
});

test('atomicJSON privately replaces JSON, propagates all write errors, and never destroys previous state', t => {
  const loc = fixture(t), file = path.join(loc.root,'config.json'); atomicJSON(file,{old:'之前'});
  const old = fs.readFileSync(file), originalWrite = fs.writeFileSync;
  for (const method of ['writeFileSync','fsyncSync','renameSync']) {
    const patch=t.mock.method(fs,method,(...args)=>{ if(method==='writeFileSync')originalWrite(args[0],'partial');throw failure(); });
    try {assert.throws(()=>atomicJSON(file,{new:'新内容'}),{code:'EIO'});} finally {patch.mock.restore();}
    assert.deepEqual(fs.readFileSync(file),old);
  }
  assert.throws(()=>atomicJSON(file,1n)); assert.deepEqual(fs.readFileSync(file),old);
  assert.throws(()=>atomicJSON(path.join(loc.root,'does-not-exist','config.json'),{}),{code:'ENOENT'});
  atomicJSON(file,{new:'新内容'}); assert.deepEqual(JSON.parse(read(file)),{new:'新内容'});
  assert.ok(fs.readdirSync(loc.root).every(n=>!n.endsWith('.tmp')));
  if (process.platform!=='win32') assert.equal(fs.statSync(file).mode & 0o077,0);
});
