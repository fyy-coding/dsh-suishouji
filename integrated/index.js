import {createRuntime} from './lib/lifecycle.js';
import {registeredVault} from './lib/obsidian.js';
export const name='suishouji-integrated';
export const inject=['commands'];
const actions=['capture','manual','settings','vault','batch','status'];
const hint='['+actions.join(' | ')+']';
export function apply(ctx){
  const runtime=createRuntime(ctx);
  ctx.effect(()=>{runtime.start();return ()=>runtime.close();});
  const useVault=()=>runtime.selectRegisteredVault(registeredVault());
  ctx.commands.register({name:'suishouji',description:'随手记：导入当次剪贴板文字/图片、manual 恢复暂存或手写、settings 设置、vault 使用 Obsidian 已登记仓库、batch 整理、status 状态',input:{hint},recordInput:false,
    async handler({rawInput}){const action=rawInput.trim()||'capture';if(!actions.includes(action))return {kind:'error',text:'用法：/suishouji '+hint+'。不接收正文或路径。'};
      try{return {kind:'success',text:await (action==='vault'?useVault():runtime.command(action))};}catch(e){return {kind:'error',text:e.message||'随手记操作失败。'};}}});
  const tools=ctx.get('tools');if(!tools)return;
  const none={type:'object',properties:{},additionalProperties:false};const output={schema:{type:'string'},render:(_args,v)=>[{type:'text',text:String(v)}]};
  tools.register({name:'suishouji_plugin_status',description:'查看随手记插件当前生效的热键、仓库配置和有无草稿。不读取剪贴板、正文或调用模型。',parameters:none,output,async execute(){return runtime.status();},isConcurrencySafe:()=>true});
  // User-initiated narrowed configuration only. No supplied path, vault writes, note content or clipboard access.
  tools.register({name:'suishouji_use_obsidian_vault',description:'仅在用户明确要求设置随手记的 Obsidian 仓库时使用。采用 Obsidian 已登记且标记打开的唯一仓库（或唯一登记仓库）。只改本插件的仓库配置，保留草稿、收件箱和热键。候选不唯一则不更改。',parameters:none,output,async execute(){return useVault();},isConcurrencySafe:()=>false});
}
