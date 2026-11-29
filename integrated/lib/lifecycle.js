import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createState } from './state.cjs';
import { normalizeBatchOptions, AI_DISABLED } from './batch-options.cjs';
import { suggestWithHost, safeCode } from './model.js';
import {createRangeReview,checkDates} from './range-session.js';
import {propose} from './range-ai.js';
const require=createRequire(import.meta.url);
const root=fileURLToPath(new URL('../',import.meta.url));
// 8 MiB PNG (base64) plus worst-case escaped 512 KiB text and envelope.
const limit=16*1024*1024;
const later=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();});
const known={NO_MODEL:'未配置可用的默认模型。',RATE:'模型额度不足或暂时限流。',MODEL:'模型调用失败，请检查连接或模型设置。',CANCELLED:'本次请求已停止。',FORMAT:'模型未返回有效的整理建议。',SIZE:'选中的摘录太长。',TIMEOUT:'等待模型超时。'};
function home(ctx){
  if(Object.hasOwn(process.env,'SUISHOUJI_PLUGIN_TEST_HOME')){
    const h=process.env.SUISHOUJI_PLUGIN_TEST_HOME;
    if(!path.isAbsolute(h)||/^[/\\]{2}/.test(h))throw Error('TEST_HOME');
    return path.resolve(h);
  }
  const profile=ctx.get('profileContext')?.dir; // DSH scope, not an agent-shell environment variable.
  if(!profile||!path.isAbsolute(profile))throw Error('PROFILE');
  return path.join(profile,'data','suishouji-integrated');
}
function binary(){
  const target=`${process.platform}-${process.arch}`;
  if(!['win32-x64','darwin-arm64','darwin-x64'].includes(target))throw Error('PLATFORM');
  const name=`bin/${target}/CaptureWindow${process.platform==='win32'?'.exe':''}`;
  const file=path.join(root,name), inventory=JSON.parse(fs.readFileSync(path.join(root,'lib/native-hashes.json'),'utf8'));
  if(!fs.lstatSync(file).isFile()||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==inventory[name])throw Error('BINARY');
  return file;
}
// A SQLite RESERVED file lock, not a note database. The OS drops it when the Host dies;
// no shell, listener, pidfile cleanup or process probing is necessary.
function lock(h){
  fs.mkdirSync(h,{recursive:true,mode:0o700}); if(!fs.lstatSync(h).isDirectory())throw Error('HOME');
  const file=path.join(h,'host-lock.sqlite');
  try{if(!fs.lstatSync(file).isFile())throw Error('HOME');}catch(e){if(e.code!=='ENOENT')throw e;}
  const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(file,{allowExtension:false});
  try {db.exec('BEGIN IMMEDIATE');return ()=>db.close();} catch(e){db.close();throw Error('LOCK');}
}
const reason=code=>({PLATFORM:'本机架构不在此包支持范围。',PROFILE:'未检测到桌面 profile。',LOCK:'本 profile 已有实例或数据目录不可写。',BINARY:'组件未通过完整性校验，请重新安装插件。',DATA:'不能读取插件配置或草稿，原文件未被覆盖。',READY:'原生组件启动未在限时内完成。',PROTO:'原生组件通信异常。',GONE:'原生组件已退出。'}[code]||'组件文件不可用或数据目录无权限。');
export function createRuntime(ctx,readConfig){
  const getBatchOptions=()=>normalizeBatchOptions(readConfig());
  let current=null,closed=false,last='尚未启动。';
  let review=null,opening=false;
  const reviewSummary=()=>{const s=review?.summary();return !s?.alive?'当前没有范围审阅。':`${s.from} 至 ${s.to}：共 ${s.total} 条，已归档 ${s.saved} 条。${s.phase==='running'?'正在生成；完成后自动打开本机审阅页。':s.notice||'建议仅供审阅，尚未自动写入。'}`;};
  async function reviewCommand(action){
    if(action==='status')return reviewSummary();
    if(!review?.summary().alive)throw Error('当前没有可打开的范围审阅。请说“整理上周的随手记”，或输入 /suishouji organize 上周。');
    if(action==='close'){await review.close();return '已结束此审阅；未确认的内容没有写入。';}
    if(action==='stop'){review.cancel();return '已请求停止模型生成。可用 /suishouji review 查看并手动处理。';}
    try{await review.open();return '已请求打开本机 HTML 审阅页。';}catch{throw Error('本机浏览器未能打开。请检查默认浏览器，再用 /suishouji review 重试。');}
  }
  async function beginRange(from,to,manual=false){
    checkDates(from,to);if(opening)throw Error('正在准备范围审阅，请稍候。');
    if(review?.summary().alive){const s=review.summary();if(s.from===from&&s.to===to){if(!manual&&s.phase==='ready'&&getBatchOptions().batchAiEnabled){const res=await review.generate(true);if(res?.error)throw Error(res.error);return reviewSummary();}return reviewSummary()+' 用 /suishouji review 打开当前审阅；不会重复发给模型。';}throw Error('另一个日期范围仍在审阅中；先用 /suishouji review 检查，或用 /suishouji review close 放弃未确认的建议，再开始新范围。');}
    opening=true;let candidate;
    try{const r=current||start();if(!r||!(await r.ready)||r.ended||closed)throw Error(getStatus());
      const cfg=r.state.reviewLocation(),opts=getBatchOptions();
      const checkLocation=()=>{try{if(closed||current!==r||r.ended)return false;const c=r.state.reviewLocation();return cfg.vault===c.vault&&cfg.inbox===c.inbox;}catch{return false;}};
      candidate=await createRangeReview({cfg,from,to,limit:opts.batchCandidateLimit,readOptions:getBatchOptions,checkLocation,
        propose:(source,catalog,signal)=>propose(ctx,source,catalog,signal),openOnReady:!manual&&opts.batchAiEnabled,onClose:()=>{if(candidate===review)review=null;}});
      if(!checkLocation()){await candidate.close();throw Error('仓库或插件状态已改变，请重试。');}
      review=candidate;const {total}=review.summary();if(!total){await candidate.close();return `${from} 至 ${to} 没有可识别的随手记；未调用模型或写入文件。`;}
      if(manual||!opts.batchAiEnabled){await reviewCommand('open');return `${from} 至 ${to} 共 ${total} 条，已请求打开本机审阅页。未调用模型。`;}
      const result=await candidate.generate();if(result?.error)throw Error(result.error);
      return `${from} 至 ${to} 共 ${total} 条；完成后会打开本机 HTML 审阅页。未确认前不写入；/suishouji review 可查看进度。`;
    }catch(e){if(e?.syscall||e?.path||!/[\u3400-\u9fff]/u.test(e?.message||''))throw Error('未能准备范围审阅。请检查收件箱、默认浏览器或本机文件权限。');throw e;}finally{opening=false;}
  }
  const getStatus=()=>{
    const s=current?.state?.status();const active=!!current?.handshake&&!current.ended;
    const {batchAiEnabled,batchCandidateLimit}=getBatchOptions();
    return `随手记 ${require('../package.json').version} 已启用；批量 AI：${batchAiEnabled?'开启（仅手动生成）':'关闭'}；批量候选上限：${batchCandidateLimit}；`+(!active?(current&&!current.ended?'正在启动。':last+' 在插件管理中重新启用，或输入 /suishouji manual 重试。'):
      `小窗已就绪；实际热键：${s.activeKey||'未注册（冲突或系统保留）'}；${s.configured?'已选择笔记库':'尚未选择笔记库'}；未保存草稿：${s.pending?'有':'无'}。`+(s.activeKey?'':' 可用 /suishouji settings 更换。')+(!s.configured?' 首次使用可输入 /suishouji settings。':''));
  };
  function start(){
    if(closed||current)return current;
    let unlock=null,r=null,errcode='';
    try{
      const file=binary(),h=home(ctx); unlock=lock(h);
      let signalReady,settle;
      r={handshake:false,ended:false,ready:new Promise(f=>signalReady=f),end:new Promise(f=>settle=f)};current=r;
      const child=r.child=spawn(file,['--dsh-managed-v1'],{cwd:path.dirname(file),shell:false,detached:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env:safeEnv()});
      // Do not use a model's shell/execution-world provider: this view belongs to the *local Desktop*.
      const send=x=>{if(r.ended||!child.stdin.writable)throw Error('原生小窗已关闭。');const line=JSON.stringify(x)+'\n';if(Buffer.byteLength(line)>limit||child.stdin.writableLength>2*limit)throw Error('小窗消息过大或忙，请稍后再试。');child.stdin.write(line);};
      const stop=code=>{if(r.ended)return;errcode=code;child.stdin.destroy();child.kill();};
      const finish=()=>{if(r.ended)return;r.ended=true;clearTimeout(timer);signalReady(false);try{r.state?.dispose();}catch{}finally{try{unlock();}catch{}}if(current===r){current=null;last=reason(errcode||'GONE');}settle();};
      const timer=setTimeout(()=>{if(!r.handshake)stop('READY');},12000);timer.unref();
      child.once('close',finish);child.once('error',()=>{errcode='BINARY';});child.stdin.on('error',()=>stop('GONE'));child.stdout.on('error',()=>stop('GONE'));
      const decoder=new TextDecoder('utf-8',{fatal:true});let parts=[],count=0;
      child.stdout.on('data',chunk=>{if(r.ended||errcode)return;try{
        for(let pos=0;pos<chunk.length;){const nl=chunk.indexOf(10,pos),end=nl<0?chunk.length:nl;const slice=chunk.subarray(pos,end);count+=slice.length;if(count>limit)throw Error('frame');parts.push(slice);
          if(nl<0)break;const text=decoder.decode(Buffer.concat(parts,count));parts=[];count=0;pos=nl+1;
          if(!text.trim())continue;const evt=JSON.parse(text);if(typeof evt?.t!=='string')throw Error('frame');
          if(closed && evt.t==='drained'){r.drainAck?.();continue;}
          if(closed && evt.t!=='patch')continue; // during a clean drain accept edits, never new user actions
          if(!r.handshake&&evt.t!=='key')throw Error('order');
          try{r.state.onMessage(evt);}catch(e){send({t:'error',message:e.message||'操作未完成，草稿保留。'});}
          if(!r.handshake&&evt.t==='key'&&r.state.status().state!=='starting'){r.handshake=true;clearTimeout(timer);signalReady(true);}
        }
      }catch{stop('PROTO');}});
      try{
        r.state=createState({home:h,platform:process.platform,send,getBatchOptions,suggest:async(input,signal)=>{
          const timer=AbortSignal.timeout(60000), bounded=AbortSignal.any([signal,timer]);
          try{return await suggestWithHost(ctx,input,bounded);}catch(e){const code=timer.aborted?'TIMEOUT':safeCode(e);throw Object.assign(Error(known[code]||'整理服务暂不可用。'),{code});}
        }});r.state.init();
      }catch{stop('DATA');}
      return r;
    }catch(e){if(!r?.child){try{unlock?.();}catch{}current=null;last=reason(e.message);return null;}errcode='GONE';r.child.kill();return r;}
  }
  return {start,status:getStatus,beginRange,reviewCommand,configChanged(){if(!closed){current?.state?.configChanged();const s=review?.summary(),o=getBatchOptions();if(s&&(!o.batchAiEnabled||s.total>o.batchCandidateLimit))review.cancel();}},async selectRegisteredVault(vault){
    const r=current||start();if(!r||!(await r.ready)||r.ended||closed)throw Error(getStatus());
    r.state.selectRegisteredVault(vault);return '仓库已设置；位置见 /suishouji settings。';
  },async command(action){
    if(action==='status')return getStatus();const r=current||start();if(!r||!(await r.ready)||r.ended||closed)throw Error(getStatus());r.state.command(action);
    return ({capture:'已请求打开随手记，读取本次剪贴板。',manual:'已请求手动记录，不读取剪贴板。',settings:'已请求打开随手记设置。',batch:getBatchOptions().batchAiEnabled?'已请求打开已存摘录；未调用模型。':AI_DISABLED})[action];
  },async close(){closed=true;const r=current;await review?.close();if(!r||r.ended)return;
    if(r.handshake && r.child.stdin.writable){try{const ack=new Promise(f=>r.drainAck=f);r.child.stdin.write('{"t":"drain"}\n');await Promise.race([ack,r.end,later(900)]);}catch{}}
    try{r.child.stdin.end('{"t":"quit"}\n');}catch{}await Promise.race([r.end,later(1800)]);if(!r.ended){r.child.kill('SIGKILL');await Promise.race([r.end,later(1500)]);}}};
}
function safeEnv(){const allow=['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','TEMP','TMP','HOME','TMPDIR','LANG','LC_ALL','PATH','__CF_USER_TEXT_ENCODING','AppleLocale'];return Object.fromEntries(allow.filter(k=>typeof process.env[k]==='string').map(k=>[k,process.env[k]]));}
