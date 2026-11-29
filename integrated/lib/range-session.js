// One explicitly requested range, entirely in Host memory. Model proposals are not writes.
import {listRange,catalogVault,revalidateSource} from './range-read.cjs';
import {archiveOne as publish} from './range-archive.cjs';
import {serveReview} from './range-web.js';

const DEFAULT_FOLDER='随手记整理';
const fail=(text)=>({error:text});
const userError=(e,fallback)=>e?.syscall||e?.path||!e?.message||!/[\u3400-\u9fff]/u.test(e.message)?fallback:String(e.message).slice(0,240);
const nowLocal=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
export function checkDates(from,to){
  const ok=s=>{if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(s)||s<'0001')return false;
    const d=new Date(s+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;};
  if(!ok(from)||!ok(to)||from>to)throw Error('请输入有效的起止日期，如 2026-11-01 2026-11-29（含两端）。');
  return {from,to};
}
export function parseRange(text,now=new Date()){
  const t=text.trim(), today=nowLocal(now),offset=n=>{const d=new Date(now);d.setDate(d.getDate()+n);return nowLocal(d);};
  if(t==='今天')return {from:today,to:today};if(t==='昨天')return {from:offset(-1),to:offset(-1)};
  const monday=(now.getDay()+6)%7;
  if(t==='本周')return {from:offset(-monday),to:today};if(t==='上周')return {from:offset(-monday-7),to:offset(-monday-1)};
  const recent=/^(?:最近|近)\s*([1-9]\d{0,2})\s*天$/u.exec(t);if(recent)return {from:offset(1-Number(recent[1])),to:today};
  const m=/^(\d{4}-\d{2}-\d{2})(?:(?:\s+|\s*(?:至|到|\.\.)\s*)(\d{4}-\d{2}-\d{2}))?$/u.exec(t);
  return checkDates(m?.[1],m?.[2]||m?.[1]);
}
const modelWhy={NO_MODEL:'没有可用的 DSH 默认模型。',RATE:'模型限流或额度不足。',AUTH:'模型授权不可用。',UNAVAILABLE:'模型服务不可用。',TIMEOUT:'本条生成超时。',FORMAT:'模型建议格式不正确。',SIZE:'文字超过模型输入限额。',MODEL:'模型调用失败。'};
export async function createRangeReview({cfg,from,to,limit,readOptions,propose,archiveOne=publish,openBrowser=false,openOnReady=false,checkLocation=()=>true,onClose=()=>{}}){
  checkDates(from,to);
  const records=listRange(cfg,{from,to},limit), catalog=records.length?catalogVault(cfg):{folders:['.'],notes:[],truncated:false};
  const rows=new Map(records.map(s=>[s.id,{source:s,progress:s.issue?'skipped':'pending',message:s.issue||'',savedFile:'',edit:{title:s.title,body:s.raw||s.remark||'',folder:catalog.folders.includes(DEFAULT_FOLDER)?DEFAULT_FOLDER:'.',project:'',tags:[],links:[]}}]));
  let phase='ready',notice='',alive=true,run=null,applying=false,web=null,autoPopup=openOnReady;
  const size=x=>Buffer.byteLength(JSON.stringify(x));
  // Reserve space for bounded model outputs and row feedback BEFORE any paid call. Leave
  // margin beneath the authenticated 48 MiB response cap; different applies may grow edits.
  const stateCap=45*1024*1024, modelReserve=64*1024;
  const summary=()=>({from,to,phase,total:rows.size,suggested:[...rows.values()].filter(r=>r.progress==='suggested').length,saved:[...rows.values()].filter(r=>r.progress==='saved').length,notice,alive});
  function state(){return {...summary(),truncated:catalog.truncated,folders:catalog.folders,notes:catalog.notes,rows:[...rows.values()].map(({source:s,progress,message,savedFile,edit})=>({id:s.id,title:s.title,created:s.created,raw:s.raw,remark:s.remark,issue:s.issue||'',canArchive:!!s.digest&&s.canArchive!==false,progress,message,savedFile,edit}))};}
  if(size(state())+rows.size*modelReserve>stateCap)throw Error('范围过大，审阅页无法完整显示，请缩小日期范围；未调用模型或写入文件。');
  function check(){if(!alive||!checkLocation())throw Error('审阅已结束或仓库设置已改变，请重新发起。');}
  function cancel(){if(run){run.abort();phase='cancelled';notice='已停止后续模型请求。已完成的建议仍可手动审阅。';}return {ok:true};}
  function shutdown(){if(!alive)return;alive=false;autoPopup=false;cancel();rows.clear();catalog.notes.length=0;catalog.folders.length=0;onClose();}
  async function open(){check();await web.open();autoPopup=false;}
  async function generate(popup=false){
    if(popup===true)autoPopup=true;
    check();const opts=readOptions();if(!opts.batchAiEnabled)return fail('批量 AI 已关闭。仍可手动填写并确认归档。');
    if(rows.size>opts.batchCandidateLimit)return fail('范围内条数超过当前候选上限，请缩小日期范围。');
    if(applying)return fail('正在确认归档，请等写入完成再生成。');if(run)return {ok:true};
    const todo=[...rows.values()].filter(r=>!r.source.issue&&!['saved','suggested'].includes(r.progress));
    if(!todo.length){phase='review';notice=rows.size?'没有需要生成的文字，可手动编辑。':'这个时间范围没有可识别的随手记。';if(autoPopup)await open();return {ok:true};}
    const ctl=new AbortController();run=ctl;phase='running';notice='正在生成建议，尚未写入归档。';
    void (async()=>{try{for(const row of todo){
      if(!alive||ctl.signal.aborted)break;
      web.activity(); // legitimate model work renews the idle timer, never the hard lifetime
      if(!alive)break;
      if(!checkLocation()||!readOptions().batchAiEnabled||rows.size>readOptions().batchCandidateLimit){cancel();break;}
      try{revalidateSource(cfg,row.source);}catch{row.progress='failed';row.message='来源已改变或无法核实，本条未发送。请重新选择时间范围。';continue;}
      row.progress='working';row.message='';const deadline=AbortSignal.timeout(60000);const signal=AbortSignal.any([ctl.signal,deadline]);
      try{const suggestion=await propose(row.source,catalog,signal);signal.throwIfAborted();if(!alive||!checkLocation()||!readOptions().batchAiEnabled){cancel();break;}row.edit=suggestion;row.progress='suggested';}
      catch(e){if(ctl.signal.aborted){row.progress='pending';break;}const code=deadline.aborted?'TIMEOUT':e?.code;
        row.progress='failed';row.message=modelWhy[code]||modelWhy.MODEL;
        if(!['FORMAT','SIZE'].includes(code)){notice=row.message+' 已停止后续请求；可重试未完成项，或手动填写。';break;}}
      await new Promise(resolve=>setImmediate(resolve));
    }}catch{notice='本次整理中断，可手动处理或重新生成。';}finally{
      if(run===ctl)run=null;
      if(alive){for(const r of rows.values())if(r.progress==='working')r.progress='pending';
        if(phase==='running'){phase='review';if(notice.startsWith('正在'))notice='建议已准备好。核对并勾选后，才会写入归档。';}
        if(autoPopup)try{await open();}catch{notice+=' 浏览器未能自动打开，请输入 /suishouji review 重开。';}}
    }})();return {ok:true};
  }
  async function dispatch(action,body){try{
    check();if(action==='state')return state();if(action==='cancel')return cancel();if(action==='generate')return await generate();
    if(action!=='apply')return fail('不支持此操作。');if(run)return fail('生成还在进行；请先停止或等它完成。');
    const items=body?.items;if(!Array.isArray(items)||!items.length||items.length>rows.size||new Set(items.map(x=>x?.id)).size!==items.length||items.some(x=>!x||!rows.has(x.id)))return fail('请选择本次范围内的不重复条目。');
    if(applying)return fail('已有确认正在处理，请稍后查看结果。');
    const available=stateCap-size(state())-[...rows.values()].filter(r=>!r.source.issue&&!['saved','suggested'].includes(r.progress)).length*modelReserve;
    if(items.reduce((n,it)=>n+Math.max(0,size(it)-size(rows.get(it.id).edit))+4096,0)>available)return fail('编辑后的审阅数据过大，请缩短归档正文或拆小日期范围；此次未写入。');
    applying=true;try{let done=0,skipped=0,errors=0;
    for(const it of items){const r=rows.get(it.id);if(r.progress==='saved'){skipped++;continue;}
      try{check();if(!r.source.digest||r.source.canArchive===false)throw Error('原始文件无法核实，请先在收件箱检查。');
        const {title,body,folder,project,tags,links}=it;const edit={title,body,folder,project,tags,links};
        const result=archiveOne(cfg,r.source,edit,catalog);r.edit=edit;r.savedFile=result.file;r.progress='saved';r.message=result.existing?'内容相同，未重复创建。':'已按确认内容归档。';done++;}
      catch(e){errors++;r.progress='failed';r.message=userError(e,'未归档。请检查目标目录、来源是否改变或写入权限。');}}
    phase='review';notice=`本次确认：归档 ${done} 条，已完成 ${skipped} 条，失败 ${errors} 条。原笔记未改动。`;return state();}finally{applying=false;}
  }catch(e){return fail(userError(e,'无法进行本次操作，请重新打开审阅。'));}}
  web=await serveReview({dispatch,onClose:shutdown,openBrowser:false});
  if(openBrowser)try{await open();}catch(e){await web.close();throw e;}
  return {get url(){return web.url;},summary,generate,dispatch,open,cancel,async close(){shutdown();await web.close();}};
}
