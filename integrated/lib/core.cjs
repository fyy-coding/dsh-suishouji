'use strict';

// Portions ported from coccor/FastCapture, commit b0683e179d2367272e9dfbae955f85dc3ea4af7c:
// src/notebook/title.rs (itself copied from FastPad), src/capture/{raw,ulid}.rs.
// Copyright (c) 2026 Cocioaba Cornel. MIT; full permission notice in ../LICENSE.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { validateImagePng } = require('./image.cjs');
const { datedNoteName, isDatedNoteName } = require('./note-names.cjs');
const ATTACHMENTS = '_attachments';

const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const trimRust = s => s.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

// title.rs::clean_stem -> string | null. Do not substitute JS trim/isASCII for Rust char rules.
function cleanStem(name) {
  const cleaned = name.replace(/[<>:"/\\|?*]|\p{Cc}/gu, '');
  const trimmed = trimRust(trimRust(cleaned).replace(/[. …]+$/u, ''));
  if (!trimmed) return null;
  const device = trimmed.split('.', 1)[0].replace(/\p{White_Space}+$/u, '');
  return RESERVED.test(device) ? device + '_' + trimmed.slice(device.length) : trimmed;
}

// raw.rs::first_words, adapted for a Chinese display title (<= 40 Unicode code points).
function firstWords(text) {
  const line = text.split(/\r?\n/u).map(trimRust).find(Boolean);
  if (!line) return '';
  const words = line.split(/\p{White_Space}+/u, 5).join(' ');
  return cleanStem(Array.from(cleanStem(words) || '').slice(0, 40).join('')) || '';
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RANDOM_MASK = (1n << 80n) - 1n;
let last = null;
// ulid.rs::next, encode, new: native BigInt preserves all 128 bits. No Date.now-only ids.
function next(lastPair, now, random) {
  if (lastPair && now <= lastPair[0]) {
    return lastPair[1] === RANDOM_MASK ? [lastPair[0] + 1n, 0n] : [lastPair[0], lastPair[1] + 1n];
  }
  return [now, random() & RANDOM_MASK];
}
function encode(millis, random) {
  const value = ((millis & ((1n << 48n) - 1n)) << 80n) | (random & RANDOM_MASK);
  let id = '';
  for (let i = 25n; i >= 0n; i--) id += ALPHABET[Number((value >> (i * 5n)) & 31n)];
  return id;
}
function newId(millis) {
  last = next(last, BigInt(Math.max(0, millis)), () => BigInt('0x' + randomBytes(10).toString('hex')));
  return encode(...last);
}
function localISO(date) {
  const offset = -date.getTimezoneOffset();
  const pad = n => String(n).padStart(2, '0');
  return new Date(date.getTime() + offset * 60000).toISOString().slice(0, -1) +
    `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}
function text(value, label) {
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) throw new TypeError(`${label} 必须是有效的 Unicode 文本。`);
  return value;
}
function newDraft(raw = '', origin = 'manual') {
  text(raw, '摘录'); text(origin, '采集方式');
  const now = new Date();
  return { id: newId(now.getTime()), created: localISO(now), title: firstWords(raw), raw, thoughts: '', tags: '', source: '', origin };
}

// Location checks use local paths only. Reject Windows aliases even when configuring on a Mac.
const WINDOWS_DEVICE = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/i;
function checkSegment(part) {
  if (!part || part === '.' || part === '..' || /[<>:"/\\|?*]|\p{Cc}/u.test(part) || /[. ]$/u.test(part) ||
      WINDOWS_DEVICE.test(part.split('.', 1)[0].trimEnd())) throw new Error(`无效的目录名称：${part}`);
}
function maybeStat(file) {
  try { return fs.lstatSync(file, { bigint: true }); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function requirePlainDir(file) {
  const st = fs.lstatSync(file);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`不可使用符号链接、联接点或非目录：${file}`);
}
function isRemoteOrDevice(p) { return /^[\\/]{2}/u.test(p); }
function syncDirectory(dir) {
  // Node cannot flush a Windows directory handle. File data is flushed on every platform;
  // crash atomicity is not a guarantee against all disk/controller/volume power-loss policies.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function locate({ vault, inbox }, create) {
  text(vault, '笔记库'); text(inbox, '收件箱');
  if (!path.isAbsolute(vault) || isRemoteOrDevice(vault) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(vault))) {
    throw new Error('请选择现有笔记库的本地绝对路径。');
  }
  const root = path.parse(vault).root;
  for (const p of vault.slice(root.length).split(/[\\/]/u).filter(Boolean)) checkSegment(p);
  const parts = inbox.split(/[\\/]/u);
  for (const part of parts) checkSegment(part); // also rejects absolute, drive-relative, ADS & traversal
  requirePlainDir(path.resolve(vault)); // Strip a trailing slash before lstat; never follow a vault junction.
  // Never create the vault. Canonicalize ancestors (e.g. /var on macOS).
  const base = fs.realpathSync.native(vault);
  if (isRemoteOrDevice(base)) throw new Error('不支持网络或设备路径。');
  let dir = base;
  for (const part of parts) {
    const parent = dir;
    dir = path.join(parent, part);
    if (!maybeStat(dir)) {
      if (!create) continue;
      // Deliberately not recursive: a disappeared vault must never be silently recreated.
      try { fs.mkdirSync(dir, { mode: 0o700 }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
      syncDirectory(parent);
    }
    requirePlainDir(dir);
    if (path.relative(dir, fs.realpathSync.native(dir)) !== '') throw new Error(`收件箱路径已被重定向：${dir}`);
  }
  return { vault: base, inbox: parts.join(path.sep), directory: dir };
}
function validateLocation(location) { return locate(location, false); }

function yamlString(s) {
  // JSON strings are YAML double-quoted scalars. Additionally escape YAML line breaks/control chars.
  return JSON.stringify(s).replace(/[\u007F-\u009F\u2028\u2029\uFEFF\uFFFE\uFFFF]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
function heading(s) {
  // Untrusted titles cannot inject HTML, Markdown embeds, wikilinks or new block lines.
  return s.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[!-/:-@\[-`{-~]/gu, c => `&#${c.charCodeAt(0)};`);
}
// The generator and reader share these literals. V2 puts an optional remark BEFORE the
// required raw section: editor text appended to a remark-less note can never supply a remark.
const FORMAT_V2 = 'capture_format: 2', REMARK_PREFIX = '备注：', CAPTURE_END = '<!-- ssj-capture-end -->';
function fenceWidth(s) {
  let width = 3;
  for (const run of s.matchAll(/`+/gu)) width = Math.max(width, run[0].length + 1);
  return width;
}
function fenced(s) {
  const fence = '`'.repeat(fenceWidth(s));
  // Always add a structural LF, never trim/normalise any part of the original text.
  return `${fence}text\n${s}\n${fence}\n`;
}
function render(d, suggestion, legacy = false, image = null) {
  for (const key of ['id','created','title','raw','thoughts','tags','source','origin']) text(d[key], key);
  if (d.id.length !== 26 || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(d.id)) throw new Error('无效的草稿 ID。');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(d.created) || !Number.isFinite(Date.parse(d.created))) {
    throw new Error('创建时间必须是带时区的 ISO 8601 时间。');
  }
  if (!image && !d.raw.trim() && !d.thoughts.trim()) throw new Error('请先填写摘录或备注。');
  const title = d.title.trim() || firstWords(d.raw) || firstWords(d.thoughts) || (image ? '图片摘录' : '随手记');
  const tags = [...new Set(d.tags.split(/[,，\s]+/u).filter(Boolean))];
  const lines = ['---', `id: ${yamlString(d.id)}`, `title: ${yamlString(title)}`, `created: ${yamlString(d.created)}`,
    `source: ${yamlString(d.source)}`, `origin: ${yamlString(d.origin)}`, `tags: [${tags.map(yamlString).join(', ')}]`];
  if (!legacy) lines.push(FORMAT_V2);
  lines.push('---', '', `# ${heading(title)}`, '');
  if (!legacy && d.thoughts.trim()) lines.push(fenced(REMARK_PREFIX + d.thoughts));
  lines.push('## 原始摘录', '', fenced(d.raw));
  if (legacy) lines.push('## 我的想法', '', fenced(d.thoughts));
  let markdown = lines.join('\n') + (legacy ? '' : CAPTURE_END + '\n');
  // Keep the embed outside the sendable capture. This fixed relative URL resolves against
  // the note itself (never the vault's ambiguous basename search); no user path/alt text.
  if (image) markdown += `\n![图片摘录](./${ATTACHMENTS}/${imageName(d.id, image)})\n`;
  if (suggestion !== null) {
    if (!suggestion || typeof suggestion !== 'object' || !Array.isArray(suggestion.tags)) throw new TypeError('AI 建议格式错误。');
    const t = text(suggestion.title, '建议标题'), summary = text(suggestion.summary, '建议摘要');
    const aiTags = suggestion.tags.map(tag => text(tag, '建议标签'));
    markdown += ['','## AI 建议（已确认）', '', '### 建议标题', '', fenced(t), '### 建议摘要', '', fenced(summary),
      '### 建议标签', '', fenced(aiTags.join('，'))].join('\n');
  }
  return Buffer.from(markdown, 'utf8');
}

// Only a fully written, fsynced, closed file can be published. No copy fallback and no writes
// through a link to a published inode, even to tidy up a temp left after process death.
const sameFile = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const sameData = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
const changedPath = () => new Error('保存期间目录或文件已被替换，已停止写入。');
// Re-check identities, not just path strings. A writer may change the inbox or the
// attachment directory while an 8 MiB image is staged. Never sweep other temp files.
function guardDir(dir) {
  const before = fs.lstatSync(dir, { bigint: true }), canonical = fs.realpathSync.native(dir);
  if (!before.isDirectory()) throw changedPath();
  return () => {
    if (!sameFile(before, maybeStat(dir)) || fs.realpathSync.native(dir) !== canonical) throw changedPath();
  };
}
function staged(dir, bytes, commit, checkDir = guardDir(dir)) {
  checkDir();
  const tmp = path.join(dir, `.suishouji-${randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  const mine = fs.fstatSync(fd, { bigint: true });
  let written;
  function checkTmp() {
    checkDir();
    const st = maybeStat(tmp);
    if (!sameData(written, st) || written.ctimeNs !== st.ctimeNs || st.nlink !== 1n) throw changedPath();
  }
  try {
    try {
      fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);
      written = fs.fstatSync(fd, { bigint: true });
      if (written.size !== BigInt(bytes.length)) throw changedPath();
    } finally { fs.closeSync(fd); }
    checkTmp();
    return commit(tmp, checkTmp);
  } finally {
    // If a parent or the temp name has been replaced, leave everything there intact.
    // Even an abandoned staging inode is harmless and never a new capture/attachment.
    checkDir();
    const left = maybeStat(tmp);
    if (sameFile(mine, left) && (!written || sameData(written, left))) fs.unlinkSync(tmp);
  }
}
function atomicJSON(file, obj) {
  const json = JSON.stringify(obj, null, 2);
  if (json === undefined) throw new TypeError('无法序列化 JSON。');
  const dir = path.dirname(file);
  requirePlainDir(dir);
  const old = maybeStat(file);
  if (old && !old.isFile()) throw new Error('草稿/配置目标不是常规文件。');
  staged(dir, Buffer.from(json + '\n', 'utf8'), tmp => {
    fs.renameSync(tmp, file); // An atomic replacement is intended ONLY for private JSON state.
    syncDirectory(dir);
  });
}

function conflict(file) {
  return Object.assign(new Error(`同一 ID 的笔记已存在，但与本草稿不一致；没有覆盖文件，请保留草稿并核对：${file}`),
    { code: 'EIDCONFLICT', path: file });
}
function readPlain(file, fn) {
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile()) throw conflict(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const after = fs.fstatSync(fd, { bigint: true });
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) throw conflict(file);
    return fn(fd, after.size, after);
  } finally { fs.closeSync(fd); }
}
function equalBytes(fd, size, expected) {
  if (size !== BigInt(expected.length)) return false;
  const buf = Buffer.allocUnsafe(Math.min(65536, expected.length));
  for (let pos = 0; pos < expected.length;) {
    const n = fs.readSync(fd, buf, 0, Math.min(expected.length - pos, buf.length), pos);
    if (!n || !buf.subarray(0, n).equals(expected.subarray(pos, pos + n))) return false;
    pos += n;
  }
  return true;
}
function existing(file, id, bytes, legacyBytes) {
  // Compare without trusting an embedded checksum or loading an unbounded file into memory.
  // After upgrading, a recovered draft might already have been published by the old writer.
  // Its exact historical representation is ONLY a comparison candidate, never written back.
  const matches = readPlain(file, (fd, size, st) => (equalBytes(fd, size, bytes) ||
    (legacyBytes && equalBytes(fd, size, legacyBytes()))) && sameData(st, maybeStat(file)));
  if (!matches) throw conflict(file);
  syncDirectory(path.dirname(file));
  return { path: file, id, existing: true };
}
// In the uncommon case an editor renamed the file, its leading frontmatter still identifies it.
// Never recurse outside the inbox, follow links, or read entire unrelated notes.
function renamedIn(dir, id) {
  let found;
  const marker = new RegExp(`^id:[ \\t]*(?:"${id}"|'${id}'|${id})[ \\t]*(?:#.*)?$`, 'm');
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!item.isFile() || !/\.md$/i.test(item.name)) continue;
    const file = path.join(dir, item.name);
    try {
      const identified = readPlain(file, (fd, size, st) => {
        if (!ownedLinks(file, st)) return false;
        const buf = Buffer.allocUnsafe(4096);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        const head = buf.toString('utf8', 0, n).replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
        if (!head.startsWith('---\n')) return false;
        // Only complete lines inside the first YAML header. Our ID is its first property.
        const end = head.indexOf('\n---\n', 3);
        return marker.test(head.slice(4, end < 0 ? head.lastIndexOf('\n') : end));
      });
      if (identified) { if (found) throw conflict(file); found = file; }
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return found;
}
const imageName = (id, image) => `${id}-${image.digest}.png`;
// Allow the second name left by a process dying between link and cleanup; never unlink it.
// Reject other hard links even when an external file happens to contain the same bytes.
function ownedLinks(file, st) {
  if (st.nlink === 1n) return true;
  if (st.nlink !== 2n) return false;
  const dir = path.dirname(file), d = fs.opendirSync(dir);
  try {
    for (let ent; (ent = d.readSync());) {
      if (/^\.suishouji-[a-f0-9-]{36}\.tmp$/u.test(ent.name) && sameFile(st, maybeStat(path.join(dir, ent.name)))) return true;
    }
  } finally { d.closeSync(); }
  const now = maybeStat(file); // another publisher may just have removed its own staging link
  return sameFile(st, now) && now.nlink === 1n;
}
function publishAttachment(directory, checkInbox, id, image) {
  checkInbox();
  const dir = path.join(directory, ATTACHMENTS), file = path.join(dir, imageName(id, image));
  if (!maybeStat(dir)) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const checkIdentity = guardDir(dir);
  function checkDir() {
    checkInbox(); checkIdentity();
    if (path.relative(dir, fs.realpathSync.native(dir)) !== '') throw changedPath();
  }
  checkDir(); syncDirectory(directory);
  let lastOK;
  function verify() {
    checkDir();
    const st = maybeStat(file);
    if (!st?.isFile()) throw conflict(file);
    if (sameData(lastOK, st) && lastOK.ctimeNs === st.ctimeNs && lastOK.nlink === st.nlink) return;
    const match = readPlain(file, (fd, size, opened) => {
      if (!sameData(st, opened) || !ownedLinks(file, opened) || !equalBytes(fd, size, image.bytes)) return false;
      const now = maybeStat(file);
      if (!sameData(opened, now) || (opened.ctimeNs !== now.ctimeNs && !(opened.nlink === 2n && now.nlink === 1n)) || !ownedLinks(file, now)) return false;
      return now;
    });
    checkDir();
    if (!match) throw conflict(file);
    lastOK = match;
  }
  if (!maybeStat(file)) staged(dir, image.bytes, (tmp, checkTmp) => {
    checkTmp();
    try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }, checkDir);
  verify(); syncDirectory(dir); // durable PNG before even staging its referring Markdown
  return verify;
}
// Immutable, content-free records, local to this inbox. An owner chooses a slot across
// different IDs; the reverse pin chooses ONE slot across concurrent saves of the same ID
// (even if their created fields differ). Both are durable BEFORE any note is linked.
// A done record prevents resurrecting a removed/moved publication. No locks to steal,
// no shared JSON read/modify/write, no metadata path ever opened for writing in place.
function nameIndex(directory, checkInbox, create) {
  const dir = path.join(directory, '.suishouji-names');
  checkInbox();
  if (!maybeStat(dir)) {
    if (!create) return null;
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const checkIdentity = guardDir(dir);
  function check() {
    checkInbox(); checkIdentity();
    if (path.relative(dir, fs.realpathSync.native(dir)) !== '') throw changedPath();
  }
  check();
  if (create) syncDirectory(directory);
  const owner = s => s.length === 26 && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(s);
  function get(key, valid) {
    check(); const file = path.join(dir, key);
    if (!maybeStat(file)) return null;
    const value = readPlain(file, (fd, size, st) => {
      if (size > 160n || !ownedLinks(file, st)) throw conflict(file);
      const buf = Buffer.alloc(Number(size));
      if (fs.readSync(fd, buf, 0, buf.length, 0) !== buf.length || !sameData(st, maybeStat(file))) throw conflict(file);
      return buf.toString('utf8');
    });
    check(); if (!valid(value)) throw conflict(file);
    return value;
  }
  function claim(key, value, valid) {
    const prior = get(key, valid);
    if (prior !== null) return prior;
    staged(dir, Buffer.from(value), (tmp, checkTmp) => {
      checkTmp();
      try { fs.linkSync(tmp, path.join(dir, key)); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }, check);
    syncDirectory(dir);
    const actual = get(key, valid); if (actual === null) throw changedPath();
    return actual;
  }
  const pin = id => get(id + '.name', isDatedNoteName);
  const done = id => get(id + '.done', s => s === '1') !== null;
  const markDone = id => claim(id + '.done', '1', s => s === '1');
  const slot = name => name.slice(0, -3) + '.owner';
  function reserve(id, created) {
    let name = pin(id);
    if (!name && done(id) && !(name = pin(id))) throw changedPath();
    for (let n = 1; !name; n++) {
      const candidate = datedNoteName(created, n), key = slot(candidate);
      let current = get(key, owner);
      // An external note, directory or junction occupies the leaf, not our namespace.
      // Never open it as a collision test. Only a pre-existing ID claim can adopt it.
      if (current === null) {
        if (maybeStat(path.join(directory, candidate))) continue;
        current = claim(key, id, owner);
      }
      if (current === id) name = claim(id + '.name', candidate, isDatedNoteName);
    }
    function verify() {
      if (pin(id) !== name || get(slot(name), owner) !== id) throw changedPath();
    }
    const file = path.join(directory, name);
    if (name.replace(/-\d+(?=\.md$)/u, '') !== datedNoteName(created)) throw conflict(file);
    verify(); syncDirectory(dir); // a reader of another publisher's claim can help flush it
    return { file, verify };
  }
  return { reserve, pin, done, markDone };
}
function publishNote(location, draft, suggestion, legacy) {
  const hasImage = Object.hasOwn(draft, 'imagePng');
  if (hasImage && legacy) throw new Error('旧格式草稿不支持图片。');
  const image = hasImage ? validateImagePng(draft.imagePng) : null;
  const bytes = render(draft, suggestion, legacy, image), id = draft.id;
  const { directory } = locate(location, true), checkIdentity = guardDir(directory);
  function checkInbox() {
    if (validateLocation(location).directory !== directory) throw changedPath();
    checkIdentity();
  }
  const legacyPath = path.join(directory, id + '.md');
  const findPublished = () => maybeStat(legacyPath) ? legacyPath : renamedIn(directory, id);
  const retry = target => {
    checkInbox();
    if (!ownedLinks(target, fs.lstatSync(target, { bigint: true }))) throw conflict(target);
    return existing(target, id, bytes, legacy || image ? null : () => render(draft, suggestion, true));
  };
  function restore(target) {
    const prior = retry(target); // never create an attachment on behalf of an edited note
    if (!image) return prior;
    publishAttachment(directory, checkInbox, id, image);
    return retry(target);
  }
  const found = findPublished();
  if (found) {
    const result = restore(found);
    // Old-format/renamed notes need no migration or private copy. Complete an interrupted
    // new-format publication only if this writer already has a durable pin for the ID.
    const index = nameIndex(directory, checkInbox, false);
    if (index?.pin(id)) index.markDone(id);
    return result;
  }
  const index = nameIndex(directory, checkInbox, true);
  const { file, verify } = index.reserve(id, draft.created);
  function current() {
    // Check done before the leaf, so a concurrent identical publication is never mistaken
    // for a missing file. Recover an editor rename by ID, not by guessing another suffix.
    const finished = index.done(id);
    if (maybeStat(file)) return file;
    if (finished) { const moved = findPublished(); if (moved) return moved; throw conflict(file); }
    return null;
  }
  const prior = current();
  if (prior) { const result = restore(prior); index.markDone(id); return result; }
  const verifyImage = image ? publishAttachment(directory, checkInbox, id, image) : null;
  const result = staged(directory, bytes, (tmp, checkTmp) => {
    verify();
    if (verifyImage) verifyImage();
    const other = current(); if (other) return retry(other);
    checkTmp();
    try { fs.linkSync(tmp, file); }
    catch (e) { if (e.code === 'EEXIST') return retry(file); throw e; }
    syncDirectory(directory);
    return { path: file, id, existing: false };
  }, checkInbox);
  index.markDone(id); return result;
}

function saveNote(location, draft, suggestion = null) { return publishNote(location, draft, suggestion, false); }
// Only the host recovering a pre-v2 draft selects this entry. User/draft fields never select a format.
// Unedited legacy thoughts remain private even if that draft had not reached the filesystem yet.
function saveLegacyDraft(location, draft) { return publishNote(location, draft, null, true); }

module.exports = { newDraft, saveNote, saveLegacyDraft, validateLocation, atomicJSON,
  captureFormat: Object.freeze({ FORMAT_V2, REMARK_PREFIX, CAPTURE_END, fenceWidth, heading }),
  // Pure upstream parity functions; only the main process imports this module (not the renderer).
  cleanStem, next, encode };
