'use strict';

// The transport owns the native process and the per-profile single-owner lease. This
// module owns all business state; no actions, paths or note contents go into a Session.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { newDraft, saveNote, saveLegacyDraft, validateLocation } = require('./core.cjs');
const { validateImagePng, MAX_PNG_BYTES } = require('./image.cjs');
const { parseKey, defaultKey } = require('./platform.cjs');
const { organizer } = require('./organizer.cjs');
const notes = require('./batch.cjs');
const { DEFAULT_BATCH_OPTIONS, AI_DISABLED } = require('./batch-options.cjs');

const fields = ['raw', 'title', 'thoughts', 'tags', 'source'];
const MAX_TEXT = 512 * 1024; // total UTF-8 bytes, not JS string length or JSON-escaped bytes
const MAX_LOCATION = 32 * 1024;
const ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u;
const keyConflict = '全局快捷键未注册或与设置不一致，请在设置中重新选择。';
const failedDraft = '草稿未能安全写入。窗口保持打开，请保留输入后检查私有目录。';
const failure = msg => new Error(msg);
const changed = () => failure('私有状态文件已在外部更改，未覆盖或删除。请备份后重启插件。');
const sameInode = (a, b) => a.dev === b.dev && a.ino === b.ino;
const same = (a, b) => a === null || b === null ? a === b : sameInode(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.nlink === b.nlink;
function stat(file) {
  try { return fs.lstatSync(file, { bigint: true }); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function isText(s, max) {
  return typeof s === 'string' && s.length <= max && Buffer.byteLength(s) <= max && !/[\uD800-\uDFFF]/u.test(s);
}
function snapshot(obj) {
  let size = 0;
  const result = {};
  for (const field of fields) {
    const s = obj[field];
    if (!isText(s, MAX_TEXT - size)) throw failure('草稿字段须为有效文本，合计不能超过 512 KiB；未截断或保存。');
    size += Buffer.byteLength(s);
    result[field] = s;
  }
  return result;
}
function absolute(p) {
  return isText(p, MAX_LOCATION) && path.isAbsolute(p) && !/^[\\/]{2}/.test(p) && !p.includes('\0') && !p.split(/[\\/]/).includes('..') && (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(p));
}
function syncDirectory(dir) {
  if (process.platform !== 'win32') {
    const fd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

// Track the exact versions read at startup. Never follow links, silently "repair" a
// broken/oversized file, or clear a new file that appeared where our own draft was.
function privateDirectory(home) {
  if (!absolute(home) || path.resolve(home) === path.parse(home).root) throw failure('需要专用的本机绝对目录。');
  home = path.resolve(home); // lstat must inspect the final component even if caller supplied a trailing slash
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const dir = fs.realpathSync.native(home), before = stat(home);
  const privateDir = st => st?.isDirectory() && (typeof process.getuid !== 'function' || (st.uid === BigInt(process.getuid()) && (st.mode & 0o077n) === 0n));
  if (!privateDir(before) || !absolute(dir)) throw failure('私有目录必须是当前用户独占的普通目录。');
  function check() {
    const now = stat(home);
    if (!privateDir(now) || !sameInode(now, before) || fs.realpathSync.native(home) !== dir) throw changed();
  }
  function slot(name, max, immutable = false) {
    check();
    const file = path.join(dir, name);
    let mark = stat(file);
    if (mark && (!mark.isFile() || mark.size > BigInt(max) ||
        (immutable && typeof process.getuid === 'function' && (mark.uid !== BigInt(process.getuid()) || (mark.mode & 0o077n) !== 0n)))) throw changed();
    // First publication uses link(no-replace), then removes its random staging name.
    // Death between those calls leaves *both* names. Recover JSON only if both names
    // are in this private dir and name the same plain inode. Never unlink the witness.
    let stagingAlias = null;
    if (mark && mark.nlink !== 1n) {
      if (immutable || mark.nlink !== 2n) throw changed();
      const entries = fs.opendirSync(dir);
      try {
        for (let e; (e = entries.readSync());) {
          if (!e.isFile() || !/^\.state-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.tmp$/u.test(e.name)) continue;
          const candidate = path.join(dir, e.name);
          if (same(mark, stat(candidate))) { stagingAlias = candidate; break; }
        }
      } finally { entries.closeSync(); }
      if (!stagingAlias) throw changed();
    }
    // Persist an identity witness, not an absolute path. A replacement with identical
    // bytes is still not our file to unlink. Verification also guards every later I/O.
    const witness = () => mark && createHash('sha256').update([mark.dev, mark.ino, mark.size, mark.birthtimeNs, mark.ctimeNs, mark.mtimeNs].join(':')).digest('hex');
    function verify() { check(); if (!same(mark, stat(file)) || (stagingAlias && !same(mark, stat(stagingAlias)))) throw changed(); }
    function load() {
      verify();
      if (!mark) return undefined;
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      try {
        if (!same(mark, fs.fstatSync(fd, { bigint: true }))) throw changed();
        const bytes = Buffer.alloc(Number(mark.size));
        for (let n = 0; n < bytes.length;) {
          const count = fs.readSync(fd, bytes, n, bytes.length - n, n);
          if (!count) throw changed();
          n += count;
        }
        verify();
        return immutable ? bytes : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } finally { fs.closeSync(fd); }
    }
    function write(value) {
      verify();
      if (immutable && mark) throw changed(); // never adopt or replace a pre-existing capture
      const data = immutable ? value : Buffer.from(JSON.stringify(value) + '\n');
      if (data.length > max) throw failure('私有文件超过保存上限。');
      const tmp = path.join(dir, '.state-' + randomUUID() + '.tmp');
      const fd = fs.openSync(tmp, 'wx', 0o600), mine = fs.fstatSync(fd, { bigint: true });
      let closed, linked = false;
      try {
        let written;
        try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); written = fs.fstatSync(fd, { bigint: true }); } finally { fs.closeSync(fd); }
        verify();
        closed = stat(tmp);
        if (written.nlink !== 1n || written.size !== BigInt(data.length) || !same(written, closed)) throw changed();
        if (mark) {
          // Windows can deny replacement while another handle is open. Retry only the atomic
          // rename of this tracked JSON; never unlink the destination or refresh either mark.
          const delays = [8, 16, 32]; // sync state machine; ≤56 ms of deliberate waiting per write
          for (let attempt = 0;; attempt++) {
            try { fs.renameSync(tmp, file); break; }
            catch (e) {
              if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || attempt >= delays.length) throw e;
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
              verify(); // same private directory, same target (and same crash-alias if present)
              if (!same(closed, stat(tmp))) throw changed();
            }
          }
        } else {
          fs.linkSync(tmp, file); // true no-replace on first creation, including all PNGs
          linked = true;
        }
      } finally {
        check();
        const left = stat(tmp);
        // Link publication itself changes timestamps/nlink. For an unpublished, closed
        // stage require its original signature; never clean up an intervening edit.
        if (left && sameInode(mine, left) && (linked || !closed || same(closed, left))) fs.unlinkSync(tmp);
      }
      const published = stat(file);
      if (!published?.isFile() || published.nlink !== 1n || !sameInode(mine, published)) throw changed();
      mark = published; stagingAlias = null;
      try { syncDirectory(dir); }
      catch { throw Object.assign(failure('私有文件已写入，但未能确认目录持久化。'), { code: 'EPUBLISHED' }); }
    }
    function clear() {
      verify();
      if (mark) { fs.unlinkSync(file); mark = null; stagingAlias = null; syncDirectory(dir); }
    }
    return { load, verify, write, clear, witness };
  }
  return { dir, slot };
}

function settingsData(obj, platform) {
  if (!obj || obj.v !== 1 || !isText(obj.vault, MAX_LOCATION) || (obj.vault && !absolute(obj.vault)) ||
      !isText(obj.inbox, MAX_LOCATION) || !obj.inbox || !isText(obj.hotkey, 96)) throw failure('设置格式无效。');
  parseKey(obj.hotkey, platform); // syntax only; never touch a configured vault during init
  return { v: 1, vault: obj.vault, inbox: obj.inbox, hotkey: obj.hotkey };
}
function draftData(obj) {
  const d = obj?.draft;
  if (![1, 2].includes(obj?.v) || !d || !isText(d.id, 26) || !ID.test(d.id) || !isText(d.created, 40) || !ISO.test(d.created) ||
      !Number.isFinite(Date.parse(d.created)) || !['manual', 'clipboard'].includes(d.origin)) throw failure('草稿格式无效。');
  return { id: d.id, created: d.created, origin: d.origin, ...snapshot(d) };
}
function contains(dir, child) {
  const rel = path.relative(dir, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
function displayTitle(s) { return s.length <= 200 ? s : s.slice(0, 199).replace(/[\uD800-\uDBFF]$/u, '') + '…'; }

function createState({ home, platform = process.platform, send, suggest, getBatchOptions = () => DEFAULT_BATCH_OPTIONS }) {
  let batchOptions = getBatchOptions();
  let started = false, closed = false, storage, settingsFile, draftFile, cfg, draft = null;
  let dirty = false, rejected = false, timer = null, view = 'hidden', epoch = 0;
  let activeKey = null, binding = null, detail = '', privateLegacy = false;
  // PNGs are immutable and never part of incoming editor snapshots or keystroke JSON.
  // Even an unavailable image remains pending until explicitly removed by the user.
  let image = null, capture = false, edited = false, parked = null;
  // At most two roles: the user's deferred/manual draft, and the latest capture.
  // `parked` is the other role while this editor is active. Nothing here is a FIFO.
  const current = () => draft && ({ draft, image, privateLegacy, capture, edited });
  const nonempty = s => !!s && !!(s.image || s.draft.raw.trim() || s.draft.thoughts.trim());
  const hasDraft = () => nonempty(current());
  function activate(s) {
    draft = s?.draft ?? null; image = s?.image ?? null; privateLegacy = !!s?.privateLegacy;
    capture = !!s?.capture; edited = !!s?.edited; rejected = false;
  }
  const imageWarning = '草稿图片不可用，尚未保存笔记。请修复私有附件并重启，或先移除图片；原文和备注会保留。';
  const emit = obj => { if (!closed) send(obj); };
  const error = message => emit({ t: 'error', message });
  const backgroundError = message => { try { error(message); } catch { /* pipe closed/backpressured; no uncaught timer or Promise rejection */ } };
  const debugFreeMessage = e => typeof e?.message === 'string' && !e.code ? e.message.slice(0, 240) : '本地读写失败；请检查目录权限与可用空间。';
  const sameKey = (a, b) => typeof a === 'string' && typeof b === 'string' && parseKey(a, platform) === parseKey(b, platform);

  // An organizer run retains only selection, checksums and preview. Give it a
  // model function that never exposes arbitrary provider text/credentials on error.
  const modelErrors = {
    DISABLED: AI_DISABLED, UNAVAILABLE: '模型服务不可用。', AUTH: '模型凭据不可用。', NO_MODEL: '没有可用的默认模型。',
    RATE: '模型额度或速率受限。', BUSY: '模型服务正忙。', TIMEOUT: '模型请求超时。', FORMAT: '模型返回的建议格式不正确。', MODEL: '模型未能生成建议。',
  };
  async function selectedText(input, signal) {
    try {
      // Recheck each item, even if the Loader's reconciliation event has not arrived yet.
      if (!getBatchOptions().batchAiEnabled) throw Object.assign(failure(AI_DISABLED), { code: 'DISABLED' });
      if (typeof suggest !== 'function') throw Object.assign(failure(''), { code: 'UNAVAILABLE' });
      const s = await suggest(input, signal);
      const valid = (v, max) => isText(v, max * 4) && !!v.trim() && [...v].length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v);
      if (!s || !valid(s.title, 120) || !valid(s.summary, 2000) || !Array.isArray(s.tags) || s.tags.length > 10 || !Array.from(s.tags).every(x => valid(x, 40))) throw Object.assign(failure(''), { code: 'FORMAT' });
      return { title: s.title, summary: s.summary, tags: [...s.tags] };
    } catch (e) {
      const code = Object.hasOwn(modelErrors, e?.code) ? e.code : 'MODEL';
      throw Object.assign(failure(modelErrors[code]), { code });
    }
  }
  // The chooser shows metadata only, not a preview of raw. Its title/creation
  // identity must still match at Generate; unchanged metadata authorizes reading the
  // *current* capture and its format-declared optional remark. Publish separately checks the digest of that exact full note.
  const listed = new Map();
  const titleHash = title => createHash('sha256').update(title).digest('hex');
  const batch = organizer({ ...notes,
    listNotes(loc) {
      listed.clear();
      return notes.listNotes(loc, batchOptions.batchCandidateLimit).map(({ id, title, created }) => {
        listed.set(id, { titleHash: titleHash(title), created });
        return { id, title: displayTitle(title), created };
      });
    },
    readItem(loc, id) {
      const m = listed.get(id), item = notes.readItem(loc, id);
      if (!m || item.created !== m.created || titleHash(item.title) !== m.titleHash) throw failure('来源标题或创建时间已改变。请刷新清单后重新选择。');
      return { id, raw: item.raw, remark: item.remark, title: displayTitle(item.title), digest: item.digest, file: item.file };
    },
  }, selectedText, showProgress);
  function showProgress(notice = '') {
    if (view !== 'batch' || closed) return;
    const { list, results, running, batchNotice, report } = batch.publicState();
    emit({ t: 'batch', list, results: results.map(({ id, title, suggestion, error: why }) => suggestion ? { id, title, suggestion } : { id, title, error: why }), running, batchNotice: batchOptions.batchAiEnabled ? (notice || batchNotice) : AI_DISABLED, report });
  }
  // Invalidate a stale selection/preview and abort pending requests immediately. Never
  // open a window, read notes, or call a model as a side effect of a DSH config edit.
  function configChanged() {
    const next = getBatchOptions();
    if (closed || (next.batchAiEnabled === batchOptions.batchAiEnabled && next.batchCandidateLimit === batchOptions.batchCandidateLimit)) return;
    batchOptions = next; batch.reset(); listed.clear();
    showProgress('批量配置已更新；点击刷新列表后重新选择摘录。');
  }
  function setView(next) { const was = view; view = next; ++epoch; if (was === 'batch' && next !== was) batch.stop(); }
  function manifest(s) {
    return { v: s.image ? 2 : 1, remarkMode: s.privateLegacy ? 'local' : 'organize', draft: s.draft,
      ...(s.image && { image: s.image.ref }), ...(s.capture && { role: 'capture', ...(s.edited && { edited: true }) }) };
  }
  function persist(a, b) {
    if (a && b) {
      if (a.draft.id === b.draft.id || a.capture === b.capture) throw changed();
      draftFile.write({ v: 3, deferred: manifest(a.capture ? b : a), current: manifest(a.capture ? a : b) });
    } else if (a || b) draftFile.write(manifest(a || b));
    else draftFile.clear();
  }
  function decode(d) {
    const entry = draftData(d);
    if (Object.hasOwn(d, 'role') && d.role !== 'capture') throw changed();
    // Every pre-2.2.1 draft (including local-only 2.0 thoughts) is deferred, not scratch.
    return { draft: entry, capture: d.role === 'capture', edited: d.edited === true,
      privateLegacy: d.remarkMode === 'local' || (d.remarkMode !== 'organize' && !!entry.thoughts.trim()),
      image: d.v === 2 ? restoreImage(d) : null };
  }
  const hexDigest = s => typeof s === 'string' && s.length === 64 && /^[a-f0-9]+$/u.test(s);
  function imageSlot(id, sha256) {
    // Both components are validated identifiers. No stored/supplied pathname is used.
    return storage.slot(`.draft-image-${id}-${sha256}.png`, MAX_PNG_BYTES, true);
  }
  function captureImage(id, png) {
    const { bytes, digest } = validateImagePng(png), file = imageSlot(id, digest);
    file.write(bytes); // no-replace, fsync before publishing its small manifest
    return { ref: { sha256: digest, witness: file.witness() }, file, png, unavailable: false };
  }
  function restoreImage(obj) {
    const r = obj.image;
    const ok = obj.draft.origin === 'clipboard' && obj.remarkMode === 'organize' && hexDigest(r?.sha256) && hexDigest(r?.witness);
    return { ref: ok ? { sha256: r.sha256, witness: r.witness } : null, file: null, png: null, unavailable: !ok };
  }
  function checkImage() {
    if (!image || image.unavailable) return;
    try {
      if (image.file) { image.file.verify(); return; }
      // Lazy restore: status, batch and startup neither open the PNG nor scan for
      // orphan files. Mark identity is checked before reading *any* attachment bytes.
      const file = imageSlot(draft.id, image.ref.sha256);
      if (file.witness() !== image.ref.witness) throw changed();
      const png = file.load().toString('base64');
      if (validateImagePng(png).digest !== image.ref.sha256) throw changed();
      Object.assign(image, { file, png });
    } catch { Object.assign(image, { unavailable: true, file: null, png: null }); }
  }
  function releaseImage(previous, id) {
    if (!previous) return '';
    // Removing a retired unopened slot needs only its exact private inode witness, not
    // a read of its bytes. Never scavenge, follow links, or trust a stored pathname.
    try {
      if (previous.file) previous.file.clear();
      else if (previous.ref) {
        const slot = imageSlot(id, previous.ref.sha256);
        if (slot.witness() !== previous.ref.witness) throw changed();
        slot.clear();
      }
    } catch { return '私有图片缓存未能安全清理，已保留原文件。'; }
    return '';
  }
  // If a manifest write fails, retain superseded attachments until a later *durable*
  // retry. Another transition must flush first, so this is bounded, not a capture log.
  let retire = null;
  function releaseRetired() {
    if (!retire) return '';
    const warning = releaseImage(retire.image, retire.draft.id); retire = null; return warning;
  }
  function flush() {
    clearTimeout(timer); timer = null;
    if (dirty) {
      const s = current();
      persist(s && (nonempty(s) || s.edited) ? s : null, parked); dirty = false;
      releaseRetired();
    }
  }
  function flushForView() { if (rejected) throw failure('当前输入尚未通过大小或格式检查。请缩短或修正输入后再试。'); flush(); }
  function later() {
    dirty = true; clearTimeout(timer);
    timer = setTimeout(() => { try { flush(); } catch { backgroundError(failedDraft); } }, 250);
    timer.unref?.();
  }
  function init() {
    if (closed) throw failure('状态已关闭。');
    if (started) return;
    if (platform !== 'win32' && platform !== 'darwin') throw failure('随手记原生窗口仅支持 Windows 和 macOS。');
    try {
      storage = privateDirectory(home);
      settingsFile = storage.slot('settings.json', 512 * 1024);
      draftFile = storage.slot('draft.json', (MAX_TEXT * 6 + 4096) * 2 + 128);
      const c = settingsFile.load(), d = draftFile.load();
      cfg = c === undefined ? { v: 1, vault: '', inbox: '00-收件箱/随手记', hotkey: defaultKey(platform) } : settingsData(c, platform);
      if (d?.v === 3) {
        const a = decode(d.deferred), b = decode(d.current);
        if (a.capture || !b.capture || a.draft.id === b.draft.id) throw changed();
        activate(a); parked = b;
      } else if (d !== undefined) activate(decode(d));
    } catch {
      closed = true;
      throw failure('私有目录、设置或草稿不可安全读取。已保留原文件，请检查或备份后修复。');
    }
    binding = { type: 'init', key: cfg.hotkey }; started = true;
    emit({ t: 'init', key: cfg.hotkey });
  }
  function status() {
    return { activeKey, state: !started || binding?.type === 'init' ? 'starting' : (detail || !activeKey ? 'conflict' : 'ready'), configured: !!cfg?.vault, pending: hasDraft() || nonempty(parked), ...(detail ? { detail } : {}) };
  }
  function editor(message = '') {
    if (!draft) { draft = newDraft(); draft.title = ''; }
    checkImage();
    const preview = image ? (image.unavailable ? { imageUnavailable: true } : { imagePng: image.png }) : {};
    setView('editor'); emit({ t: 'editor', draft: { ...draft, ...preview }, message: [message, image?.unavailable ? imageWarning : '', privateLegacy ? '旧草稿的备注仅存本地，不参与 AI 整理。' : '', detail].filter(Boolean).join(' ') });
  }
  function open(obj) {
    if (!['manual', 'clipboard', 'return'].includes(obj.origin) || typeof obj.raw !== 'string') throw failure('无效的采集请求。');
    if (obj.origin === 'return' && view !== 'settings' && view !== 'batch') return;
    try { flushForView(); }
    catch (e) { if (obj.origin === 'clipboard') throw failure('尚未切换到本次剪贴板：原草稿未能安全暂存。请保留并检查当前输入。'); throw e; }
    let message = isText(obj.message, 512) ? obj.message : '';
    if (obj.origin === 'return') { editor(); return; } // navigation, never select a different draft
    if (obj.origin === 'manual') {
      // Only this deliberate action may restore earlier content to the editor. Keep
      // the alternate capture too (e.g. a save awaiting settings); don't re-read it.
      if (capture && parked) {
        const prior = current();
        if (!nonempty(prior) && prior.edited) persist(parked, null); // don't resurrect discarded empty metadata on restart
        activate(parked); parked = nonempty(prior) ? prior : null;
      }
      else if (!draft && parked) { activate(parked); parked = null; }
      editor(message); return;
    }
    const old = current();
    // Never map a new sampling gesture to an old id, even for identical/empty bytes.
    // Keep an explicitly deferred/manual A. With no A, a genuinely *edited* B can
    // take that slot; unedited captures just replace the last scratch (not a history).
    let keep = old && !old.capture && nonempty(old) ? old : parked && !parked.capture ? parked : null;
    if (!keep && old?.edited && nonempty(old)) keep = { ...old, capture: false, edited: false };
    const dropped = [old, parked].filter(s => s && s.draft.id !== keep?.draft.id);
    const next = { draft: newDraft(), capture: true, image: null }; // blank/failed reads have manual provenance
    const importImage = obj.raw === '' && Object.hasOwn(obj, 'imagePng');
    if (importImage || obj.raw) {
      try {
        const f = snapshot({ ...next.draft, raw: obj.raw, source: obj.source === undefined ? '' : obj.source });
        if (importImage) next.image = captureImage(next.draft.id, obj.imagePng);
        Object.assign(next.draft, f, { origin: 'clipboard' });
      } catch { message = importImage ? '本次剪贴板图片未导入：PNG 无效、超过限制或私有附件未能安全写入。可手动输入。' : '剪贴板文本过大或格式无效，未导入；可手动输入。'; }
    } else if (!message) message = '本次剪贴板没有可采集的内容，可手动输入。';
    activate(next); parked = keep; retire = dropped.find(s => s.image) || null;
    dirty = nonempty(next) || dropped.some(s => s.edited || nonempty(s)) || !!(keep && old?.capture && old.draft.id === keep.draft.id);
    let persistFailed = false;
    if (dirty) { try { flush(); } catch { persistFailed = true; } }
    editor(message + (keep ? ' 暂存草稿可用 /suishouji manual 继续；Esc 暂存本条会替换它。' : ''));
    if (persistFailed) error(failedDraft);
  }
  function settings(message = '') {
    flushForView(); setView('settings');
    emit({ t: 'settings', cfg: { vault: cfg.vault, inbox: cfg.inbox, hotkey: cfg.hotkey }, message: [message, detail].filter(Boolean).join(' ') });
  }
  function location(input) {
    const loc = validateLocation(input);
    if (contains(loc.vault, storage.dir) || contains(storage.dir, loc.vault)) throw failure('笔记库与插件私有目录必须相互独立。');
    return loc;
  }
  // Host-only: caller has separately authorized this exact Obsidian-registered vault.
  // Never expose this method to native frames. No reading notes, creating an inbox,
  // changing hotkeys, flushing controls or updating a visible editor as a side effect.
  function selectRegisteredVault(vault) {
    if (!started || closed) throw failure('随手记尚未就绪。');
    if (binding || view === 'settings' || batch.publicState().running) throw failure('设置或整理正在进行，请先完成当前操作。');
    if (!absolute(vault)) throw failure('需要已授权的本机仓库绝对路径。');
    settingsFile.verify(); draftFile.verify();
    const loc = location({ vault, inbox: cfg.inbox });
    if (cfg.vault && path.relative(cfg.vault, loc.vault) !== '') throw failure('已设置其他笔记库，未更改。请在小窗设置中手动选择。');
    if (!cfg.vault) {
      const next = { ...cfg, vault: loc.vault };
      try { settingsFile.write(next); }
      catch (e) {
        if (e.code === 'EPUBLISHED') { cfg = next; throw failure('设置已写入，但无法确认目录同步；请检查后重试。'); }
        throw e;
      }
      cfg = next;
    }
    return { vault: cfg.vault, inbox: cfg.inbox };
  }
  function configure(obj) {
    if (view !== 'settings') return;
    if (binding) throw failure('系统正在确认快捷键，请稍候。');
    flushForView(); settingsFile.verify();
    const c = settingsData({ v: 1, vault: obj.vault, inbox: obj.inbox, hotkey: obj.hotkey }, platform);
    const loc = location(c);
    const key = parseKey(c.hotkey, platform);
    binding = { type: 'configure', prior: activeKey, key, epoch, cfg: { ...c, vault: loc.vault, inbox: loc.inbox, hotkey: key } };
    emit({ t: 'bind', key });
  }
  function keyAck(obj) {
    const pending = binding;
    if (!pending || typeof obj.ok !== 'boolean' || !isText(obj.key, 96)) return;
    try { if (!sameKey(pending.key, obj.key)) return; } catch { return; }
    binding = null;
    if (obj.ok) activeKey = pending.key;
    if (pending.type === 'init') { detail = obj.ok ? '' : keyConflict; return; } // always start hidden
    if (pending.type === 'rollback') {
      detail = obj.ok ? '' : keyConflict;
      error(obj.ok ? '设置未写入，原设置和快捷键已恢复。' : '设置未写入，原快捷键也无法恢复，请重新设置。'); return;
    }
    if (!obj.ok) {
      detail = activeKey && sameKey(activeKey, cfg.hotkey) ? '' : keyConflict;
      error('系统未接受此快捷键；未保存任何设置，原快捷键未改变。'); return;
    }
    let notice = '设置已保存。';
    try { settingsFile.write(pending.cfg); }
    catch (e) {
      if (e.code === 'EPUBLISHED') {
        // The rename succeeded; rolling the native key back now would contradict
        // the actual file. Only crash durability of the containing directory is uncertain.
        notice = '设置已写入，但无法确认目录同步，请检查可用空间。';
      } else {
        const old = pending.prior || cfg.hotkey;
        if (!sameKey(old, pending.key)) {
          binding = { type: 'rollback', key: old }; detail = '设置写入失败，正在恢复原快捷键。';
          emit({ t: 'bind', key: old });
        } else { detail = ''; error('设置写入失败；未更改设置。'); }
        return;
      }
    }
    cfg = pending.cfg; detail = ''; batch.reset(); listed.clear();
    if (view === 'settings' && epoch === pending.epoch) editor(notice);
    else if (view === 'batch') { // A slash command won navigation while this key was being registered.
      showProgress(); // erase the previous vault's rows even if scanning the new one now fails
      openBatch();
    }
  }
  function patch(obj) {
    if (view !== 'editor' || !draft || draft.id !== obj.id) return false; // stale UI cannot revive/overwrite another draft
    let f;
    try { f = snapshot(obj); } catch (e) { rejected = true; throw e; }
    rejected = false;
    if (fields.some(k => f[k] !== draft[k])) { Object.assign(draft, f); edited = true; later(); }
    return true;
  }
  function clearDraft() {
    const previous = current();
    persist(parked, null); // remove ONLY this editor's authority; never clear a suspended A on B's save
    clearTimeout(timer); timer = null; dirty = false; activate(parked); parked = null;
    return releaseImage(previous?.image, previous?.draft.id);
  }
  function hide() {
    flushForView();
    let warning = '';
    if (view === 'editor' && draft) {
      if (!hasDraft()) warning = clearDraft(); // closing an empty/current-error capture never replaces A
      else if (capture) {
        const a = { ...current(), capture: false, edited: false }, old = parked;
        persist(a, null); // explicit Esc: atomically replace the single deferred slot, then unlink *its* old PNG
        activate(a); parked = null; warning = releaseImage(old?.image, old?.draft.id);
      }
    }
    setView('hidden'); emit({ t: 'hide' });
    if (warning) backgroundError(warning);
  }
  function removeImage(obj) {
    if (view !== 'editor' || !image || !patch(obj)) return;
    const previous = image;
    let durable = true;
    try { persist({ ...current(), image: null, edited: true }, parked); } // preserve both slots, even for a damaged PNG
    catch (e) { if (e.code !== 'EPUBLISHED') throw e; durable = false; }
    clearTimeout(timer); timer = null; dirty = false; edited = true; image = null;
    const warning = durable ? [releaseRetired(), releaseImage(previous, draft.id)].filter(Boolean).join(' ') : '草稿已更新，但无法确认目录同步；未清理私有图片缓存。';
    editor('已移除草稿图片，原文与备注未变。' + warning);
  }
  function save(obj) {
    if (view !== 'editor' || !patch(obj)) return;
    flushForView(); draftFile.verify(); settingsFile.verify();
    if (!hasDraft()) throw failure('请先输入原文或备注。');
    checkImage();
    if (image?.unavailable) { editor(); throw failure(imageWarning); }
    if (!cfg.vault) { settings('请先选择笔记库。草稿已保留，设置后请按 Enter 保存。'); return; }
    const out = (privateLegacy ? saveLegacyDraft : saveNote)(location(cfg), image ? { ...draft, imagePng: image.png } : draft); // Host attachment only
    let warning;
    try { warning = clearDraft(); } catch { throw failure('笔记已写入，但未能清理草稿。保留原内容可安全重试。'); }
    setView('hidden'); emit({ t: 'saved', message: '已保存 · ' + path.basename(out.path) + (warning ? '；' + warning : '') });
  }
  function openBatch() {
    flushForView(); configChanged();
    if (!batchOptions.batchAiEnabled) { setView('batch'); showProgress(); return; }
    if (!cfg.vault) { settings('请先设置笔记库，再打开批量整理。'); return; }
    if (!batch.publicState().running) {
      batch.reset(); listed.clear(); // Refresh/re-open starts a fresh chooser, never an adoptable stale preview/report.
      try { settingsFile.verify(); batch.open(location(cfg), true); }
      catch (e) { if (view === 'batch') showProgress(); throw e; }
    }
    setView('batch'); showProgress();
  }
  function command(action) {
    if (!started || closed) return;
    try {
      if (action === 'capture' || action === 'manual') { emit({ t: 'intent', action }); return; }
      if (action === 'settings') settings();
      else if (action === 'batch') openBatch();
    } catch (e) {
      // Native errors may name a local directory. Slash replies can enter a session:
      // give that caller an actionable but path/content-free failure, even when hidden.
      try { error(debugFreeMessage(e)); } finally {
        throw failure(action === 'batch' ? '未能打开批量整理；请检查笔记库是否可访问，以及草稿是否已保存。' : '未能完成小窗操作；请检查本地设置及草稿。');
      }
    }
  }
  function onMessage(obj) {
    if (!started || closed || !obj || typeof obj.t !== 'string') return;
    try {
      switch (obj.t) {
        case 'key': keyAck(obj); break;
        case 'open': open(obj); break;
        case 'patch': patch(obj); break;
        case 'save': save(obj); break;
        case 'removeImage': removeImage(obj); break;
        case 'hide': hide(); break;
        case 'settings': settings(); break;
        case 'configure': configure(obj); break;
        case 'batch': openBatch(); break;
        case 'stop': batch.stop(); break;
        case 'generate':
        case 'publish': {
          if (view !== 'batch') return;
          configChanged();
          if (!batchOptions.batchAiEnabled) { showProgress(); return; }
          if (!cfg.vault) return;
          if (!Array.isArray(obj.ids) || !obj.ids.length || obj.ids.length > 6 || !obj.ids.every(id => isText(id, 26) && ID.test(id))) throw failure('请选择列表中的 1–6 条摘录。');
          settingsFile.verify(); const loc = location(cfg), ids = [...obj.ids];
          if (obj.t === 'publish') { batch.publish(loc, ids); break; }
          const runEpoch = epoch;
          // Do not await this Promise in the line reader. Stop/open/hide/dispose and
          // later frames in the *same* input chunk must take effect synchronously.
          void batch.generate(loc, ids).catch(e => { if (!closed && view === 'batch' && epoch === runEpoch) backgroundError(debugFreeMessage(e)); });
          break;
        }
      }
    } catch (e) { error(e.code === 'EIDCONFLICT' ? '同一 ID 的文件已经存在且内容不同，没有覆盖文件。' : e.code === 'ESTALE' ? '来源笔记已改变，未发布整理页，请重新生成预览。' : debugFreeMessage(e)); }
  }
  function dispose() {
    if (closed) return;
    closed = true; binding = null; batch.reset(); clearTimeout(timer);
    if (started) { try { flush(); } catch { throw failure(failedDraft); } }
  }
  // Host-only snapshot for a human-requested range. No native frame or agent accepts a supplied vault path.
  function reviewLocation() {
    if (!started || closed || !cfg?.vault) throw failure('请先用 /suishouji settings 选择仓库。');
    settingsFile.verify(); const {vault,inbox}=location(cfg); return {vault,inbox};
  }
  return { init, onMessage, command, selectRegisteredVault, reviewLocation, status, configChanged, dispose };
}
module.exports = { createState };
