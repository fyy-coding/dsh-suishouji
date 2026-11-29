'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createState } = require('../integrated/lib/state.cjs');
const win = { skip: process.platform !== 'win32' };
const denied = code => Object.assign(new Error('synthetic sharing error'), { code });

// Exercise the shipped API, with no real clipboard, profile or vault. Substitute only
// the atomic rename call for this temp draft. The real target/source checks still run.
function setup(t, fault) {
  const parent = fs.realpathSync.native(os.tmpdir()), home = fs.mkdtempSync(path.join(parent, 'ssj-rename-'));
  assert.equal(path.dirname(home), parent); assert.match(path.basename(home), /^ssj-rename-[\w-]+$/u);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, 'draft.json'), sent = [];
  const state = createState({ home, platform: 'win32', send: e => sent.push(e) });
  state.init(); state.onMessage({ t: 'key', key: 'Ctrl+Alt+N', ok: true });
  const msg = e => state.onMessage(e), last = () => sent.at(-1);
  msg({ t: 'open', origin: 'clipboard', raw: 'synthetic origin' });
  assert.equal(last().t, 'editor'); const d = last().draft;
  const original = fs.readFileSync(target, 'utf8'), rename = fs.renameSync;
  msg({ ...d, t: 'patch', thoughts: 'new unsaved input' });
  let n = 0, firstStage;
  const hook = t.mock.method(fs, 'renameSync', (stage, file) => {
    // Esc may commit again to promote the active capture. Count only the first transaction.
    if (file === target && stage === (firstStage ??= stage)) { assert.equal(path.dirname(stage), home); fault(++n, stage, target, rename); }
    return rename(stage, file);
  });
  const hide = () => { msg({ t: 'hide' }); return last().t; };
  return { state, home, target, original, hide, count: () => n, restore: () => hook.mock.restore() };
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) test('Windows JSON rename revalidates and recovers after one '+code, win, t => {
  const x = setup(t, n => { if (n === 1) throw denied(code); });
  assert.equal(x.hide(), 'hide'); assert.equal(x.count(), 2);
  assert.equal(JSON.parse(fs.readFileSync(x.target, 'utf8')).draft.thoughts, 'new unsaved input'); x.state.dispose();
});

test('Windows JSON rename budget ends on persistent denial; original intact, dirty input can be retried', win, t => {
  const x = setup(t, () => { throw denied('EPERM'); });
  assert.equal(x.hide(), 'error'); assert.equal(x.count(), 4); assert.equal(fs.readFileSync(x.target, 'utf8'), x.original);
  assert.deepEqual(fs.readdirSync(x.home), ['draft.json']);
  x.restore(); assert.equal(x.hide(), 'hide'); assert.equal(JSON.parse(fs.readFileSync(x.target, 'utf8')).draft.thoughts, 'new unsaved input'); x.state.dispose();
});

for (const change of ['target', 'stage', 'stage contents']) test('Windows rename retry refuses changed '+change+' without deleting it', win, t => {
  let foreign;
  const x = setup(t, (n, stage, target, rename) => {
    assert.equal(n, 1); foreign = change === 'target' ? target : stage;
    if (change !== 'stage contents') rename(foreign, foreign+'.old');
    fs.writeFileSync(foreign, 'synthetic external content'); throw denied('EBUSY');
  });
  assert.equal(x.hide(), 'error'); assert.equal(x.count(), 1); assert.equal(fs.readFileSync(foreign, 'utf8'), 'synthetic external content');
  assert.equal(fs.readFileSync(change === 'target' ? x.target+'.old' : x.target, 'utf8'), x.original);
  x.restore(); if (change === 'target') assert.throws(() => x.state.dispose(), /草稿/); else x.state.dispose();
});

test('Windows non-sharing rename failures do not retry or unlink destination', win, t => {
  const x = setup(t, () => { throw denied('ENOSPC'); });
  assert.equal(x.hide(), 'error'); assert.equal(x.count(), 1); assert.equal(fs.readFileSync(x.target, 'utf8'), x.original);
  x.restore(); x.state.dispose();
});
