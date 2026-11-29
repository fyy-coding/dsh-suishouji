'use strict';

// Read-only, synchronous snapshots for an explicitly requested range. Never enumerate an
// attachment folder or read the contents of a knowledge note. All paths in the catalog are
// relative to the vault, all source leaves relative to the inbox, on every platform.
const fs = require('node:fs');
const path = require('node:path');
const {validateLocation} = require('./core.cjs');
const {isDatedNoteName} = require('./note-names.cjs');
const {validateCandidateLimit} = require('./batch-options.cjs');
const io = require('./batch.cjs').rangeReadIO;
const HEAD_BUDGET = 8 * 1024 * 1024, BODY_BUDGET = 32 * 1024 * 1024, HASH_LIMIT = 2 * 1024 * 1024;
const PREVIEW = 4096, FALLBACK = '随手记整理';
const MAX_CATALOG_ENTRIES = 4096, MAX_FOLDERS = 256, MAX_NOTES = 2048, MAX_DEPTH = 16;
const decoder = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true});
const ID_LINE = /^id: "([0-7][0-9A-HJKMNP-TV-Z]{25})"$/u;
const SHA = /^[0-9a-f]{64}$/u;
const error = (code,message) => Object.assign(new Error(message), {code});
const stale = () => error('ESTALE','笔记、目录或索引已改变或不可用，请重新读取并审核。');
const sourceStats = new WeakMap(), catalogs = new WeakMap();

// Date.parse rolls Feb 30 into March and converts offsets to UTC. Neither behaviour is
// correct for a range entered as wall-calendar days. Validate both inputs AND stored dates.
function validDay(s) {
  if (typeof s !== 'string' || s.length !== 10 || !/^\d{4}-\d\d-\d\d$/u.test(s)) return false;
  const y=Number(s.slice(0,4)), m=Number(s.slice(5,7)), d=Number(s.slice(8));
  const leap=y%4===0 && (y%100!==0 || y%400===0);
  return y>=1 && m>=1 && m<=12 && d>=1 && d<=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
}
function validCreated(s) {
  return typeof s==='string' && validDay(s.slice(0,10)) &&
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(s) && Number.isFinite(Date.parse(s));
}
function budget(max,what) {
  let used=0;
  return n=>{ if ((used+=n)>max) throw error('ERANGEIOLIMIT',`${what}超过单次安全读取上限，未返回不完整结果。请拆小日期范围或缩小收件箱后重试。`); };
}
function firstLines(bytes) {
  let start=0; const lines=[];
  for (let i=0;i<4;i++) {
    const end=bytes.indexOf(10,start); if(end<0) break;
    const cr=end>start && bytes[end-1]===13;
    try { lines.push(decoder.decode(bytes.subarray(start,end-(cr?1:0)))); }
    catch { lines.push(null); }
    start=end+1;
  }
  return lines;
}
function sourceHead(dir,file,staging,charge,base) {
  let previous;
  for (let limit=160;;limit=Math.min(io.MAX_NOTE,limit*4)) {
    const {bytes,stat}=io.readBytes(dir,file,limit,{prefixOnly:true,staging,charge,expectedDir:base});
    if(previous && !io.unchanged(previous,stat)) throw stale(); previous=stat;
    const [open,idLine,titleLine,createdLine]=firstLines(bytes);
    if(open!=='---') return {};
    const id=ID_LINE.exec(idLine)?.[1]; if(!id || !io.safeSourceName(file,id)) return {};
    if(createdLine!==undefined) {
      if(typeof createdLine!=='string' || !createdLine.startsWith('created: ')) return {id};
      let created,title; try {created=JSON.parse(createdLine.slice(9));} catch {return {id};}
      if(!validCreated(created)) return {id};
      try {if(titleLine?.startsWith('title: ')) title=JSON.parse(titleLine.slice(7));} catch { /* bad title: show a per-row issue */ }
      return {id,created,title:typeof title==='string' && title.trim()?title:id,stat};
    }
    if(titleLine===null || (titleLine!==undefined && !titleLine.startsWith('title: '))) return {id};
    if(BigInt(bytes.length)===stat.size) return {id};
    if(limit===io.MAX_NOTE) throw error('ERANGEIOLIMIT','摘录日期头超过安全读取上限，无法确定范围。请检查过长的标题后重试。');
  }
}
function preview(text) {
  // Don't leave half a surrogate at the end. The authoritative source is never rewritten.
  return text.slice(0,PREVIEW).replace(/[\uD800-\uDBFF]$/u,'');
}
function snapshot(dir,row,staging,charge,base) {
  const {id,file,title,created,stat}=row;
  const item={id,file,digest:'',created,title,raw:'',remark:''};
  const issue=(message,canArchive=false)=>Object.assign(item,{issue:message},canArchive?{}:{canArchive:false});
  if(stat.size>BigInt(HASH_LIMIT)) return issue('文件超过单篇安全读取上限（2 MiB），无法取得完整摘要；未送模型，也不能归档。');
  let bytes,current;
  try {
    ({bytes,stat:current}=io.readBytes(dir,file,HASH_LIMIT,{staging,charge,expectedDir:base}));
    if(!io.unchanged(stat,current)) return issue('笔记在扫描时已改变，请重新读取；未送模型，也不能归档。');
  } catch(e) {
    if(e.code==='ERANGEIOLIMIT') throw e;
    return issue('暂时无法安全读取整篇笔记，请重新读取；未送模型，也不能归档。');
  }
  item.digest=io.hash(bytes);
  if(bytes.length>io.MAX_NOTE) return issue('整篇 Markdown 超过安全解析上限（256 KiB），已取得文件摘要，但未送模型，也不能归档。');
  let capture;
  try {capture=io.parseCapture(bytes,id);} catch {return issue('摘录结构或编码已改变，不能安全提取原文；未送模型，也不能归档。');}
  if(capture.created!==created || capture.title!==title) throw stale();
  sourceStats.set(item,{dir,base,stat:current});
  const {raw,remark}=capture, n=Buffer.byteLength(raw)+Buffer.byteLength(remark);
  if((!raw.trim() && !remark.trim()) || n>io.MAX_INPUT) {
    item.raw=preview(raw); item.remark=preview(remark);
    const cut=item.raw.length!==raw.length || item.remark.length!==remark.length ? '（此处仅显示预览）':'';
    const why=(!raw.trim() && !remark.trim()) ? '没有文字原文或可整理的备注；图片不做 OCR' : `原文与备注共 ${n} UTF-8 字节，超过模型的 32 KiB 限额`;
    return issue(`${why}，未送模型${cut}；可手工归档。`,true);
  }
  item.raw=raw; item.remark=remark; return item;
}
function listRange(cfg,range,limit) {
  const cap=validateCandidateLimit(limit), {from,to}=range||{};
  if(!validDay(from)||!validDay(to)||from>to) throw error('EBADRANGE','请输入有效的起止日期（YYYY-MM-DD），开始日期不能晚于结束日期。');
  const dir=io.getDirectory(cfg); let base;
  try {base=io.assertDirectory(dir);} catch(e) {if(e.code==='ENOENT') return []; throw e;}
  const entries=io.entriesIn(dir), staging=entries.filter(e=>e.isFile() && /^\.suishouji-[a-f0-9-]{36}\.tmp$/u.test(e.name)).map(e=>e.name);
  const files=entries.filter(e=>e.isFile() && (io.legacyName(e.name)||isDatedNoteName(e.name)));
  if(staging.length>64) throw error('ELISTLIMIT','收件箱暂存文件超过 64 个，未开始读取；请检查收件箱后重试。');
  if(files.filter(e=>!io.legacyName(e.name)).length>io.MAX_DATED_HEADS) throw io.directoryLimit();
  const heads=budget(HEAD_BUDGET,'日期头总量'), bodies=budget(BODY_BUDGET,'范围内文件总量');
  const selected=[], seen=new Set(), ambiguous=new Set();
  // A legacy ID leaf occupies its identity even if the contents are malformed or a link;
  // the final publication's uniqueName() check applies the same conservative rule.
  const remember=id=>{if(seen.has(id)) ambiguous.add(id); else seen.add(id);};
  for(const e of entries) if(io.legacyName(e.name)) remember(e.name.slice(0,-3));
  for(const {name:file} of files) {
    let head;
    try {head=sourceHead(dir,file,staging,heads,base);} catch(e) {
      if(['ELOOP','EUNSAFE'].includes(e.code)) continue; // never follow even an ID-looking hard link
      if(['ENOENT','EACCES','EPERM','ENOTCAPTURE','EIO'].includes(e.code)) throw error('ERANGEUNREADABLE','无法安全核实部分摘录的日期，未返回不完整结果。请检查收件箱后重试。');
      throw e;
    }
    if(head.id && !io.legacyName(file)) remember(head.id);
    if(!head.created) continue;
    const day=head.created.slice(0,10); if(day<from || day>to) continue;
    selected.push({...head,file});
    if(selected.length>cap) throw error('ERANGELIMIT',`所选范围超过当前上限 ${cap} 条；未截取或提交任何条目，请拆小日期范围后重试。`);
  }
  if(selected.some(row=>ambiguous.has(row.id))) throw error('EAMBIGUOUS','所选范围包含重复 ID 的笔记，无法安全识别。请处理重复项后重试。');
  selected.sort((a,b)=>b.created.slice(0,10).localeCompare(a.created.slice(0,10)) || Date.parse(b.created)-Date.parse(a.created) || b.id.localeCompare(a.id));
  const result=selected.map(row=>snapshot(dir,row,staging,bodies,base));
  if(io.getDirectory(cfg)!==dir || !io.unchanged(base,io.assertDirectory(dir))) throw stale();
  return result;
}
function revalidateSource(cfg,source) {
  try {
    const {id,file,created,digest}=source;
    if(!io.safeSourceName(file,io.validID(id)) || typeof digest!=='string' || digest.length!==64 || !SHA.test(digest) || !validCreated(created)) throw stale();
    const dir=io.getDirectory(cfg), base=io.assertDirectory(dir), original=sourceStats.get(source);
    if(original && (original.dir!==dir || !io.sameFile(base,original.base))) throw stale();
    const index=io.captureIndex(dir); if(io.uniqueName(index,id)!==file) throw stale();
    const {bytes,stat}=io.readBytes(dir,file,io.MAX_NOTE,{staging:index.staging,expectedDir:base});
    if((original && !io.sameFile(original.stat,stat)) || io.hash(bytes)!==digest || io.parseCapture(bytes,id).created!==created ||
        io.getDirectory(cfg)!==dir || !io.sameFile(base,io.assertDirectory(dir))) throw stale();
    return true;
  } catch {throw stale();}
}

const special = /^(?:_?plugins?|obsidian|node_modules|_?attachments?|_?assets|_?images?|_?media|插件|附件)$/iu;
const device = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/iu;
function safeSegment(part) {
  const s=part.normalize('NFKC');
  return !!s && !s.startsWith('.') && s.trim()===s && !s.endsWith('.') && !/[\\/<>:"|?*\p{Cc}\p{Cf}\u2028\u2029\uD800-\uDFFF]/u.test(s) &&
    !/%[0-9a-f]{2}|~\d+(?:\.|$)/iu.test(s) && !device.test(s.split('.',1)[0].trimEnd()) && Buffer.byteLength(part)<=255;
}
const fold = s=>s.normalize('NFKC').toLowerCase();
function safeRelative(relative,inbox,note) {
  if(relative==='.') return !note;
  if(typeof relative!=='string' || !relative.length || relative.length>1024) return false;
  const parts=relative.split('/');
  if(parts.length>MAX_DEPTH || parts.some(p=>!safeSegment(p))) return false;
  const dirs=note?parts.slice(0,-1):parts;
  if(dirs.some(p=>special.test(fold(p)))) return false;
  if(typeof inbox==='string' && inbox) {
    const blocked=fold(inbox.replaceAll('\\','/')), name=fold(relative);
    if(name===blocked || name.startsWith(blocked+'/')) return false;
  }
  return !note || (parts.at(-1).length>3 && /\.md$/iu.test(parts.at(-1)));
}
const isSafeFolder=(relative,inbox)=>safeRelative(relative,inbox,false);
const isSafeNote=(relative,inbox)=>safeRelative(relative,inbox,true);
function fileStat(file) {
  const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile() || stat.nlink!==1n || path.relative(file,fs.realpathSync.native(file))!=='') return null;
  return stat;
}
// The visible catalog contains only strings. Its unexported identities are available to a
// confirming caller that retains the original object; they never enter the model or UI.
function verifyParents(s,relative) {
  try {
    const root=io.assertDirectory(s.vault);
    if(!io.sameFile(root,s.dirs.get('.'))) throw stale();
    let rel='';
    if(relative!=='.') for(const part of relative.split('/')) {
      rel=rel?rel+'/'+part:part;
      if(!s.dirs.has(rel) || !io.sameFile(io.assertDirectory(path.join(s.vault,rel)),s.dirs.get(rel))) throw stale();
    }
  } catch {throw stale();}
}
function verifyCatalogEntry(cfg,catalog,relative,{note=false}={}) {
  try {
    const s=catalogs.get(catalog), loc=validateLocation(cfg);
    if(!s || loc.vault!==s.vault || loc.inbox!==s.inbox || !(note?isSafeNote:isSafeFolder)(relative,loc.inbox)) throw stale();
    if(note) {
      verifyParents(s,path.posix.dirname(relative));
      const expected=s.files.get(relative), current=fileStat(path.join(s.vault,relative));
      if(!expected || !current || !io.sameFile(expected,current)) throw stale();
    } else if(relative===FALLBACK && s.missingFallback) {
      verifyParents(s,'.');
      try {io.assertDirectory(path.join(s.vault,FALLBACK));} catch(e) {if(e.code!=='ENOENT') throw e;}
    } else verifyParents(s,relative);
    return true;
  } catch {throw stale();}
}
function catalogVault(cfg) {
  const {vault,inbox}=validateLocation(cfg), root=io.assertDirectory(vault);
  const s={vault,inbox,dirs:new Map([['.',root]]),files:new Map(),missingFallback:false};
  const out={folders:['.'],notes:[],truncated:false}, queue=['.']; let count=0;
  // Reserve the dedicated target irrespective of filesystem enumeration order. A real file,
  // link, or inbox occupying that name defeats the fallback; its absence creates nothing.
  if(isSafeFolder(FALLBACK,inbox)) {
    try {s.dirs.set(FALLBACK,io.assertDirectory(path.join(vault,FALLBACK)));queue.push(FALLBACK);out.folders.push(FALLBACK);}
    catch(e) {if(e.code==='ENOENT'){s.missingFallback=true;out.folders.push(FALLBACK);} else if(!['EUNSAFE','ENOTDIR','ELOOP'].includes(e.code)) out.truncated=true;}
  }
  for(let i=0;i<queue.length;i++) {
    const parent=queue[i]; let d;
    try {
      verifyParents(s,parent); d=fs.opendirSync(path.join(vault,parent)); verifyParents(s,parent);
      for(let entry;(entry=d.readSync());) {
        if(++count>MAX_CATALOG_ENTRIES) {out.truncated=true;break;}
        const rel=parent==='.'?entry.name:parent+'/'+entry.name;
        if(entry.isSymbolicLink() || rel===FALLBACK) continue;
        if(rel.split('/').length>MAX_DEPTH) {out.truncated=true;continue;}
        if(entry.isDirectory() && isSafeFolder(rel,inbox)) {
          if(out.folders.length>=MAX_FOLDERS) {out.truncated=true;continue;}
          try {const st=io.assertDirectory(path.join(vault,rel));s.dirs.set(rel,st);out.folders.push(rel);queue.push(rel);}
          catch {out.truncated=true;}
        } else if(entry.isFile() && isSafeNote(rel,inbox)) {
          if(out.notes.length>=MAX_NOTES) {out.truncated=true;continue;}
          try {const st=fileStat(path.join(vault,rel));if(st){s.files.set(rel,st);out.notes.push(rel);}}
          catch {out.truncated=true;}
        }
      }
      verifyParents(s,parent);
    } catch(e) {
      if(e.code==='ESTALE' || e.code==='EUNSAFE' || parent==='.') throw stale();
      out.truncated=true;
    } finally {if(d) d.closeSync();}
    if(count>MAX_CATALOG_ENTRIES) break;
  }
  if(validateLocation(cfg).vault!==vault || !io.sameFile(root,io.assertDirectory(vault))) throw stale();
  out.folders.sort(); out.notes.sort(); catalogs.set(out,s); return out;
}
module.exports={listRange,catalogVault,revalidateSource,isSafeFolder,isSafeNote,verifyCatalogEntry};
