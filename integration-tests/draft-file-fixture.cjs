'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// For synthetic, newly published notes only. Don't search a vault or accept an ID
// found in a title, body, attachment name, etc. Check the independent expected path
// AND the writer's canonical first frontmatter property before inspecting contents.
function savedDraft(dir, draft, ordinal = 1) {
  const parts = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.exec(draft.created);
  assert.ok(parts, 'expected a zoned fixture creation time');
  assert.ok(Number.isSafeInteger(ordinal) && ordinal > 0);
  assert.match(draft.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
  const [, date, hour, min, sec] = parts;
  const name = `${date} ${hour}：${min}：${sec} 随手记-草稿${ordinal === 1 ? '' : '-' + ordinal}.md`;
  const file = path.join(dir, name);
  const st = fs.lstatSync(file);
  assert.ok(st.isFile() && st.nlink === 1, 'expected an ordinary fixture note');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(`---\nid: "${draft.id}"\n`), 'wrong leading draft ID');
  const index = path.join(dir, '.suishouji-names');
  assert.ok(fs.lstatSync(index).isDirectory(), 'expected an ordinary name index');
  const records = [[draft.id + '.name', name], [draft.id + '.done', '1'], [name.slice(0, -3) + '.owner', draft.id]].map(([leaf, value]) => {
    const p = path.join(index, leaf), st = fs.lstatSync(p);
    assert.ok(st.isFile() && st.nlink === 1, 'expected an ordinary index record');
    assert.equal(fs.readFileSync(p, 'utf8'), value);
    return p;
  });
  return { file, name, text, records };
}

// Exact immediate children: the single metadata directory is required, not a note.
function assertInbox(dir, ...names) {
  assert.ok(fs.lstatSync(path.join(dir, '.suishouji-names')).isDirectory());
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.suishouji-names', ...names].sort());
}

module.exports = { savedDraft, assertInbox };
