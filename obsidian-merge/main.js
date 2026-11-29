'use strict';

// Self-contained desktop Obsidian plugin. Node fs is used ONLY for read-only path/byte
// verification. The single write boundary is Vault.process, never fs, adapter.write or modify.
const { Plugin, Modal, Notice, TFile, MarkdownView, FileSystemAdapter } = require('obsidian');
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { TextDecoder } = require('util');

const ULID = '[0-7][0-9A-HJKMNP-TV-Z]{25}';
const ID = new RegExp(`^${ULID}$`, 'u');
const PAGE_NAME = new RegExp(`^整理-(${ULID})\\.md$`, 'u');
const MAX_PAGE = 1024 * 1024, MAX_SOURCE = 256 * 1024, MAX_MERGED = MAX_SOURCE + 32 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
class Refusal extends Error {}
function requireThat(test, reason) { if (!test) throw new Refusal(reason); }
function why(error) {
  return error instanceof Refusal ? error.message : '读取或保存失败；请检查本地文件、权限和 Obsidian，再重新预览。';
}
const FORMAT = '整理页不完整，或显示的建议与发布记录不符。';
const SOURCE_FORMAT = '原笔记的格式、ID 或尾段不匹配。';
const CHANGED = '完整文件已改变、被替换或重命名；请重新预览。';
const IN_USE = '笔记仍在 Obsidian 标签页、侧栏或弹出窗口打开；请保存并关闭它后重试。';
function decode(bytes, msg) { try { return utf8.decode(bytes); } catch { throw new Refusal(msg); } }
function width(s) {
  let n = 3;
  for (const m of s.matchAll(/`+/gu)) n = Math.max(n, m[0].length + 1);
  return n;
}
function literal(s, eol = '\n') {
  const fence = '`'.repeat(width(s));
  return fence + 'text' + eol + s + eol + fence;
}
function aiFields(s, eol = '\n') {
  return ['### 建议标题', '', literal(s.title, eol), '', '### 建议摘要', '', literal(s.summary, eol), '',
    '### 建议标签', '', literal(s.tags.join('，'), eol)].join(eol);
}
function addition(item, eol) {
  return [ '', '## AI 整理区（已确认）', '', `<!-- ssj-applied-v1:${item.batchId}:${item.ref} -->`, '',
    aiFields(item.suggestion, eol), '' ].join(eol);
}
function validString(s, n) {
  return typeof s === 'string' && s.length <= 2*n && s.trim() && [...s].length <= n &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u.test(s);
}
// Mirror the collector's isDatedNoteName. This separately installed, two-file Obsidian
// plugin has no DSH filesystem/module dependency. No decoded link or generic path is accepted.
function sourceLeaf(file,ref) {
  if (file===ref+'.md') return true; // legacy captures must match their frontmatter ID
  if (typeof file!=='string' || file.length>64) return false;
  const m=/^(\d{4}-\d{2}-\d{2}) (\d{2}：\d{2}：\d{2}) 随手记-草稿(?:-([2-9]|[1-9]\d+))?\.md$/u.exec(file);
  return !!m && m[0]===file && (!m[3] || Number.isSafeInteger(Number(m[3]))) &&
    Number.isFinite(Date.parse(m[1]+'T'+m[2].replaceAll('：',':')+'Z'));
}
function record(token, ref, batchId, v) {
  requireThat(token.length > 0 && token.length <= 24576 && /^[A-Za-z0-9_-]+$/u.test(token), FORMAT);
  const bytes = Buffer.from(token, 'base64url');
  requireThat(bytes.toString('base64url') === token, FORMAT);
  const json = decode(bytes, FORMAT);
  let data;
  try { data = JSON.parse(json); } catch { throw new Refusal(FORMAT); }
  requireThat(data && data.ref === ref && data.batchId === batchId && typeof data.digest === 'string' &&
    data.digest.length === 64 && /^[0-9a-f]{64}$/u.test(data.digest), FORMAT);
  const s = data.suggestion;
  requireThat(s && validString(s.title,120) && validString(s.summary,2000) && Array.isArray(s.tags) &&
    s.tags.length <= 10 && s.tags.every(v => validString(v,40)), FORMAT);
  if (v===2) requireThat(sourceLeaf(data.file,ref), FORMAT);
  const result = { ref, ...(v===2 && {file:data.file}), digest: data.digest, suggestion: {title:s.title, summary:s.summary, tags:s.tags}, batchId };
  // Canonical emitter wire form: no extra fields, hidden payload, duplicate JSON keys or aliases.
  requireThat(JSON.stringify(result) === json, FORMAT);
  return {...result,file:v===1 ? ref+'.md' : result.file};
}
function cursor(text, eol, error) {
  let at = 0;
  return {
    get at() { return at; },
    take(s) { requireThat(text.startsWith(s, at), error); at += s.length; },
    line() {
      const next = text.indexOf(eol, at); requireThat(next >= at, error);
      const value = text.slice(at, next); at = next + eol.length; return value;
    },
    value(end) {
      const next = text.indexOf(end, at); requireThat(next >= at, error);
      const value = text.slice(at, next); at = next + end.length; return value;
    }
  };
}
function parsePage(text, batchId) {
  const c = cursor(text, '\n', FORMAT), v=text.startsWith('---\ntype: suishouji-batch-v2\n') ? 2 : 1;
  c.take(`---\ntype: suishouji-batch-v${v}\nbatch_id: "${batchId}"\n---\n\n<!-- ssj-published-v${v}:${batchId} -->\n\n# AI 批量整理\n\n`);
  const count = /^已确认 ([1-9]|1[0-9]|20) 条建议。原笔记未被改写，点击来源链接可查看摘录。$/u.exec(c.line());
  requireThat(count, FORMAT);
  const items = [], seen = new Set(), files = new Set();
  for (let i = 1; i <= Number(count[1]); i++) {
    c.take(`\n## ${i}. 整理建议\n\n来源笔记：`);
    const visibleLink=c.line(); c.take('笔记 ID：`');
    const ref = text.slice(c.at,c.at+26);
    requireThat(ref.length === 26 && ID.test(ref) && !seen.has(ref), FORMAT); seen.add(ref);
    c.take(`${ref}\`\n\n<!-- ssj-merge-v${v}:`);
    const item = record(c.value(' -->\n'),ref,batchId,v);
    const link=v===1?`[[${ref}]]`:`[${item.file.slice(0,-3)}](./${encodeURIComponent(item.file)})`;
    requireThat(visibleLink===link && !files.has(item.file),FORMAT); files.add(item.file);
    // Consume the entire VISIBLE section literally. A fake marker inside a suggestion remains data.
    c.take('\n' + aiFields(item.suggestion) + '\n'); items.push(item);
  }
  requireThat(c.at === text.length, FORMAT);
  return items;
}
// Recognise only the literal Markdown structure the collector emits. Never search for a marker
// inside a raw excerpt, an AI fence, or arbitrary editor prose. Unrecognised suffix => skip.
function sourceStructure(text, ref) {
  const e = text.startsWith('---\r\n') ? '\r\n' : '\n', c = cursor(text,e,SOURCE_FORMAT);
  c.take(`---${e}id: "${ref}"${e}`);
  const prop = (k, test) => {
    c.take(k + ': '); let v;
    try { v = JSON.parse(c.line()); } catch { throw new Refusal(SOURCE_FORMAT); }
    requireThat(test(v), SOURCE_FORMAT); return v;
  };
  const str = v => typeof v === 'string';
  const title = prop('title',v => str(v) && v.trim());
  prop('created',v => str(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(v) && Number.isFinite(Date.parse(v)));
  prop('source',str); prop('origin',str); prop('tags',v => Array.isArray(v) && v.every(str));
  // Only an exact, final frontmatter property selects v2; never sniff markers in user text.
  const v2 = text.startsWith('capture_format: 2'+e,c.at);
  if (v2) c.take('capture_format: 2'+e);
  c.take(`---${e}${e}# `); const h1 = c.line();
  if (v2) requireThat(h1 === title.replace(/[\p{Cc}\u2028\u2029]/gu,' ').replace(/[!-/:-@\[-`{-~]/gu,ch=>`&#${ch.charCodeAt(0)};`), SOURCE_FORMAT);
  const fence = () => {
    const open = /^(`{3,})text$/u.exec(c.line()); requireThat(open, SOURCE_FORMAT);
    const value = c.value(e + open[1] + e); requireThat(width(value) === open[1].length, SOURCE_FORMAT);
    return value;
  };
  const block = heading => { c.take([ '', heading, '', '' ].join(e)); fence(); };
  if (v2 && text.startsWith(e+'```',c.at)) {
    c.take(e); const remark = fence();
    requireThat(remark.startsWith('备注：') && remark.slice('备注：'.length).trim(), SOURCE_FORMAT);
  }
  block('## 原始摘录');
  if (v2) {
    c.take('<!-- ssj-capture-end -->'+e);
    // The collector may emit ONE local PNG reference here. Parse it as text only; never
    // resolve it, open the attachment, or include the reference in the suggestion/preview.
    if (text.startsWith(e+'![图片摘录](',c.at)) {
      c.take(`${e}![图片摘录](./_attachments/${ref}-`);
      requireThat(/^[0-9a-f]{64}\.png\)$/u.test(c.line()), SOURCE_FORMAT);
    }
  } else block('## 我的想法');
  const applied = new Map();
  if (text.startsWith(e+'## AI 建议（已确认）'+e,c.at)) {
    c.take(e+'## AI 建议（已确认）'+e);
    for (const h of ['### 建议标题','### 建议摘要','### 建议标签']) block(h);
  }
  while (c.at < text.length) {
    const start = c.at;
    c.take([ '', '## AI 整理区（已确认）', '', '<!-- ssj-applied-v1:' ].join(e));
    const id = text.slice(c.at,c.at+26); requireThat(id.length === 26 && ID.test(id) && !applied.has(id), SOURCE_FORMAT);
    c.take(`${id}:${ref} -->${e}`);
    for (const h of ['### 建议标题','### 建议摘要','### 建议标签']) block(h);
    applied.set(id, [start,c.at]);
  }
  return {e, applied};
}

const UNSAFE = '不是本地库内的普通无链接文件，或路径不安全。';
function safePart(p) {
  return p && !p.startsWith('.') && !/[<>:"/\\|?*\p{Cc}]/u.test(p) && !/[. ]$/u.test(p) &&
    !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/iu.test(p.split('.')[0].trimEnd());
}
const identity = (a,b) => a.dev === b.dev && a.ino === b.ino;
const stable = (a,b) => identity(a,b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
function inspectFile(app, file, rel, limit) {
  const vault = app.vault, adapter = vault.adapter;
  requireThat(adapter instanceof FileSystemAdapter && typeof vault.process === 'function', '仅支持桌面 Obsidian 的本地文件系统库和 Vault.process。');
  requireThat(file instanceof TFile && file.path === rel && vault.getAbstractFileByPath(rel) === file, CHANGED);
  const parts = rel.split('/'); requireThat(parts.length <= 64 && parts.every(safePart), UNSAFE);
  const base = adapter.getBasePath();
  requireThat(typeof base === 'string' && path.isAbsolute(base) && !/^[\\/]{2}/u.test(base) &&
    !base.split(/[\\/]/u).some(x => x==='.' || x==='..') && (process.platform !== 'win32' || /^[a-z]:[\\/]/iu.test(base)), UNSAFE);
  const full = path.join(base,...parts);
  requireThat(path.relative(full, adapter.getFullPath(rel)) === '', UNSAFE);
  const root = path.parse(full).root, parents = full.slice(root.length).split(path.sep);
  let dir = root; const chain = [];
  for (const seg of parents.slice(0,-1)) {
    dir = path.join(dir,seg); const st = fs.lstatSync(dir,{bigint:true});
    requireThat(st.isDirectory() && !st.isSymbolicLink(), UNSAFE); chain.push(st);
  }
  const st = fs.lstatSync(full,{bigint:true});
  requireThat(st.isFile() && !st.isSymbolicLink() && st.nlink === 1n && path.relative(full, fs.realpathSync.native(full)) === '', UNSAFE);
  requireThat(st.size <= BigInt(limit), `文件超过 ${limit} 字节限制。`);
  return {full, st, chain};
}
function samePath(a,b) {
  return a.full === b.full && identity(a.st,b.st) && a.chain.length === b.chain.length && a.chain.every((s,i) => identity(s,b.chain[i]));
}
function readExact(app, file, rel, limit) {
  const a = inspectFile(app,file,rel,limit);
  const fd = fs.openSync(a.full,fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0));
  try {
    requireThat(stable(a.st,fs.fstatSync(fd,{bigint:true})), CHANGED);
    const bytes = Buffer.alloc(Number(a.st.size));
    for (let at = 0; at < bytes.length;) {
      const n = fs.readSync(fd,bytes,at,bytes.length-at,at); requireThat(n > 0, CHANGED); at += n;
    }
    const b = inspectFile(app,file,rel,limit);
    requireThat(samePath(a,b) && stable(a.st,b.st) && stable(a.st,fs.fstatSync(fd,{bigint:true})), CHANGED);
    return {identity:a, bytes, text:decode(bytes,'文件不是严格 UTF-8 文本。')};
  } finally { fs.closeSync(fd); }
}
function active(app,page) {
  const view = app.workspace.getActiveViewOfType(MarkdownView);
  requireThat(view && view.file === page && app.workspace.getActiveFile() === page, '请先打开并保持当前活动页为已发布的批次整理页。');
  return view;
}
function checkedPage(app,page,rel,expected) {
  const view = active(app,page), snap = readExact(app,page,rel,MAX_PAGE);
  requireThat(!expected || (samePath(snap.identity,expected.identity) && snap.bytes.equals(expected.bytes)), '整理页在预览后已改变；请重新运行命令。');
  requireThat(view.getMode() === 'preview' || (view.getMode() === 'source' && view.editor.getValue() === snap.text),
    '整理页有未保存的更改或不是标准 Markdown 视图。请先保存。');
  return snap;
}
function closedTarget(app, file, rel) {
  let opened = false;
  app.workspace.iterateAllLeaves(leaf => {
    if (leaf.view?.file === file || leaf.view?.file?.path === rel || leaf.getViewState().state?.file === rel) opened = true;
  });
  requireThat(!opened,IN_USE);
}
function show(el,tag,text) {
  const node = el.ownerDocument.createElement(tag); node.textContent = text; el.appendChild(node); return node;
}
class Review extends Modal {
  constructor(app,rows,confirm) { super(app); this.rows=rows; this.confirming=confirm; this.choice=false; }
  ask() { return new Promise(resolve => { this.resolve = resolve; this.open(); }); }
  onOpen() {
    const box = this.contentEl, ready = this.rows.filter(x => x.status === '待追加');
    show(box,'h2',this.confirming ? '合入 AI 整理区：写入前确认' : '合入结果');
    if (this.confirming) show(box,'p',`仅 ${ready.length} 篇会在文末新增 AI 区，不替换原文或标签。取消不会写入。`);
    for (const row of this.rows) {
      show(box,'p',`${row.status} · ${row.rel}${row.reason ? ' — '+row.reason : ''}`);
      if (this.confirming && row.status === '待追加') {
        const s = row.item.suggestion;
        const detail = show(box,'details',''); show(detail,'summary','查看将追加的标题、摘要和标签');
        show(detail,'pre',s.title+'\n\n'+s.summary+'\n\n标签：'+s.tags.join('，'));
      }
    }
    const cancel = show(box,'button',this.confirming && ready.length ? '取消（不写入）' : '关闭');
    cancel.onclick = () => this.close(); cancel.focus();
    if (this.confirming && ready.length) {
      const ok = show(box,'button',`确认追加 ${ready.length} 篇`);
      ok.onclick = () => { this.choice=true; ok.disabled=true; this.close(); };
    }
  }
  onClose() { this.contentEl.replaceChildren(); this.resolve?.(this.choice); }
}
module.exports = class SuishoujiMerge extends Plugin {
  onload() {
    this.live = true; this.busy = false;
    this.addCommand({ id:'merge-published-batch', name:'预览并合入当前批次的 AI 整理建议', callback:() => this.run() });
  }
  onunload() { this.live=false; this.dialog?.close(); }
  async review(rows,confirm) {
    this.dialog = new Review(this.app,rows,confirm);
    try { return await this.dialog.ask(); } finally { this.dialog=null; }
  }
  async run() {
    if (!this.live || this.busy) return;
    this.busy=true;
    try {
      const app=this.app, page=app.workspace.getActiveFile(), rel=page?.path;
      requireThat(typeof rel === 'string', '请打开已发布的整理页后运行本命令。');
      const m=PAGE_NAME.exec(rel.split('/').pop()); requireThat(m,'当前文件不是「整理-批次ID.md」。');
      const snap=checkedPage(app,page,rel), items=parsePage(snap.text,m[1]);
      const prefix=rel.slice(0,rel.lastIndexOf('/')+1), rows=[];
      for (const item of items) {
        const target=prefix+item.file, row={rel:target,item,status:'跳过'}; rows.push(row);
        try {
          const file=app.vault.getAbstractFileByPath(target); requireThat(file instanceof TFile && file.path===target,'同目录中没有名称完全相符的原笔记。');
          closedTarget(app,file,target);
          const old=readExact(app,file,target,MAX_MERGED), {e,applied}=sourceStructure(old.text,item.ref), extra=addition(item,e);
          const prev=applied.get(item.batchId);
          if (prev) {
            requireThat(old.text.slice(prev[0],prev[1])===extra && hash(Buffer.from(old.text.slice(0,prev[0]),'utf8'))===item.digest,
              '已有同批次 AI 区，但内容或原文不一致。');
            row.status='已合入'; continue;
          }
          requireThat(old.bytes.length <= MAX_SOURCE && hash(old.bytes)===item.digest,'整篇笔记与发布快照的 SHA-256 不一致。');
          requireThat(old.bytes.length + Buffer.byteLength(extra) <= MAX_MERGED, '合入后的文件超过大小限制。');
          Object.assign(row,{file,old,extra,status:'待追加'});
        } catch (error) { row.reason=why(error); }
      }
      if (!await this.review(rows,true) || !this.live) return;
      for (const row of rows) {
        if (row.status !== '待追加') continue;
        try {
          const verify = () => {
            requireThat(this.live,'插件已停用。'); checkedPage(app,page,rel,snap); closedTarget(app,row.file,row.rel);
            const now=readExact(app,row.file,row.rel,MAX_SOURCE);
            requireThat(samePath(now.identity,row.old.identity) && now.bytes.equals(row.old.bytes), CHANGED);
          };
          verify();
          await app.vault.process(row.file, current => {
            // Throw (do NOT return current) on conflict: no no-op save, timestamp or stale rewrite.
            verify(); requireThat(current === row.old.text && Buffer.from(current,'utf8').equals(row.old.bytes), CHANGED);
            return current + row.extra;
          });
          row.status='已追加';
        } catch (error) { row.status='跳过'; row.reason=why(error); }
      }
      if (this.live) await this.review(rows,false);
    } catch (error) { if (this.live) new Notice(why(error)); }
    finally { this.busy=false; }
  }
};
