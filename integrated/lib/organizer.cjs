'use strict';
// Ephemeral view model only: no background job queue, no unsolicited scans or model calls.
const {newDraft}=require('./core.cjs');
function organizer(io,send,onChange){
 let list=[],entries=[],batchId='',controller=null,generation=0,batchNotice='',report='';
 const emit=()=>onChange();
 function publicState(){return {list,results:entries.map(({id,title,suggestion,error})=>({id,title,suggestion,error})),running:!!controller,batchNotice,report};}
 function cancel(){generation++;if(controller)controller.abort();controller=null;}
 function reset(){cancel();list=[];entries=[];report='';batchId='';batchNotice='';}
 function open(loc,refresh=false){if(refresh||!list.length){if(controller)throw Error('请先停止本批请求。');list=io.listNotes(loc);}return publicState();}
 function checked(ids,allowed){if(!Array.isArray(ids)||!ids.length||ids.length>6||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!allowed.some(n=>n.id===id)))throw Error('请选择列表中的 1–6 条摘录。');return ids;}
 async function generate(loc,selection){
   if(controller)throw Error('已有一批正在整理。');const ids=checked(selection,list), gen=++generation, ctl=new AbortController();controller=ctl;report='';entries=[];batchId=newDraft().id;
   try{for(const [i,id] of ids.entries()){
     if(ctl.signal.aborted||gen!==generation)break;batchNotice=`正在整理 ${i+1}/${ids.length}，可停止后续请求`;emit();
     try{const item=io.readItem(loc,id);const suggestion=await send({raw:item.raw,remark:item.remark},ctl.signal);if(ctl.signal.aborted||gen!==generation)break;
       // Keep the leaf and digest local: never expose them to the model or renderer.
       entries.push({id:item.id,title:item.title,digest:item.digest,file:item.file,suggestion});
     }catch(e){if(ctl.signal.aborted||gen!==generation)break;entries.push({id,title:list.find(x=>x.id===id)?.title||id,error:e.message});
       if(['UNAVAILABLE','AUTH','NO_MODEL','RATE','BUSY','DISABLED'].includes(e.code)){batchNotice='已停止剩余请求（模型或额度不可用）。';break;}}
   }}finally{if(gen===generation){controller=null;if(!batchNotice.startsWith('已停止'))batchNotice='已结束。只有勾选并确认发布的建议才会写入。';emit();}}
 }
 function stop(){if(controller){cancel();batchNotice='已停止，可确认先前成功的条目。';emit();}}
 function publish(loc,ids){if(controller)throw Error('请等到整理结束或停止后再确认。');if(report)throw Error('本批已发布，请勿重复确认。');const good=entries.filter(x=>x.suggestion),choice=checked(ids,good);const out=io.publishBatch(loc,batchId,good.filter(x=>choice.includes(x.id)));report=out.path;batchNotice='已写入批次整理页，原笔记未修改。';emit();return out;}
 return {publicState,open,generate,publish,stop,reset};
}
module.exports={organizer};
