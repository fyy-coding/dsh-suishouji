'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createState } = require('../integrated/lib/state.cjs');
const { newDraft, saveNote } = require('../integrated/lib/core.cjs');
const { savedDraft, assertInbox } = require('./draft-file-fixture.cjs');

const ok = { title: '建议标题', summary: '建议摘要', tags: ['好'] };
const inbox = 'inbox', initialKey = 'Ctrl+Alt+N', key2 = 'Ctrl+Shift+F9';
const manual = { t: 'open', origin: 'manual', raw: '' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, options = {}) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'ssj-state-'));
  const home = path.join(root, 'private'), vault = path.join(root, 'vault');
  fs.mkdirSync(vault); fs.mkdirSync(home, { mode: 0o700 });
  const settings = path.join(home, 'settings.json'), draftFile = path.join(home, 'draft.json');
  const cfg = { v: 1, vault, inbox, hotkey: initialKey };
  if (options.configured) fs.writeFileSync(settings, JSON.stringify(cfg));
  const sent = [], calls = [];
  const state = createState({ home, platform: options.platform || 'win32', getBatchOptions: options.getBatchOptions, send: m => sent.push(structuredClone(m)),
    suggest: (input, signal) => { calls.push({ ...input, signal }); return options.suggest ? options.suggest(input, signal) : Promise.resolve(ok); } });
  const msg = m => state.onMessage(m), ack = (key = initialKey, good = true) => msg({ t: 'key', key, ok: good });
  const init = () => { state.init(); ack(options.platform === 'darwin' ? 'Command+Alt+N' : initialKey); };
  const last = type => { assert.equal(sent.at(-1)?.t, type, `expected ${type}; last was ${sent.at(-1)?.t}`); return sent.at(-1); };
  t.after(() => {
    try { state.dispose(); } finally {
      assert.equal(path.dirname(root), parent); assert.match(path.basename(root), /^ssj-state-[\w-]+$/);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  return { root, home, vault, settings, cfg, draftFile, sent, calls, state, msg, ack, init, last };
}
const action = (d, t, extra) => ({ t, id: d.id, raw: d.raw, title: d.title, thoughts: d.thoughts, source: d.source, tags: d.tags, ...extra });
const read = name => fs.readFileSync(name, 'utf8');
const json = name => JSON.parse(read(name));
const clip = (raw, source = '') => ({ t: 'open', origin: 'clipboard', raw, source });

// Tests only exercise fake native messages and isolated fixture directories. No OS
// clipboard, hotkey registration, user settings, model provider or real vault is used.
test('init reads only two private files; manual/capture are explicit native intents, no model or vault discovery', t => {
  const x = fixture(t), ghost = path.join(x.root, 'vault-that-does-not-exist');
  const d = { ...newDraft('恢复的草稿', 'clipboard'), source: '私密来源' };
  fs.writeFileSync(x.settings, JSON.stringify({ ...x.cfg, vault: ghost }));
  fs.writeFileSync(x.draftFile, JSON.stringify({ v: 1, draft: d }));
  const probe = t.mock.method(fs, 'lstatSync', fs.lstatSync);
  x.state.init(); x.state.init();
  assert.deepEqual(x.sent, [{ t: 'init', key: initialKey }]);
  assert.deepEqual(x.state.status(), { activeKey: null, state: 'starting', configured: true, pending: true });
  x.msg({ t: 'key', key: key2, ok: true }); assert.equal(x.state.status().state, 'starting');
  x.ack();
  x.state.command('manual'); x.state.command('capture');
  assert.deepEqual(x.sent.slice(1), [{ t: 'intent', action: 'manual' }, { t: 'intent', action: 'capture' }]);
  x.msg(manual); assert.deepEqual(x.last('editor').draft, d);
  assert.deepEqual(x.state.status(), { activeKey: initialKey, state: 'ready', configured: true, pending: true });
  assert.ok(!probe.mock.calls.some(c => String(c.arguments[0]).startsWith(ghost)));
  assert.deepEqual(x.calls, []);
});

test('Linux is unsupported, relative private paths are rejected, macOS default can ACK equivalent key order', t => {
  const x = fixture(t, { platform: 'darwin' });
  const args = { home: x.home, platform: 'linux', send: () => assert.fail('unexpected native start') };
  assert.throws(() => createState(args).init(), /Windows.*macOS/);
  assert.throws(() => createState({ ...args, home: 'relative', platform: 'win32' }).init(), /原文件/);
  x.state.init(); assert.deepEqual(x.last('init'), { t: 'init', key: 'Command+Alt+N' });
  x.ack('Alt+Command+N'); assert.equal(x.state.status().state, 'ready');
});

test('startup conflict stays hidden, refuses unsolicited ACKs and never puts native diagnostics in status', t => {
  const x = fixture(t); x.state.init();
  x.msg({ t: 'key', key: initialKey, ok: false, why: x.home + ' SECRET' });
  assert.equal(x.sent.length, 1); assert.equal(x.state.status().state, 'conflict');
  assert.ok(!JSON.stringify(x.state.status()).includes('SECRET'));
  x.ack(); assert.equal(x.state.status().activeKey, null);
  x.state.command('settings'); assert.ok(x.last('settings').message);
  x.msg({ t: 'configure', ...x.cfg, hotkey: key2 }); x.ack(key2);
  assert.equal(x.state.status().state, 'ready'); assert.equal(x.state.status().activeKey, key2);
});

test('Esc flushes the last patch; a fresh clipboard open does not replace what manual restores, even on restart', t => {
  const x = fixture(t); x.init();
  const original = ' 甲\r\n乙\t 😀\n'; x.msg(clip(original, 'https://example.invalid/'));
  const d = x.last('editor').draft;
  assert.equal(d.title, ''); assert.equal(d.raw, original); assert.equal(d.origin, 'clipboard');
  assert.deepEqual(json(x.draftFile).draft, d);
  const patch = action(d, 'patch', { thoughts: '勿覆盖', created: 'bad', origin: 'manual' }); x.msg(patch); x.msg({ t: 'hide' });
  x.last('hide'); const stored = json(x.draftFile).draft;
  assert.equal(stored.thoughts, '勿覆盖'); assert.equal(stored.created, d.created); assert.equal(stored.origin, 'clipboard');
  x.msg(clip('other')); const fresh = x.last('editor').draft;
  assert.notEqual(fresh.id, stored.id); assert.equal(fresh.origin, 'clipboard');
  assert.deepEqual([fresh.raw, fresh.thoughts, fresh.source, fresh.imagePng], ['other', '', '', undefined]);
  x.msg({ ...manual, raw: '隐式剪贴板' }); assert.deepEqual(x.last('editor').draft, stored);
  x.state.dispose();
  const out = [], next = createState({ home: x.home, platform: 'win32', send: m => out.push(m) });
  try { next.init(); next.onMessage(manual); assert.deepEqual(out.at(-1).draft, stored); }
  finally { next.dispose(); }
  assert.deepEqual(x.calls, []);
});

test('empty, unsupported and unreadable clipboard results open clean editors; dismissing each leaves the Esc draft for manual', t => {
  const x = fixture(t, { configured: true }); x.init(); x.msg(clip('OLD-RAW', 'https://old.invalid/'));
  const a = { ...x.last('editor').draft, thoughts: 'OLD-THOUGHT', title: 'OLD-TITLE', tags: 'OLD-TAG' };
  x.msg(action(a, 'patch')); x.msg({ t: 'hide' }); x.last('hide');
  const seen = new Set([a.id]);
  // Native capture has clipboard origin even when it cannot supply a payload; only manual restores A.
  for (const message of ['', '这次未导入链接或不支持的图片格式。', '这次未导入：剪贴板当前不可读。']) {
    x.msg({ ...clip(''), message }); const editor = x.last('editor'), d = editor.draft;
    assert.ok(d.id); assert.ok(!seen.has(d.id)); seen.add(d.id);
    assert.equal(d.origin, 'manual'); // No clipboard content was imported; anything entered here is handwritten.
    assert.deepEqual([d.raw, d.thoughts, d.tags, d.title, d.source, d.imagePng, d.imageUnavailable], ['', '', '', '', '', undefined, undefined]);
    if (message) assert.ok(editor.message.includes(message));
    const wire = JSON.stringify(editor);
    for (const secret of [a.raw, a.thoughts, a.source, a.title, a.tags, a.id]) assert.ok(!wire.includes(secret));
    assert.equal(x.state.status().pending, true); // A is pending, but must never be the target of Enter on an empty editor
    x.msg(action(d, 'save')); x.last('error');
    x.msg({ t: 'hide' }); x.last('hide'); x.msg(manual); assert.deepEqual(x.last('editor').draft, a);
  }
  assert.deepEqual(fs.readdirSync(x.vault), []); assert.deepEqual(x.calls, []);
});

test('identical text recaptures get distinct IDs and no prior edits; only an explicit Esc of nonempty B replaces A', t => {
  const x = fixture(t, { configured: true }); x.init();
  x.msg(clip('same', 'https://a.invalid/')); const a = x.last('editor').draft;
  x.msg(action(a, 'patch', { thoughts: 'first remark' })); x.msg({ t: 'hide' }); x.last('hide');
  x.msg(clip('same')); const b = x.last('editor').draft;
  x.msg(action(b, 'patch', { thoughts: 'second remark' }));
  x.msg(clip('same', 'https://c.invalid/')); const c = x.last('editor').draft;
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  for (const [draft, source] of [[b, ''], [c, 'https://c.invalid/']]) {
    assert.deepEqual([draft.raw, draft.thoughts, draft.source, draft.imagePng], ['same', '', source, undefined]);
  }
  // A late editor frame from B cannot turn C back into B.
  x.msg(action(b, 'save', { raw: 'stale' })); x.msg(action(b, 'patch', { thoughts: 'stale' }));
  x.msg(action(c, 'patch', { thoughts: 'keep this one' })); x.msg({ t: 'hide' }); x.last('hide');
  x.msg(manual); assert.deepEqual(x.last('editor').draft, { ...c, thoughts: 'keep this one' });
  assert.deepEqual(fs.readdirSync(x.vault), []); assert.deepEqual(x.calls, []);
});

test('clearing both visible fields before Esc clears invisible legacy metadata and admits next clip', t => {
  const x=fixture(t,{configured:true}); x.init(); x.msg(clip('old','https://example.invalid/old'));
  const d=x.last('editor').draft; x.msg(action(d,'patch',{raw:'',thoughts:'',tags:'old-tag',title:'legacy'}));
  x.msg({t:'hide'}); x.last('hide'); assert.equal(x.state.status().pending,false); assert.equal(fs.existsSync(x.draftFile),false);
  x.msg(clip('new')); const n=x.last('editor').draft; assert.notEqual(n.id,d.id); assert.deepEqual([n.raw,n.thoughts,n.title,n.tags,n.source],['new','','','','']);
});

test('no vault: save -> settings -> matching ACK -> same editor -> explicit save; exact bytes, no double-save/AI', t => {
  const x = fixture(t); x.init(); x.msg(manual); const d = x.last('editor').draft;
  const source = '  原文\r\n😀\t\n'; const save = action(d, 'save', { raw: source, thoughts: '私有想法' });
  x.msg(save); const { cfg } = x.last('settings');
  assert.deepEqual(Object.keys(cfg).sort(), ['hotkey', 'inbox', 'vault']);
  assert.equal(json(x.draftFile).draft.raw, source); assert.equal(fs.existsSync(x.settings), false);
  x.msg({ t: 'configure', ...x.cfg, hotkey: 'ctrl+shift+f9' });
  assert.deepEqual(x.last('bind'), { t: 'bind', key: key2 }); assert.equal(fs.existsSync(x.settings), false);
  x.ack(initialKey); assert.equal(fs.existsSync(x.settings), false);
  x.ack(key2); const restored = x.last('editor').draft;
  assert.equal(restored.id, d.id); assert.equal(restored.raw, source); assert.equal(json(x.settings).hotkey, key2);
  const dir = path.join(x.vault, inbox); assert.equal(fs.existsSync(dir), false);
  x.msg(save); x.last('saved'); const count = x.sent.length;
  x.msg(save); x.msg(action(d, 'patch', { raw: 'late' })); assert.equal(x.sent.length, count);
  const { name, text } = savedDraft(dir, d);
  assert.equal(fs.existsSync(x.draftFile), false); assertInbox(dir, name);
  assert.ok(text.includes('```text\n' + source + '\n```')); assert.ok(!text.includes('AI 建议'));
  assert.deepEqual(x.calls, []); assert.equal(x.state.status().pending, false);
});

test('failed native rebind never commits any config; failed commit rolls native key back without clobbering new settings', t => {
  const x = fixture(t, { configured: true }); x.init(); x.state.command('settings');
  const original = read(x.settings), change = { t: 'configure', ...x.cfg, hotkey: key2, inbox: 'another-inbox' };
  x.msg(change); x.ack(key2, false); x.last('error');
  assert.equal(read(x.settings), original); assert.equal(x.state.status().activeKey, initialKey);
  x.msg(change); x.last('bind'); fs.writeFileSync(x.settings, 'USER NEW FILE; do not overwrite'); x.ack(key2);
  assert.deepEqual(x.last('bind'), { t: 'bind', key: initialKey }); assert.equal(x.state.status().activeKey, key2);
  x.ack(initialKey); x.last('error'); assert.equal(x.state.status().activeKey, initialKey);
  assert.equal(read(x.settings), 'USER NEW FILE; do not overwrite');
});

test('same key requires ACK too; successful configure after user has hidden does not reopen the view', t => {
  const x = fixture(t); x.init(); x.state.command('settings');
  x.msg({ t: 'configure', ...x.cfg }); x.last('bind'); assert.equal(fs.existsSync(x.settings), false);
  x.msg({ t: 'hide' }); const count = x.sent.length;
  x.ack(initialKey); assert.equal(x.sent.length, count); assert.deepEqual(json(x.settings), x.cfg);
});

test('slash navigation before bind ACK wins: batch refreshes the new vault without opening editor or publishing old selections', async t => {
  let finish;
  const x = fixture(t, { configured: true, suggest: () => new Promise(resolve => { finish = resolve; }) });
  const old = seed(x, 'old library'), nextVault = path.join(x.root, 'second-vault'); fs.mkdirSync(nextVault);
  const fresh = seed({ cfg: { ...x.cfg, vault: nextVault } }, 'new library');
  x.init(); x.msg(clip('keep me')); const d = x.last('editor').draft;
  x.state.command('settings'); x.msg({ t: 'configure', ...x.cfg, vault: nextVault, hotkey: key2 }); x.last('bind');
  x.state.command('batch'); assert.deepEqual(x.last('batch').list.map(it => it.id), [old.id]);
  x.msg({ t: 'generate', ids: [old.id] }); const count = x.sent.length;
  x.ack(key2); assert.equal(x.calls[0].signal.aborted, true); assert.deepEqual(json(x.settings).vault, nextVault);
  assert.ok(x.sent.slice(count).every(m => m.t === 'batch')); assert.deepEqual(x.last('batch').list.map(it => it.id), [fresh.id]);
  x.msg({ t:'publish', ids:[old.id] }); x.last('error'); finish(ok); await tick(); x.last('error');
  x.msg(manual); assert.deepEqual(x.last('editor').draft, d); assert.equal(x.calls.length, 1);
});

test('slash failure while hidden goes to the caller with no vault paths, note contents or native diagnostics', t => {
  const x = fixture(t, { configured: true }); const secret = 'SECRET-SOURCE';
  fs.writeFileSync(x.settings, JSON.stringify({ ...x.cfg, vault: path.join(x.root, secret) }));
  x.init(); assert.throws(() => x.state.command('batch'), err => /未能打开批量/.test(err.message) && !err.message.includes(secret) && !err.message.includes(x.root));
  x.last('error'); assert.doesNotThrow(() => x.msg({t:'batch'})); x.last('error');
  assert.deepEqual(x.calls, []);
});

test('unchanged snapshots perform no disk writes, saving changes id, obsolete discard ignored; stale updates cannot touch new draft', t => {
  const x = fixture(t, { configured: true }); x.init(); x.msg(clip('first'));
  const a = x.last('editor').draft;
  const writes = t.mock.method(fs, 'writeFileSync', fs.writeFileSync);
  x.msg(action(a, 'patch')); x.msg(action(a, 'patch')); assert.equal(writes.mock.callCount(), 0);
  x.msg({ t: 'hide' }); x.last('hide'); const afterFirstEsc = writes.mock.callCount(); // first Esc can persist the slot change
  x.msg(manual); x.msg(action(a, 'patch')); x.msg({ t: 'hide' }); x.last('hide'); assert.equal(writes.mock.callCount(), afterFirstEsc);
  x.msg(manual); x.msg({ t: 'discard', id: a.id }); assert.equal(x.last('editor').draft.id,a.id); x.msg(action(a,'save')); x.last('saved'); x.msg(manual); const b = x.last('editor').draft;
  assert.notEqual(b.id, a.id); assert.equal(fs.existsSync(x.draftFile), false);
  x.msg(action(b, 'patch', { raw: 'second' })); x.msg(action(a, 'save')); x.msg({ t: 'discard', id: a.id }); x.msg(action(a, 'patch'));
  x.msg({ t: 'hide' }); assert.equal(json(x.draftFile).draft.raw, 'second'); assert.equal(json(x.draftFile).draft.id, b.id);
  const dir = path.join(x.vault, inbox);
  assertInbox(dir, savedDraft(dir, a).name);
});

test('reject oversized/malformed snapshots atomically; bad patch cannot be silently hidden or partial-saved', t => {
  const x = fixture(t, { configured: true }); x.init(); x.msg(clip('prior'));
  const d = x.last('editor').draft, huge = '界'.repeat(175000);
  x.msg(action(d, 'patch', { title: 'changed', raw: huge })); x.last('error');
  x.msg({ t: 'hide' }); x.last('error'); assert.deepEqual(json(x.draftFile).draft, d);
  x.msg(action(d, 'save', { thoughts: '\uD800' })); x.last('error');
  x.msg({ t: 'patch', id: d.id, raw: 'missing fields' }); x.last('error'); assert.deepEqual(fs.readdirSync(x.vault), []);
  x.msg(action(d, 'patch', { thoughts: 'fixed' })); x.msg({ t: 'hide' }); x.last('hide');
  assert.equal(json(x.draftFile).draft.thoughts, 'fixed'); x.msg(manual); x.msg(action(d,'save',{thoughts:'fixed'})); x.last('saved');
  x.msg(clip(huge)); assert.equal(x.last('editor').draft.raw, ''); assert.match(x.last('editor').message, /未导入/);
  x.msg({ ...manual, raw: 'not authorized', source: 'not real' }); assert.equal(x.last('editor').draft.raw, ''); assert.equal(x.last('editor').draft.source, '');
});

test('exact 512KiB byte boundary fits a 4MiB worst-case escaped JSON frame; one extra byte never replaces it', t => {
  const x = fixture(t); x.init(); x.msg(manual); const old = x.last('editor').draft;
  const raw = '\x01'.repeat(512*1024); x.msg(clip(raw)); const d = x.last('editor').draft;
  assert.equal(d.raw, raw); assert.notEqual(d.id, old.id); assert.ok(Buffer.byteLength(JSON.stringify(x.last('editor'))+'\n') < 4*1024*1024);
  x.msg(action(old,'patch',{raw:'stale'})); x.msg(action(d,'save',{title:'X'})); x.last('error');
  assert.deepEqual(json(x.draftFile).draft, d); x.msg(action(d,'patch')); x.msg({t:'hide'}); x.last('hide');
});

test('two individually valid, maximally escaped captures can coexist on disk and manual restores the Esc capture after restart', t => {
  const x = fixture(t); x.init(); const length = 512 * 1024;
  const first = '\x01'.repeat(length), second = '\x02'.repeat(length);
  x.msg(clip(first)); const a = x.last('editor').draft; x.msg({t:'hide'}); x.last('hide');
  x.msg(clip(second)); const b = x.last('editor').draft;
  assert.notEqual(a.id,b.id); assert.ok(b.raw === second); assert.equal(b.thoughts,'');
  x.state.dispose(); const sent=[]; const next=createState({home:x.home,platform:'win32',send:m=>sent.push(m)});
  try {
    next.init(); next.onMessage(manual); const editor=sent.at(-1);
    assert.equal(editor.t,'editor'); assert.equal(editor.draft.id,a.id); assert.ok(editor.draft.raw === first);
  } finally { next.dispose(); }
});

test('bad JSON/version/UTF-8/symlink/directory or damaged draft ID blocks all lifecycle writes on initialization', t => {
  const x = fixture(t);
  const cases = [
    [x.settings, Buffer.from('{')], [x.settings, Buffer.from(JSON.stringify({ ...x.cfg, v: 2 }))],
    [x.draftFile, Buffer.from([0xc3, 0x28])], [x.draftFile, Buffer.from(JSON.stringify({ v: 1, draft: { ...newDraft('x'), id: '../escape' } }))],
    [x.draftFile, Buffer.alloc(4 * 1024 * 1024)],
  ];
  for (const [file, bytes] of cases) {
    fs.writeFileSync(file, bytes);
    const s = createState({ home: x.home, platform: 'win32', send: () => assert.fail('unexpected write') });
    assert.throws(() => s.init(), /保留原文件/); s.onMessage({ t: 'discard' }); s.dispose();
    assert.deepEqual(fs.readFileSync(file), bytes); fs.unlinkSync(file);
  }
  fs.symlinkSync(x.vault, x.settings, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => x.state.init(), /保留原文件/); x.state.dispose(); assert.equal(fs.lstatSync(x.settings).isSymbolicLink(), true);
});

test('an external private file created after init is never replaced on first save or removed via discard/dispose', t => {
  const x = fixture(t, { configured: true }); x.init(); x.msg(manual); const d = x.last('editor').draft;
  fs.writeFileSync(x.draftFile, 'external');
  x.msg(action(d, 'save', { raw: 'typed' })); x.last('error'); x.msg({ t: 'discard', id: d.id }); x.last('error');
  x.msg({ t: 'hide' }); x.last('error'); assert.deepEqual(fs.readdirSync(x.vault), []);
  assert.throws(() => x.state.dispose(), /草稿/); assert.equal(read(x.draftFile), 'external');
});

test('same-ID divergent note: save retains recoverable draft and does not overwrite existing user bytes', t => {
  const x = fixture(t, { configured: true }); x.init(); x.msg(clip('original')); const d = x.last('editor').draft;
  // Simulate a conflicting file at the *older writer's* reserved ID path: it must not be overwritten or bypassed.
  const dir = path.join(x.vault, inbox); fs.mkdirSync(dir); const file = path.join(dir, d.id + '.md'); fs.writeFileSync(file, 'mine');
  x.msg(action(d, 'save')); x.last('error'); assert.equal(read(file), 'mine');
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
  assert.deepEqual(json(x.draftFile).draft, d); assert.equal(x.state.status().pending, true); assert.deepEqual(x.calls, []);
});

test('a recovered 2.0 private thought stays local through editing, Esc, restart, save and explicit batch', async t => {
  const x=fixture(t,{configured:true}), old={...newDraft('原文'),thoughts:'旧私密想法'};
  fs.writeFileSync(x.draftFile,JSON.stringify({v:1,draft:old})); x.init(); x.msg(manual);
  assert.match(x.last('editor').message,/仅存本地/); x.msg(action(old,'patch',{thoughts:'旧私密想法 续'})); x.msg({t:'hide'});
  assert.equal(json(x.draftFile).remarkMode,'local'); x.state.dispose();
  const wire=[],calls=[]; const next=createState({home:x.home,platform:'win32',send:m=>wire.push(m),suggest:async input=>{calls.push(input);return ok;}});
  try { next.init(); next.onMessage({t:'key',key:initialKey,ok:true}); next.onMessage(manual);
    const loaded=wire.at(-1);assert.match(loaded.message,/仅存本地/); next.onMessage(action(loaded.draft,'save'));assert.equal(wire.at(-1).t,'saved');
    const dir=path.join(x.vault,inbox), {name,text:md}=savedDraft(dir,old);
    assertInbox(dir,name);assert.ok(md.includes('旧私密想法 续'));
    next.command('batch');next.onMessage({t:'generate',ids:[old.id]});await tick();assert.deepEqual(calls,[{raw:'原文',remark:''}]);
    next.onMessage(manual);const fresh=wire.at(-1);assert.doesNotMatch(fresh.message,/仅存本地/);next.onMessage(action(fresh.draft,'save',{raw:'新摘录',thoughts:'新备注'}));
    next.command('batch');next.onMessage({t:'generate',ids:[fresh.draft.id]});await tick();assert.deepEqual(calls.at(-1),{raw:'新摘录',remark:'新备注'});
  } finally { next.dispose(); }
});

test('first capture after upgrade never discloses a recovered private draft; returning from settings and saving B preserve A for manual', async t => {
  const x = fixture(t, { configured: true });
  const a = { ...newDraft('OLD-PRIVATE-RAW', 'clipboard'), source: 'https://old.invalid/secret', thoughts: 'OLD-LOCAL-ONLY', title: 'OLD-PRIVATE-TITLE', tags: 'OLD-TAG' };
  fs.writeFileSync(x.draftFile, JSON.stringify({ v: 1, draft: a })); // 2.0, no remarkMode
  x.init(); x.msg(clip('fresh body', 'https://fresh.invalid/'));
  const editor = x.last('editor'), b = editor.draft;
  assert.notEqual(b.id, a.id); assert.deepEqual([b.raw,b.source,b.title,b.tags,b.thoughts], ['fresh body','https://fresh.invalid/','','','']);
  const editorWire = JSON.stringify(editor); assert.doesNotMatch(editor.message, /仅存本地/);
  for (const secret of [a.id,a.raw,a.source,a.thoughts,a.title,a.tags]) assert.ok(!editorWire.includes(secret));
  x.msg(action(b,'patch',{thoughts:'fresh remark'})); x.state.command('settings'); x.last('settings');
  x.msg({t:'open',origin:'return',raw:''}); assert.deepEqual(x.last('editor').draft,{...b,thoughts:'fresh remark'});
  x.msg(action(b,'save',{thoughts:'fresh remark'})); x.last('saved');
  const dir = path.join(x.vault,inbox), {name,text:md} = savedDraft(dir,b);
  assertInbox(dir,name); assert.ok(md.includes('fresh body')); assert.ok(md.includes('fresh remark'));
  for (const secret of [a.id,a.raw,a.source,a.thoughts,a.title,a.tags]) assert.ok(!md.includes(secret));
  x.state.command('batch'); x.msg({t:'generate',ids:[b.id]}); await tick();
  assert.deepEqual(x.calls.map(({signal,...input})=>input),[{raw:b.raw,remark:'fresh remark'}]);
  x.state.dispose();
  const sent=[], calls=[]; const next=createState({home:x.home,platform:'win32',send:m=>sent.push(m),suggest:async input=>{calls.push(input);return ok;}});
  try {
    next.init(); next.onMessage(manual); const restored=sent.at(-1);
    assert.equal(restored.t,'editor'); assert.deepEqual(restored.draft,a); assert.match(restored.message,/仅存本地/);
    next.onMessage(action(a,'save')); assert.equal(sent.at(-1).t,'saved');
    next.command('batch'); next.onMessage({t:'generate',ids:[a.id]}); await tick();
    assert.deepEqual(calls,[{raw:a.raw,remark:''}]);
  } finally { next.dispose(); }
});

function seed(x, raw, created) {
  const d = { ...newDraft(raw), title: '私人标题', thoughts: '私人想法:'+raw, tags: '本地标签', source: '私密来源' };
  if (created) d.created = created;
  return { d, ...saveNote(x.cfg, d) };
}
test('batch open only lists metadata; Generate sends only selected raw and declared remarks; Publish explicitly adopts a successful subset', async t => {
  const x = fixture(t, { configured: true, suggest: ({raw}) => { if (raw === 'bad') throw Error('private provider diagnostics'); return { ...ok, unexpected: 'private provider key' }; } });
  const created = newDraft().created, dir = path.join(x.vault, inbox);
  const [a,b,c] = ['first secret raw','bad','not selected'].map(raw => seed(x, raw, created));
  const originals = [a,b,c].map((e,i) => {
    const note = savedDraft(dir, e.d, i+1); assert.equal(e.path, note.file); return note.text;
  });
  x.init(); x.state.command('batch'); const list = x.last('batch');
  assert.deepEqual(Object.keys(list).sort(), ['t','list','results','running','batchNotice','report'].sort());
  assert.equal(list.list.length, 3); assert.ok(list.list.every(it => Object.keys(it).sort().join() === 'created,id,title'));
  assert.deepEqual(x.calls, []); x.msg({ t: 'generate', ids: [a.id, b.id] });
  assert.equal(x.last('batch').running, true); await tick();
  const preview = x.last('batch'); assert.equal(preview.running, false); assert.equal(preview.results.length, 2);
  assert.deepEqual(x.calls.map(({signal,...payload})=>payload),[{raw:'first secret raw',remark:'私人想法:first secret raw'},{raw:'bad',remark:'私人想法:bad'}]);
  assert.deepEqual(preview.results[0].suggestion, ok); assert.ok(preview.results[1].error);
  const wire = JSON.stringify(preview); for (const secret of ['first secret raw', '私人想法', 'private provider', 'not selected', 'digest']) assert.ok(!wire.includes(secret));
  const names = [a,b,c].map(e => path.basename(e.path)); assertInbox(dir, ...names);
  x.msg({ t: 'publish', ids: [a.id, b.id] }); x.last('error'); assertInbox(dir, ...names);
  x.msg({ t: 'publish', ids: [a.id] }); const report = x.last('batch').report;
  const source = path.basename(a.path), reportText = read(report);
  assert.ok(reportText.includes(`来源笔记：[${path.basename(source,'.md')}](./${encodeURIComponent(source)})\n笔记 ID：\`${a.id}\``));
  assert.ok(!reportText.includes('first secret raw'));
  assert.deepEqual([a,b,c].map(e => read(e.path)), originals);
  x.msg({ t: 'publish', ids: [a.id] }); x.last('error'); assert.equal(path.dirname(report),dir); assertInbox(dir, ...names, path.basename(report));
  x.msg({ t: 'hide' }); x.state.command('batch'); const reopened = x.last('batch');
  assert.equal(reopened.report, ''); assert.deepEqual(reopened.results, []); assert.equal(reopened.batchNotice, '');
  x.msg({ t: 'publish', ids: [a.id] }); x.last('error'); assert.equal(path.dirname(report),dir); assertInbox(dir, ...names, path.basename(report));
});

test('off means no list, model or publish, even with forged frames; capture and settings are independent', async t => {
  const configs = {batchAiEnabled:false,batchCandidateLimit:1};
  const x=fixture(t,{configured:true,getBatchOptions:()=>({...configs})}), a=seed(x,'seed'), before=read(x.settings);
  x.init(); x.state.command('batch'); assert.match(x.last('batch').batchNotice,/关闭/); assert.deepEqual(x.last('batch').list,[]);
  for(const t of ['generate','publish']) { x.msg({t,ids:[a.id]}); assert.match(x.last('batch').batchNotice,/关闭/); }
  x.msg(manual); const d=x.last('editor').draft; x.msg(action(d,'save',{raw:'offline manual'})); x.last('saved');
  x.state.command('settings'); x.last('settings'); await tick(); assert.equal(read(x.settings),before); assert.deepEqual(x.calls,[]);
});

test('live config invalidates stale choices, aborts in-flight work; narrowed list is the authorization set', async t => {
  let config={batchAiEnabled:true,batchCandidateLimit:2}, finish;
  const x=fixture(t,{configured:true,getBatchOptions:()=>config,suggest:()=>new Promise(resolve=>{finish=resolve;})});
  const ids=['a','b','c'].map(raw=>seed(x,raw).id).sort().reverse(); x.init(); x.state.command('batch');
  assert.deepEqual(x.last('batch').list.map(n=>n.id),ids.slice(0,2)); assert.deepEqual(x.calls,[]);
  x.msg({t:'generate',ids:[ids[2]]}); await tick(); x.last('error'); assert.deepEqual(x.calls,[]);
  x.msg({t:'generate',ids:ids.slice(0,2)}); assert.equal(x.calls.length,1);
  config={batchAiEnabled:false,batchCandidateLimit:1}; x.state.configChanged(); assert.equal(x.calls[0].signal.aborted,true);
  assert.equal(x.last('batch').running,false); assert.deepEqual(x.last('batch').list,[]);
  finish(ok); await tick(); assert.deepEqual(x.last('batch').results,[]); assert.equal(x.calls.length,1);
  config={batchAiEnabled:true,batchCandidateLimit:1}; x.state.configChanged(); assert.deepEqual(x.last('batch').list,[]);
  x.msg({t:'generate',ids:[ids[0]]}); await tick(); x.last('error'); assert.equal(x.calls.length,1);
  x.msg({t:'batch'}); assert.deepEqual(x.last('batch').list.map(n=>n.id),ids.slice(0,1));
  // An arriving native frame must consult live settings even before the host reload event.
  config={batchAiEnabled:false,batchCandidateLimit:1}; x.msg({t:'generate',ids:[ids[0]]});
  assert.match(x.last('batch').batchNotice,/关闭/); assert.equal(x.calls.length,1);
});

test('Generate requires the listed identity (including title beyond displayed prefix); unchanged metadata authorizes latest capture with empty optional remark', async t => {
  const x = fixture(t, { configured: true });
  const long = '题'.repeat(201), a = saveNote(x.cfg, { ...newDraft('摘录一'), title: long + '甲' });
  x.init(); x.msg({t:'batch'}); const row = x.last('batch').list[0];
  assert.equal(row.title.length, 200); assert.ok(row.title.endsWith('…'));
  const change = (from,to) => { const text = read(a.path); assert.ok(text.includes(from)); fs.writeFileSync(a.path, text.replaceAll(from,to)); };
  change(long+'甲', long+'乙'); x.msg({t:'generate',ids:[a.id]}); await tick();
  assert.deepEqual(x.calls, []); assert.match(x.last('batch').results[0].error, /标题或创建时间已改变/);
  x.msg({t:'batch'}); assert.equal(x.last('batch').list[0].title, row.title); assert.deepEqual(x.last('batch').results, []);
  change('摘录一','仅发送新摘录'); x.msg({t:'generate',ids:[a.id]}); await tick();
  assert.deepEqual(x.calls.map(({signal,...payload})=>payload), [{raw:'仅发送新摘录',remark:''}]); assert.deepEqual(x.last('batch').results[0].suggestion,ok);
  x.msg({t:'publish',ids:[a.id]}); assert.ok(x.last('batch').report);
});

test('batch cancellation/disposal is synchronous during an in-flight model call; late outputs never reopen UI or publish', async t => {
  const finish = [], x = fixture(t, { configured: true, suggest: () => new Promise(resolve => finish.push(resolve)) });
  const a = seed(x, 'aaa'), b = seed(x, 'bbb'); x.init(); x.msg({ t: 'batch' });
  const generate = { t: 'generate', ids: [a.id, b.id] };
  x.msg(generate); assert.equal(x.calls.length, 1); assert.equal(x.last('batch').running, true);
  x.msg({ t: 'stop' }); assert.equal(x.calls[0].signal.aborted, true); assert.equal(x.last('batch').running, false);
  finish[0](ok); await tick(); assert.equal(x.last('batch').results.length, 0);
  x.msg(generate); x.msg({ t: 'hide' }); assert.equal(x.calls[1].signal.aborted, true); x.last('hide');
  finish[1](ok); await tick(); x.last('hide');
  x.msg({ t: 'batch' }); x.msg(generate); x.state.dispose(); const count = x.sent.length;
  assert.equal(x.calls[2].signal.aborted, true); finish[2](ok); await tick();
  assert.equal(x.sent.length, count); assert.deepEqual(x.calls.map(c => c.raw), ['aaa', 'aaa', 'aaa']);
  assertInbox(path.join(x.vault, inbox), path.basename(a.path), path.basename(b.path));
});

test('missing model stops the rest; stale source blocks publish; both failures leave original notes alone', async t => {
  let available = false;
  const x = fixture(t, { configured: true, suggest: () => { if (!available) throw Object.assign(Error('secret'), { code:'NO_MODEL' }); return ok; } });
  const a = seed(x, 'one'), b = seed(x, 'two'); x.init(); x.msg({ t:'batch' });
  x.msg({ t:'generate', ids:[a.id, b.id] }); await tick(); const fail = x.last('batch');
  assert.equal(x.calls.length, 1); assert.equal(fail.results.length, 1); assert.match(fail.results[0].error, /模型/);
  available = true; x.msg({ t:'generate', ids:[a.id] }); await tick();
  fs.appendFileSync(a.path, '\nuser edit\n'); x.msg({ t:'publish', ids:[a.id] }); assert.match(x.last('error').message, /来源笔记已改变/);
  assert.ok(read(a.path).endsWith('user edit\n')); assertInbox(path.dirname(a.path), path.basename(a.path), path.basename(b.path));
  x.msg(manual); const d = x.last('editor').draft; x.msg(action(d,'save',{raw:'still works'})); x.last('saved');
  assert.equal(x.calls.length, 2);
});
