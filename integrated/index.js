import z from '@deepseek-ai/schemastery';
import en from './locale/en.json' with { type: 'json' };
import zh from './locale/zh.json' with { type: 'json' };
import { DEFAULT_BATCH_OPTIONS, MAX_BATCH_CANDIDATES } from './lib/batch-options.cjs';
import {createRuntime} from './lib/lifecycle.js';
import {registeredVault} from './lib/obsidian.js';
import {parseRange} from './lib/range-session.js';
export const name='suishouji-integrated';
export const inject=['commands'];
const actions=['capture','manual','settings','vault','batch','status'];
const hint='['+actions.join(' | ')+' | organize 上周 | organize YYYY-MM-DD YYYY-MM-DD | preview 上周 | review [status|stop|close]]';
export const Config = z.object({
  batchAiEnabled: z.boolean().default(DEFAULT_BATCH_OPTIONS.batchAiEnabled).volatile(),
  batchCandidateLimit: z.number().min(1).max(MAX_BATCH_CANDIDATES).step(1).default(DEFAULT_BATCH_OPTIONS.batchCandidateLimit).volatile(),
}).i18n({ en: en.settings, zh: zh.settings });
export function apply(ctx,config){
  // Cordis keeps these refs stable across live edits. Never freeze a startup snapshot.
  const runtime=createRuntime(ctx,()=>({batchAiEnabled:config.batchAiEnabled.get(),batchCandidateLimit:config.batchCandidateLimit.get()}));
  ctx.on('app-boot/config-reload',()=>runtime.configChanged());
  ctx.effect(()=>{runtime.start();return ()=>runtime.close();});
  const useVault=()=>runtime.selectRegisteredVault(registeredVault());
  ctx.commands.register({name:'suishouji',description:'随手记：导入当次剪贴板文字/图片、manual 恢复暂存或手写、settings 设置、vault 使用 Obsidian 已登记仓库、batch 生成摘要、organize 按时间 AI 分类、preview 手动预览、review 打开网页、status 状态',input:{hint},recordInput:false,
    async handler({rawInput}){const action=rawInput.trim()||'capture';try{
      const range=/^(organize|preview)\s+(.+)$/u.exec(action);if(range){const {from,to}=parseRange(range[2]);return {kind:'success',text:await runtime.beginRange(from,to,range[1]==='preview')};}
      const review=/^review(?:\s+(status|stop|close))?$/u.exec(action);if(review)return {kind:'success',text:await runtime.reviewCommand(review[1]||'open')};
      if(!actions.includes(action))return {kind:'error',text:'用法：/suishouji '+hint+'。不接收正文或路径。'};
      return {kind:'success',text:await (action==='vault'?useVault():runtime.command(action))};}catch(e){return {kind:'error',text:e.message||'随手记操作失败。'};}}});
  const tools=ctx.get('tools');if(!tools)return;
  const none={type:'object',properties:{},additionalProperties:false};const output={schema:{type:'string'},render:(_args,v)=>[{type:'text',text:String(v)}]};
  tools.register({name:'suishouji_plugin_status',description:'查看随手记实际热键、仓库是否已选、有无草稿，以及批量 AI 开关和清单上限。不读取剪贴板、正文或调用模型。',parameters:none,output,async execute(){return runtime.status();},isConcurrencySafe:()=>true});
  tools.register({name:'suishouji_review_range',description:'仅当用户明确要求整理某段时间已保存的随手记时，按笔记创建当地日期（含两端）启动 DSH 模型批量分类并在本机浏览器弹出可修改的 HTML 审阅页。用户未给范围且无法确定时先询问；咨询、开发或演示本功能不等于授权整理。明确说只预览/不使用 AI 时 manualOnly=true。仅传日期，不传路径或正文；结果只有状态，不能代替用户确认写入。',parameters:{type:'object',properties:{from:{type:'string',description:'起日 YYYY-MM-DD'},to:{type:'string',description:'止日 YYYY-MM-DD'},manualOnly:{type:'boolean',description:'只打开审阅，不调用模型'}},required:['from','to'],additionalProperties:false},output,async execute(args){if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['from','to','manualOnly'].includes(k))||('manualOnly' in args&&typeof args.manualOnly!=='boolean'))throw Error('范围请求只接受起止日期及可选的手动预览开关。');return runtime.beginRange(args.from,args.to,args.manualOnly===true);},isConcurrencySafe:()=>false});
  // User-initiated narrowed configuration only. No supplied path, vault writes, note content or clipboard access.
  tools.register({name:'suishouji_use_obsidian_vault',description:'仅在用户明确要求设置随手记的 Obsidian 仓库时使用。采用 Obsidian 已登记且标记打开的唯一仓库（或唯一登记仓库）。只改本插件的仓库配置，保留草稿、收件箱和热键。候选不唯一则不更改。',parameters:none,output,async execute(){return useVault();},isConcurrencySafe:()=>false});
}
