// Optional: run in DSH Desktop's Electron-as-Node ONLY. No real profile/credentials.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {createRequire} = require('node:module');
async function main() {
  if (process.env.ELECTRON_RUN_AS_NODE!=='1' || !process.versions.electron || !path.isAbsolute(process.env.DSH_INSTALL_DIR||'')) throw Error('Requires DSH Desktop as Node and absolute DSH_INSTALL_DIR');
  const {suggestWithHost} = await import(pathToFileURL(path.resolve(__dirname,'../integrated/lib/model.js')));
  const load = createRequire(path.join(process.env.DSH_INSTALL_DIR,'package.json'));
  const {Context} = load('@deepseek-ai/cordis');
  const {default:Llm,LlmAdapter} = load('@deepseek-ai/dsh-llm');
  const DefaultModel = load('@deepseek-ai/dsh-agent-default-model').default;
  const ctx=new Context(), abort=new AbortController(), input={raw:'  已确认生成的测试原文\n\t不含用户数据',remark:'重点是会议日期，而不是预算'}, expected={title:'离线标题',summary:'已确认的摘录',tags:['测试']};let calls=0;
  class Offline extends LlmAdapter {async *stream(o){
    calls++;assert.equal(o.model,'fixture');assert.deepEqual(o.messages,[{role:'user',content:[{type:'text',text:JSON.stringify(input.remark?input:{raw:input.raw})}]}]);assert.match(o.system,/结合备注/);assert.equal(o.purpose,'suishouji-suggestion');assert.ok(!o.sessionId&&!o.tools);const text=JSON.stringify(expected);
    yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}};
  }}
  try {
    await assert.rejects(suggestWithHost(ctx,input,abort.signal),{code:'NO_MODEL'});
    await ctx.plugin(Llm);await ctx.plugin(DefaultModel,{provider:'offline',model:'fixture'});
    await ctx.plugin(Object.assign(child=>{child.llm.registerAdapter(['offline'],new Offline());},{inject:['llm']}));
    assert.equal(calls,0);assert.deepEqual(await suggestWithHost(ctx,input,abort.signal),expected);assert.equal(calls,1);
    input.remark='';assert.deepEqual(await suggestWithHost(ctx,input,abort.signal),expected);assert.equal(calls,2);
    input.raw='';input.remark='图片旁的文字备注';
    const synthetic={imagePng:'synthetic-do-not-send',attachmentPath:'private-image.png'};
    assert.deepEqual(await suggestWithHost(ctx,{...input,...synthetic},abort.signal),expected);assert.equal(calls,3);
    await assert.rejects(suggestWithHost(ctx,{raw:'',remark:'',...synthetic},abort.signal),{code:'SIZE'});assert.equal(calls,3);
    abort.abort();await assert.rejects(suggestWithHost(ctx,input,abort.signal));assert.equal(calls,3);
    console.log('PASS installed DSH '+load('@deepseek-ai/dsh/package.json').version+' actual Cordis, AgentDefaultModel and LlmRuntime; isolated offline adapter; no profile, remote model or credential access');
  } finally {await ctx.fiber.dispose();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
