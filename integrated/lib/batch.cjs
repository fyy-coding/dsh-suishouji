'use strict';

// Post-save, opt-in organisation. Local filesystem only; no AI/IPC/network API here.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { validateLocation, captureFormat: { FORMAT_V2, REMARK_PREFIX, CAPTURE_END, fenceWidth, heading } } = require('./core.cjs');
const { isDatedNoteName } = require('./note-names.cjs');
const ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;
const legacyName = name => typeof name==='string' && name.length===29 && name.endsWith('.md') && ID.test(name.slice(0,-3));
const safeSourceName = (file,ref) => isDatedNoteName(file) || (legacyName(file) && file.slice(0,-3)===ref);
const DIGEST = /^[a-f0-9]{64}$/u;
const { MAX_BATCH_CANDIDATES, validateCandidateLimit } = require('./batch-options.cjs');
const MAX_ITEMS = 20, MAX_INPUT = 32768, MAX_NOTE = 256 * 1024;
// Refuse (rather than present a partial or ambiguous ID index) on oversized inboxes.
const MAX_ENTRIES = 8192, MAX_DATED_HEADS = 2048, ID_PREFIX_BYTES = 40;
const decodeUTF8 = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const error = (code, message, id) => Object.assign(new Error(message), {code}, id ? {id} : {});
const invalid = () => error('ENOTCAPTURE','不是可解析的随手记笔记，或笔记结构已改变。');
const stale = id => error('ESTALE', `笔记 ${id} 已改变、改名或不可用。未发布整理页，请重新预览。`,id);
function validID(id) {
  if (typeof id !== 'string' || id.length !== 26 || !ID.test(id)) throw error('EBADID','无效的随手记 ID。');
  return id;
}
function getDirectory(cfg) {
  const { directory } = validateLocation(cfg);
  // Normalise a trailing slash only after checking the original path for forbidden segments.
  if (fs.lstatSync(path.resolve(cfg.vault)).isSymbolicLink()) throw error('EUNSAFE','不接受符号链接笔记库。');
  return directory;
}
const sameFile = (a,b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a,b) => sameFile(a,b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
function assertDirectory(directory) {
  const st = fs.lstatSync(directory, {bigint:true});
  if (!st.isDirectory() || path.relative(directory,fs.realpathSync.native(directory)) !== '') {
    throw error('EUNSAFE','收件箱已重定向，已停止操作。');
  }
  return st;
}
const directoryLimit = () => error('ELISTLIMIT',`收件箱超过安全扫描上限（${MAX_ENTRIES} 个目录项或 ${MAX_DATED_HEADS} 个时间名笔记）。请使用较小的收件箱。`);
function entriesIn(dir) {
  const d=fs.opendirSync(dir), entries=[];
  try {
    for (let ent; (ent=d.readSync());) {
      if (entries.length===MAX_ENTRIES) throw directoryLimit();
      entries.push(ent);
    }
  } finally { d.closeSync(); }
  return entries;
}
// A crash between publication and cleanup can leave exactly two names for one inode. Permit
// that case ONLY if the other name is an actual sibling staging file for this module/core.
function safeLinks(dir, stat, report, staging) {
  if (stat.nlink === 1n) return true;
  if (stat.nlink !== 2n) return false;
  const name = report ? /^\.suishouji-batch-[a-f0-9-]{36}\.tmp$/u : /^\.suishouji-[a-f0-9-]{36}\.tmp$/u;
  return (staging ?? entriesIn(dir).map(e=>e.name)).some(entry => {
    if (!name.test(entry)) return false;
    try { return sameFile(stat,fs.lstatSync(path.join(dir,entry),{bigint:true})); }
    catch(e) { if (e.code==='ENOENT') return false; throw e; }
  });
}
// Single bounded FD read, not a stream that can follow a growing file. Report retries compare
// the result byte-for-byte; cleanup of the publisher's temp link can change ctime, not mtime.
function readBytes(dir, name, limit, {report=false, prefixOnly=false, staging, charge, expectedDir}={}) {
  const base = assertDirectory(dir), file = path.join(dir,name);
  if (expectedDir && !sameFile(base,expectedDir)) throw error('ESTALE','扫描期间收件箱已被替换，请重新读取。');
  const stat = fs.lstatSync(file,{bigint:true});
  let safe=stat.isFile() && safeLinks(dir,stat,report,staging);
  if (!safe && report && stat.isFile() && stat.nlink===2n) {
    const now=fs.lstatSync(file,{bigint:true}); safe=sameFile(now,stat) && now.nlink===1n;
  }
  if (!safe) throw error('EUNSAFE','不处理指向其他位置的链接文件。');
  const stable=(a,b)=>report ? sameFile(a,b) && a.size===b.size && a.mtimeNs===b.mtimeNs : unchanged(a,b);
  if (!prefixOnly && stat.size > BigInt(limit)) throw error('EFILELIMIT',`文件超过 ${limit} 字节限制。`);
  if (path.relative(file,fs.realpathSync.native(file)) !== '') throw error('EUNSAFE','笔记路径已被重定向。');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    if (!stable(stat,fs.fstatSync(fd,{bigint:true}))) throw invalid();
    const length = stat.size > BigInt(limit) ? limit : Number(stat.size);
    if (charge) charge(length); // Charge a range scan's shared byte budget before reading.
    const bytes = Buffer.alloc(length);
    for (let offset=0; offset < bytes.length;) {
      const n = fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
      if (!n) throw invalid();
      offset += n;
    }
    if (!stable(stat,fs.fstatSync(fd,{bigint:true})) || !stable(stat,fs.lstatSync(file,{bigint:true})) ||
        !sameFile(base,assertDirectory(dir))) throw invalid();
    return {bytes,stat};
  } finally { fs.closeSync(fd); }
}
// Not a general YAML/Markdown parser. Only consume the ordered JSON scalars/array and exact
// structural separators written by core.cjs. Never use a search for the next arbitrary heading.
// The last newline before a closing fence is structural; every other byte in the raw is content.
function parseCapture(bytes,id) {
  let md;
  try { md=decodeUTF8.decode(bytes); } catch { throw invalid(); }
  const eol=md.startsWith('---\r\n')?'\r\n':'\n';
  let at=0;
  function line() {
    const end=md.indexOf(eol,at); if (end<0) throw invalid();
    const result=md.slice(at,end); at=end+eol.length; return result;
  }
  function expect(s) { if (line()!==s) throw invalid(); }
  function prop(key,array=false) {
    const s=line(), prefix=key+': ';
    if (!s.startsWith(prefix)) throw invalid();
    let v; try { v=JSON.parse(s.slice(prefix.length)); } catch { throw invalid(); }
    if (array ? !Array.isArray(v) || !v.every(x=>typeof x==='string') : typeof v!=='string') throw invalid();
    return v;
  }
  function block() {
    const open=line(), m=/^(`{3,})text$/u.exec(open); if (!m) throw invalid();
    const close=eol+m[1]+eol, end=md.indexOf(close,at); if (end<0) throw invalid();
    const value=md.slice(at,end); if (fenceWidth(value)!==m[1].length) throw invalid();
    at=end+close.length; return value;
  }
  expect('---'); if (prop('id')!==id) throw invalid(); const title=prop('title'),created=prop('created');
  if (!title.trim() || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(created) || !Number.isFinite(Date.parse(created))) throw invalid();
  prop('source'); prop('origin'); prop('tags',true);
  const v2 = md.startsWith(FORMAT_V2+eol,at); if (v2) expect(FORMAT_V2);
  expect('---'); expect('');
  if (v2) expect('# '+heading(title));
  else if (!line().startsWith('# ')) throw invalid(); // preserve the legacy reader's display-heading rule
  expect('');
  let remark='';
  if (v2 && !md.startsWith('## 原始摘录'+eol,at)) {
    const literal=block();
    if (!literal.startsWith(REMARK_PREFIX)) throw invalid();
    remark=literal.slice(REMARK_PREFIX.length); if (!remark.trim()) throw invalid();
    expect('');
  }
  expect('## 原始摘录'); expect(''); const raw=block();
  if (v2) expect(CAPTURE_END);
  else { expect(''); expect('## 我的想法'); expect(''); block(); } // v1 thoughts were private, even if labelled 备注：
  // Never search past these exact boundaries. Editor/AI sections are local, never new input.
  return {id,title,created,raw,remark};
}
function readCapture(dir,file,id,sendable,staging) {
  if (!safeSourceName(file,id)) throw invalid();
  const {bytes,stat}=readBytes(dir,file,MAX_NOTE,{staging});
  const capture=parseCapture(bytes,id);
  // Version 2.2 embeds are local suffixes, never parsed or dereferenced by the organizer.
  // A selected image-only capture reports a per-item skip BEFORE a model call is made.
  if (sendable && !capture.raw.trim() && !capture.remark.trim()) {
    throw error('ERAWLIMIT','没有可整理的原文或备注；图片不会发送给模型，也不会做 OCR。',id);
  }
  if (sendable && Buffer.byteLength(capture.raw,'utf8')+Buffer.byteLength(capture.remark,'utf8')>MAX_INPUT) {
    throw error('ERAWLIMIT','此笔记须有原文或备注，且两者 UTF-8 合计不能超过 32 KiB。',id);
  }
  return {capture,bytes,stat};
}
const skippable = e => ['ENOENT','ENOTCAPTURE','EUNSAFE','EFILELIMIT','ELOOP'].includes(e.code);
// Timestamp and ordinal are display names, not identity or sort keys. Inspect only a 40-byte
// prefix of strict dated *regular* siblings (never other Markdown or attachment directories).
// Legacy leaves already contain an ID hint, still verified against frontmatter on full read.
function captureIndex(dir) {
  const base=assertDirectory(dir), entries=entriesIn(dir), names=new Map();
  const staging=entries.filter(e=>e.isFile() && /^\.suishouji-[a-f0-9-]{36}\.tmp$/u.test(e.name)).map(e=>e.name);
  const dated=entries.filter(e=>e.isFile() && isDatedNoteName(e.name));
  if (dated.length>MAX_DATED_HEADS) throw directoryLimit();
  const remember=(id,name)=>names.set(id,names.has(id)?null:name); // null is an ambiguous identity, never pick a winner
  for (const e of entries) if (legacyName(e.name)) remember(e.name.slice(0,-3),e.name);
  for (const {name} of dated) {
    try {
      const {bytes}=readBytes(dir,name,ID_PREFIX_BYTES,{prefixOnly:true,staging});
      const m=/^---(\r?\n)id: "([0-7][0-9A-HJKMNP-TV-Z]{25})"\1/u.exec(bytes.toString('latin1'));
      if (m) remember(m[2],name);
    } catch (e) { if (!skippable(e)) throw e; }
  }
  if (!sameFile(base,assertDirectory(dir))) throw error('EUNSAFE','收件箱已改变。');
  return {names,staging};
}
function uniqueName(index,id) {
  if (!index.names.has(id)) throw error('ENOENT','收件箱中没有此 ID 的可识别笔记。',id);
  const file=index.names.get(id);
  if (!file) throw error('EAMBIGUOUS','收件箱中有多篇同 ID 的笔记，不能选择其中一篇。',id);
  return file;
}
function listNotes(cfg, candidateLimit) {
  const limit=validateCandidateLimit(candidateLimit), dir=getDirectory(cfg);
  let index; try { index=captureIndex(dir); } catch(e) { if(e.code==='ENOENT') return []; throw e; }
  const out=[], ids=[...index.names.keys()].filter(id=>index.names.get(id)).sort().reverse().slice(0,MAX_BATCH_CANDIDATES);
  for (const id of ids) {
    try { const {title,created}=readCapture(dir,index.names.get(id),id,false,index.staging).capture; out.push({id,title,created}); if(out.length===limit) break; }
    catch(e) { if (!skippable(e)) throw e; }
  }
  return out;
}
function readItem(cfg,id) {
  validID(id); const dir=getDirectory(cfg), index=captureIndex(dir), file=uniqueName(index,id);
  const {capture,bytes}=readCapture(dir,file,id,true,index.staging);
  return {...capture,file,digest:hash(bytes)};
}
function proposal(value) {
  const ok=(s,n)=>typeof s==='string' && s.length<=2*n && !!s.trim() && [...s].length<=n &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u.test(s);
  if (!value || !ok(value.title,120) || !ok(value.summary,2000) || !Array.isArray(value.tags) || value.tags.length>10 ||
      !Array.from(value.tags).every(x=>ok(x,40))) throw error('EBADSUGGESTION','建议必须包含有效的标题、摘要和标签。');
  return {title:value.title,summary:value.summary,tags:[...value.tags]};
}
function literal(s) { const fence='`'.repeat(fenceWidth(s)); return `${fence}text\n${s}\n${fence}`; }
function buildReport(batchId,items,v) {
  const lines=['---',`type: suishouji-batch-v${v}`,`batch_id: "${batchId}"`,'---','',`<!-- ssj-published-v${v}:${batchId} -->`,'',
    '# AI 批量整理','',`已确认 ${items.length} 条建议。原笔记未被改写，点击来源链接可查看摘录。`];
  for (const [index,{ref,file,digest,suggestion}] of items.entries()) {
    // v1 is only reconstructed to compare a previously published report. V2's local relative
    // link is an actual verified leaf (no vault-wide wikilink basename resolution).
    const record=v===1?{ref,digest,suggestion,batchId}:{ref,file,digest,suggestion,batchId};
    const data=Buffer.from(JSON.stringify(record),'utf8').toString('base64url');
    const link=v===1?`[[${ref}]]`:`[${file.slice(0,-3)}](./${encodeURIComponent(file)})`;
    lines.push('',`## ${index+1}. 整理建议`,'',`来源笔记：${link}`,`笔记 ID：\`${ref}\``,
      '',`<!-- ssj-merge-v${v}:${data} -->`,'','### 建议标题','',literal(suggestion.title),
      '','### 建议摘要','',literal(suggestion.summary),'','### 建议标签','',literal(suggestion.tags.join('，')));
  }
  return Buffer.from(lines.join('\n')+'\n','utf8');
}
function syncDir(dir) {
  if (process.platform==='win32') return; // Windows Node has no directory FlushFileBuffers handle.
  const fd=fs.openSync(dir,'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function publishBatch(cfg,batchId,items) {
  validID(batchId);
  if (!Array.isArray(items) || !items.length || items.length>MAX_ITEMS) throw error('EBATCHSIZE',`一次请确认 1 至 ${MAX_ITEMS} 篇。`);
  const picked=new Set();
  const confirmed=Array.from(items,it=>{
    const ref=validID(it?.id);
    if (picked.has(ref) || typeof it.digest!=='string' || it.digest.length!==64 || !DIGEST.test(it.digest) ||
        (it.file!==undefined && !safeSourceName(it.file,ref))) throw error('EBADSNAPSHOT','重复 ID 或无效的预览快照。',ref);
    picked.add(ref); return {ref,file:it.file,digest:it.digest,suggestion:proposal(it.suggestion)};
  });
  const dir=getDirectory(cfg), dirBefore=assertDirectory(dir), name=`整理-${batchId}.md`, file=path.join(dir,name);
  const bytes=confirmed.every(x=>x.file!==undefined) ? buildReport(batchId,confirmed,2) : null;
  const prior=confirmed.every(x=>x.file===undefined || legacyName(x.file)) ? buildReport(batchId,confirmed,1) : null;
  const result=existing=>({path:file,id:batchId,existing,count:confirmed.length});
  function existingReport() {
    try {
      const old=readBytes(dir,name,Math.max(bytes?.length||0,prior?.length||0),{report:true}).bytes;
      if (!(bytes && old.equals(bytes)) && !(prior && old.equals(prior))) throw error('EIDCONFLICT','整理页内容不同。');
    } catch(e) {
      if (e.code==='ENOENT') return null;
      if (!['EUNSAFE','ENOTCAPTURE','EFILELIMIT','EIDCONFLICT','ELOOP'].includes(e.code)) throw e;
      throw Object.assign(error('EIDCONFLICT','批次 ID 已被占用或整理页已被外部编辑，未覆盖文件。',batchId),{path:file});
    }
    syncDir(dir); return result(true);
  }
  const done=existingReport(); if (done) return done; // exact previous publication: nothing new to write
  if (!bytes) throw error('EBADSNAPSHOT','缺少原始文件名快照，请重新预览。');
  const tmp=path.join(dir,`.suishouji-batch-${randomUUID()}.tmp`), fd=fs.openSync(tmp,'wx',0o600);
  const tmpStat=fs.fstatSync(fd,{bigint:true});
  try {
    try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // Last content check BEFORE the no-replace commit. A stale source aborts the entire selected
    // subset; a caller can re-preview or explicitly confirm just other successful suggestions.
    const index=captureIndex(dir);
    const snapshots=confirmed.map(({ref,file,digest})=>{
      try {
        if (uniqueName(index,ref)!==file) throw stale(ref);
        const current=readCapture(dir,file,ref,true,index.staging);
        if (hash(current.bytes)!==digest) throw stale(ref);
        return {ref,file,stat:current.stat};
      } catch(e) { throw Object.assign(stale(ref),{cause:e}); }
    });
    for (const {ref,file,stat} of snapshots) {
      try { if (!unchanged(stat,fs.lstatSync(path.join(dir,file),{bigint:true}))) throw stale(ref); }
      catch(e) { throw Object.assign(stale(ref),{cause:e}); }
    }
    if (getDirectory(cfg)!==dir || !sameFile(dirBefore,assertDirectory(dir)) || !sameFile(tmpStat,fs.lstatSync(tmp,{bigint:true}))) {
      throw error('EUNSAFE','收件箱或临时文件已改变。');
    }
    try { fs.linkSync(tmp,file); }
    catch(e) { if(e.code==='EEXIST') { const concurrent=existingReport(); if(concurrent)return concurrent; } throw e; }
    syncDir(dir); return result(false);
  } finally {
    // Never remove a name replaced by an editor or a symlinked parent.
    try { if (sameFile(dirBefore,assertDirectory(dir)) && sameFile(tmpStat,fs.lstatSync(tmp,{bigint:true}))) fs.unlinkSync(tmp); }
    catch(e) { if(e.code!=='ENOENT') throw e; }
  }
}
// Range review shares exactly the legacy capture parser, link and directory guards. Load
// the new entry points on demand so either CJS module can be required independently.
module.exports={listNotes,readItem,publishBatch,
  rangeReadIO:Object.freeze({getDirectory,assertDirectory,entriesIn,readBytes,parseCapture,sameFile,unchanged,
    safeSourceName,legacyName,captureIndex,uniqueName,validID,hash,MAX_DATED_HEADS,MAX_INPUT,MAX_NOTE,directoryLimit}),
  listRange:(...args)=>require('./range-read.cjs').listRange(...args),
  catalogVault:(...args)=>require('./range-read.cjs').catalogVault(...args),
  revalidateSource:(...args)=>require('./range-read.cjs').revalidateSource(...args)};
