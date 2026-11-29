'use strict';

// Synchronous, local-only publication of ONE reviewed edit. Never update the capture,
// knowledge notes or an existing archive. Browser/AI strings are data, not Markdown or paths.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { validateLocation, captureFormat: { heading, fenceWidth } } = require('./core.cjs');
const { isDatedNoteName } = require('./note-names.cjs');
const { isSafeFolder, isSafeNote, verifyCatalogEntry, revalidateSource } = require('./range-read.cjs');

const FALLBACK = '随手记整理', INDEX = '.suishouji-archive', BODY_LIMIT = 256 * 1024;
const hash = b => createHash('sha256').update(b).digest('hex');
const fault = (code, message) => Object.assign(new Error(message), {code});
const bad = message => fault('EBADARCHIVE', message);
const changed = () => fault('ESTALE', '预览后的文件或目录已改变；没有替换文件，请重新载入。');
const conflict = () => fault('EIDCONFLICT', '归档位置或内容与同一来源的既有记录冲突，或文件已被编辑、移走或占用。没有覆盖文件。');
const same = (a,b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const sameData = (a,b) => same(a,b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
const stat = p => fs.lstatSync(p, {bigint:true});
function maybe(p) { try { return stat(p); } catch(e) { if(e.code === 'ENOENT') return null; throw e; } }
function syncDir(dir) {
  if (process.platform === 'win32') return; // Node cannot FlushFileBuffers a directory on Windows.
  const fd = fs.openSync(dir,'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function line(s, max, required, label) {
  if (typeof s !== 'string' || s.length > max*2 || [...s].length > max || (required && !s.trim()) ||
      /[\p{Cc}\u2028\u2029\uD800-\uDFFF]/u.test(s)) throw bad(`${label}必须是${max}个字符以内的单行文字。`);
  return s;
}
function snapshot(s) {
  if (!s || typeof s.id !== 'string' || s.id.length !== 26 || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(s.id) ||
    (!isDatedNoteName(s.file) && s.file !== `${s.id}.md`) || typeof s.digest !== 'string' || s.digest.length !== 64 ||
    !/^[a-f0-9]{64}$/u.test(s.digest) || typeof s.created !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(s.created) || !Number.isFinite(Date.parse(s.created))) {
    throw bad('无效的随手记来源快照。');
  }
}
function validateEdit(value, cfg, catalog) {
  if (!value || !Array.isArray(catalog?.folders) || !Array.isArray(catalog?.notes)) throw bad('缺少审核字段或本地清单。');
  const {title, body, project, folder} = value;
  line(title,120,true,'标题'); line(project,80,false,'项目');
  if (typeof body !== 'string' || body.length > BODY_LIMIT || Buffer.byteLength(body) > BODY_LIMIT ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(body)) throw bad('正文须为有效纯文本，最多 256 KiB。');
  if (!isSafeFolder(folder,cfg.inbox) || !(folder === '.' || folder === FALLBACK || catalog.folders.includes(folder))) throw bad('请选择清单中的本地目录。');
  if (!Array.isArray(value.tags) || value.tags.length > 10) throw bad('最多 10 个标签。');
  const tags = [...new Set(Array.from(value.tags, t => {
    line(t,40,true,'标签');
    if (!/^[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u.test(t) || /^\p{N}+$/u.test(t)) throw bad('标签不含 #、空格或特殊符号，且不能全是数字；可用 / 分层。');
    return t;
  }))];
  if (!Array.isArray(value.links) || value.links.length > 5) throw bad('最多关联 5 篇已有笔记。');
  const links = [...new Set(Array.from(value.links, p => {
    if (!isSafeNote(p,cfg.inbox) || !catalog.notes.includes(p)) throw bad('关联笔记必须是清单中的本地 Markdown 文件。');
    return p;
  }))];
  return {title,body,project,folder,tags,links};
}
function archiveLeaf(source, edit) {
  snapshot(source); line(edit?.title,120,true,'标题');
  const slug = Array.from(edit.title.replace(/[<>:"/\\|?*\[\]#^`%]/gu,' ').replace(/\s+/gu,' ').trim()).slice(0,32).join('').trim() || '笔记';
  return `${source.created.slice(0,10)} ${slug}-${source.id.slice(-10)}.md`;
}
// Only these generated relative Markdown targets are active. Encode path components, not
// separators; encodeURIComponent alone leaves parentheses unescaped in Markdown destinations.
function relativeLink(folder, target) {
  const rel = path.posix.relative(folder === '.' ? '' : folder, target);
  const encoded = rel.split('/').map(p => encodeURIComponent(p).replace(/[!'()*]/gu, c => '%'+c.charCodeAt(0).toString(16).toUpperCase())).join('/');
  return encoded.startsWith('../') ? encoded : './'+encoded;
}
function literal(s) { const f = '`'.repeat(fenceWidth(s)); return `${f}text\n${s}\n${f}`; }
function render(source, edit, inbox) {
  const {title,body,project,folder,tags,links} = edit;
  // Properties get no user Markdown strings (Obsidian can resolve links inside properties).
  // Tags are restricted Unicode words, JSON-quoted YAML scalars. The project and the entire
  // body are literal text: original code/HTML/newlines are visible, images/HTML/links inert.
  const lines = ['---','type: suishouji-archive-v1',`source_id: "${source.id}"`,`source_digest: "${source.digest}"`,
    `tags: [${tags.map(t=>JSON.stringify(t)).join(', ')}]`,'---','',`# ${heading(title)}`,''];
  if (project) lines.push('## 项目','',literal(project),'');
  lines.push('## 正文','',literal(body),'','## 来源','',`[来源笔记](${relativeLink(folder,`${inbox}/${source.file}`)})`);
  if (links.length) {
    lines.push('','## 关联笔记','');
    for (const p of links) lines.push(`- [${heading(p.slice(0,-3))}](${relativeLink(folder,p)})`);
  }
  return Buffer.from(lines.join('\n')+'\n','utf8');
}

// Pin every directory component (not just the last directory's canonical pathname).
// User-selected links/folders additionally have their catalog-time identity checked by the reader.
function guard(dir, parent = () => {}) {
  parent(); const before = stat(dir);
  function check() {
    parent(); const now = maybe(dir);
    if (!same(before,now) || !now.isDirectory() || path.relative(dir,fs.realpathSync.native(dir)) !== '') throw changed();
  }
  check(); return check;
}
function child(parent, checkParent, name, create) {
  const dir = path.join(parent,name);
  checkParent();
  if (create && !maybe(dir)) {
    try { fs.mkdirSync(dir,{mode:0o700}); } catch(e) { if(e.code !== 'EEXIST') throw e; }
    checkParent(); syncDir(parent);
  }
  return {dir, check:guard(dir,checkParent)};
}
function descend(root, parts) {
  return parts.reduce((parent,name) => child(parent.dir,parent.check,name,false),root);
}
const TMP = /^\.suishouji-archive-[a-f0-9-]{36}\.tmp$/u;
// Process death between link and unlink can leave two links to our inode. Accept only this
// exact sibling staging case, bounded without enumerating or reading unrelated Markdown.
function owned(file, s) {
  if (s.nlink === 1n) return true;
  if (s.nlink !== 2n) return false;
  const dir = path.dirname(file), d = fs.opendirSync(dir);
  try {
    for (let ent, n=0; n<8192 && (ent=d.readSync()); n++) {
      if (ent.isFile() && TMP.test(ent.name) && same(s,maybe(path.join(dir,ent.name)))) return true;
    }
  } finally { d.closeSync(); }
  const now = maybe(file); return sameData(s,now) && now.nlink === 1n;
}
// Absent, identical, or conflict. Never trust an in-file marker/digest and never allocate
// against the length of an unrelated file. Reading via the FD cannot follow a swapped leaf.
function matches(file, bytes, check) {
  check(); const s = maybe(file); if (!s) return false;
  if (!s.isFile() || s.size !== BigInt(bytes.length) || !owned(file,s) || path.relative(file,fs.realpathSync.native(file)) !== '') throw conflict();
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(file,flags);
  try {
    if (!sameData(s,fs.fstatSync(fd,{bigint:true}))) throw conflict();
    const buf = Buffer.alloc(Math.min(bytes.length,65536));
    for (let i=0; i<bytes.length;) {
      const n = fs.readSync(fd,buf,0,Math.min(buf.length,bytes.length-i),i);
      if (!n || !buf.subarray(0,n).equals(bytes.subarray(i,i+n))) throw conflict();
      i+=n;
    }
    const now = maybe(file);
    if (!sameData(s,now) || !owned(file,now)) throw conflict();
    check(); return true;
  } finally { fs.closeSync(fd); }
}
// Exclusive temp, private mode, write + fsync + close, then no-replace hard link. The check
// immediately before publication includes the selected catalog entries and the original leaf.
// No rename/copy fallback. A cleanup must NEVER unlink a detected replacement or sweep
// old temps. These are pathname/identity checks, not openat/linkat or a lock on other
// processes: use a trusted local vault, not a directory concurrently controlled by hostile
// processes. A crash may leave our own temp/receipt; retry rather than deleting it.
function stage(file,bytes,check,beforeLink) {
  const dir = path.dirname(file), tmp = path.join(dir,`.suishouji-archive-${randomUUID()}.tmp`);
  check(); const fd = fs.openSync(tmp,'wx',0o600); let mine, written;
  try {
    try {
      mine = fs.fstatSync(fd,{bigint:true}); check();
      if (!same(mine,maybe(tmp)) || mine.nlink !== 1n) throw changed();
      fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); written = fs.fstatSync(fd,{bigint:true});
    } finally { fs.closeSync(fd); }
    beforeLink(); check(); const st = maybe(tmp);
    if (!sameData(written,st) || st.size !== BigInt(bytes.length) || st.ctimeNs !== written.ctimeNs || st.nlink !== 1n) throw changed();
    try { fs.linkSync(tmp,file); }
    catch(e) { if(e.code !== 'EEXIST' || !matches(file,bytes,check)) throw e; return true; }
    check(); if (!sameData(st,maybe(file))) throw changed();
    syncDir(dir); return false;
  } finally {
    check(); const left = maybe(tmp);
    if (same(mine,left) && (!written || sameData(written,left))) fs.unlinkSync(tmp);
  }
}
function claim(file, bytes, check, beforeLink) {
  if (!matches(file,bytes,check)) stage(file,bytes,check,beforeLink);
  // Flush even when observing another writer's winning publication.
  syncDir(path.dirname(file)); if (!matches(file,bytes,check)) throw changed();
}

function archiveOne(cfg, source, value, catalog) {
  snapshot(source);
  const edit = validateEdit(value,cfg,catalog), {vault,inbox:localInbox} = validateLocation(cfg);
  const inbox = localInbox.split(path.sep).join('/');
  if (inbox.split('/').some(p=>p.startsWith('.'))) throw bad('不可使用隐藏收件箱。');
  const file = path.posix.join(edit.folder,archiveLeaf(source,edit)), bytes = render(source,edit,inbox);
  const root = {dir:vault, check:guard(vault,() => {
    if (path.relative(vault,fs.realpathSync.native(cfg.vault)) !== '' || !stat(path.resolve(cfg.vault)).isDirectory()) throw changed();
  })};
  function checkCatalog() {
    verifyCatalogEntry(cfg,catalog,edit.folder);
    for (const p of edit.links) verifyCatalogEntry(cfg,catalog,p,{note:true});
  }
  // No filesystem writes, including mkdir, until the inputs have passed initial validation.
  root.check(); checkCatalog(); revalidateSource(cfg,source);
  const captureDir = descend(root,inbox.split('/')), origin = path.join(captureDir.dir,source.file), original = stat(origin);
  const dir = edit.folder === FALLBACK ? child(vault,root.check,FALLBACK,true) :
    descend(root,edit.folder === '.' ? [] : edit.folder.split('/'));
  const target = path.join(dir.dir,path.posix.basename(file));
  const index = child(vault,root.check,INDEX,true), pin = path.join(index.dir,source.id+'.pin'), done = path.join(index.dir,source.id+'.done');
  // Immutable, content-free ID receipts span all folders/sessions. The pin binds only the
  // destination. A fresh review after an interrupted publish can correct the body there;
  // the done digest binds the published bytes. Never recreate a moved/edited finished note.
  const token = Buffer.from(hash(file)+'\n'), complete = Buffer.from(hash(bytes)+'\n');
  function checkSelected() {
    dir.check(); index.check(); captureDir.check(); checkCatalog();
    const current = maybe(origin);
    if (!sameData(original,current) || current.ctimeNs !== original.ctimeNs) throw changed();
  }
  function pinned() {
    if (matches(pin,token,index.check)) return true;
    dir.check();
    if (maybe(target) || matches(done,complete,index.check)) {
      if (matches(pin,token,index.check)) return true; // a legitimate concurrent winner
      throw conflict(); // never adopt an already occupied leaf without its reservation
    }
    return false;
  }
  function prior() {
    const finished = matches(done,complete,index.check);
    if (matches(target,bytes,dir.check)) return true;
    if (finished) throw conflict();
    return false;
  }
  let existing = pinned() && prior();
  if (!existing) existing = stage(target,bytes,dir.check,() => {
    // Do not even reserve the destination until the reviewed data has been staged safely.
    checkSelected();
    if (!pinned()) claim(pin,token,index.check,checkSelected);
    if (matches(done,complete,index.check) && !matches(target,bytes,dir.check)) throw conflict();
    revalidateSource(cfg,source); // includes uniqueness, original leaf + whole MD digest; never sends data
    if (!matches(pin,token,index.check)) throw changed();
    checkSelected(); // link target identities still valid AFTER the potentially expensive source scan
  });
  function checkResult() {
    if (!matches(pin,token,index.check) || !matches(target,bytes,dir.check)) throw changed();
  }
  checkResult(); syncDir(dir.dir); claim(done,complete,index.check,checkResult); checkResult();
  return {file,existing};
}

module.exports = {archiveOne, archiveLeaf};
