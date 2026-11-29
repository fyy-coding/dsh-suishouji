'use strict';
// An in-memory DSH contract fixture; never opens a vault, loads a profile, or calls a provider.
const test=require('node:test');
const assert=require('node:assert/strict');
const api=()=>import('../integrated/lib/range-ai.js');
const article={title:'Atlas：断网时暂停重试',body:'断网时暂停队列。\n恢复连接后再尝试。',category:'代码逻辑',project:'Atlas',tags:['队列/重试','队列/重试'],keywords:['断网重试']};
const source={raw:'在 Atlas 中，断网时暂停重试。',remark:'  恢复连接再试  '};
const catalog={folders:['.','项目','项目/Atlas','项目/Atlas/代码逻辑','其他/代码逻辑'],notes:['项目/Atlas/断网重试.md','其他/断网重试.md','其他/连接.md']};
function chunks(obj=article) {
  const text=JSON.stringify(obj);
  return [{type:'reasoning-delta',index:0,text:'不要进入正文'}, {type:'text-delta',index:1,text:text.slice(0,5)},
    {type:'block-end',index:1,block:{type:'text',text}},{type:'finish',reason:{kind:'stop'}}];
}
function fixture(stream=chunks(),prepare=()=>{}) {
  const preparations=[],requests=[];
  return {preparations,requests,get(key){
    if (key==='agentDefaultModel') return {currentSelection:()=>({provider:'local-fixture',model:'json-only'})};
    if (key==='llm') return {listProviders:()=>[{id:'local-fixture'}],async prepareCall(route,signal,configure){
      preparations.push({route,signal}); await prepare();
      const config={...route,...configure({}, {reasoning:{efforts:[{id:'low'}]},defaultMaxTokens:1900})};
      return {config,async *stream(options){requests.push(options); yield* typeof stream==='function'?stream():stream;}};
    }};
    throw Error('unexpected service request');
  }};
}

test('send only one selected raw + public remark; classify and resolve duplicate note paths locally',async()=>{
  const {propose}=await api();const ctx=fixture(chunks({...article,folder:'../../fabricated',links:['file:///C:/fabricated.md']}));
  const signal=new AbortController().signal;
  const s={...source,title:'LOCAL_TITLE_SECRET',file:'FILE_SECRET',oldThoughts:'LEGACY_SECRET',digest:'DIGEST_SECRET',images:['IMAGE_SECRET']};
  const c={...catalog,body:'VAULT_BODY_SECRET',folders:[...catalog.folders,'DIRECTORY_SECRET'],notes:[...catalog.notes,'NOTE_SECRET.md']};
  const proposal=await propose(ctx,s,c,signal);
  assert.deepEqual(proposal,{title:article.title,body:article.body,folder:'项目/Atlas/代码逻辑',project:'Atlas',tags:['代码逻辑','队列/重试'],links:['项目/Atlas/断网重试.md']});
  assert.equal(ctx.requests.length,1);assert.equal(ctx.preparations.length,1);
  const [o]=ctx.requests;assert.equal(o.signal,signal);assert.equal(ctx.preparations[0].signal,signal);
  assert.deepEqual(ctx.preparations[0].route,{provider:'local-fixture',model:'json-only'});
  assert.equal(o.maxTokens,1900);assert.equal(o.reasoningEffort,'low');
  assert.deepEqual(o.messages,[{role:'user',content:[{type:'text',text:JSON.stringify(source)}]}]);
  assert.equal(o.tools,undefined);assert.equal(o.sessionId,undefined);
  assert.match(o.system,/知识笔记/);assert.match(o.system,/不补写/);
  assert.doesNotMatch(JSON.stringify(ctx.requests),/_SECRET|其他\/断网重试|fabricated/);
});

test('absent/space-only remark omitted; public remark alone allowed; ungrounded project dropped',async()=>{
  const {propose}=await api();
  for (const [src,expected] of [[{raw:'短句',thoughts:'secret'},{raw:'短句'}],[{raw:'短句',remark:' \n ',image:'NO'},{raw:'短句'}],
    [{raw:'',remark:'这一条是公开备注',image:'NO'},{raw:'',remark:'这一条是公开备注'}]]) {
    const ctx=fixture();const out=await propose(ctx,src,{folders:['.','随手记整理'],notes:[]},new AbortController().signal);
    assert.deepEqual(JSON.parse(ctx.requests[0].messages[0].content[0].text),expected);
    assert.equal(out.project,'');assert.equal(out.folder,'随手记整理');assert.deepEqual(out.links,[]);
  }
});

test('local matching uses category/subject evidence; no filesystem; unsafe, weak or ambiguous suggestions dropped',async()=>{
  const {matchCatalog}=await api();
  const ai={...article,category:'个人偏好',title:'回顾 Go 迭代器',keywords:['Go','迭代器'],project:'',tags:[]};
  const c={folders:['.','02 个人偏好','../Go','.obsidian/Go','C:/Go','Go\\Go','CON/Go'],notes:[
    '迭代器.ps1','X/Go.md','Y/Go.md','Y/Google.md','资料/偏好.md','../迭代器.md','.obsidian/迭代器.md','图书/迭代器入门.md']};
  assert.deepEqual(matchCatalog(ai,c),{folder:'02 个人偏好',links:['图书/迭代器入门.md']});
  assert.deepEqual(matchCatalog(ai,{folders:['.','随手记整理','A/偏好','B/偏好'],notes:['其他/Googler.md']}),{folder:'随手记整理',links:[]});
  assert.deepEqual(matchCatalog({...ai,category:'参考资料'}, {folders:['References'],notes:['References/无关.md']}),{folder:'References',links:[]});
  assert.deepEqual(matchCatalog({...ai,category:'项目资料'}, {folders:['Projects'],notes:[]}),{folder:'Projects',links:[]});
  assert.deepEqual(matchCatalog({...ai,category:'其他'}, {folders:['.','随手记整理','我的目录'],notes:[]}),{folder:'随手记整理',links:[]});
  assert.deepEqual(matchCatalog({...ai,category:'其他'}, {folders:['.','我的目录'],notes:[]}),{folder:'.',links:[]});
});

test('matching preserves exact Unicode path spellings; stable order and at most five links',async()=>{
  const {matchCatalog,propose}=await api();const decomposed='Cafe\u0301';
  const ai={...article,title:'𠮷野家 Café 索引',project:'',tags:['𠮷野家'],keywords:['Café']};
  const names=Array.from({length:6},(_,i)=>'文档/Café '+(5-i)+'.md');
  assert.deepEqual(matchCatalog(ai,{folders:[decomposed],notes:names}),{folder:decomposed,links:names.slice().sort().slice(0,5)});
  const src={raw:'𠮷野家🪴'}; const ctx=fixture(chunks({...ai,project:'𠮷野家',body:'🪴'.repeat(4000)}));
  const out=await propose(ctx,src,{folders:['𠮷野家'],notes:['𠮷野家.md']},new AbortController().signal);
  assert.equal(out.project,'𠮷野家');assert.equal(out.body,'🪴'.repeat(4000));assert.deepEqual(out.links,['𠮷野家.md']);
});

test('reject unsafe or unprocessable sources without preparing a model request',async()=>{
  const {propose}=await api();const ctx=fixture(), signal=new AbortController().signal;
  for (const s of [{}, {raw:' \n ',image:'img'}, {raw:'a',remark:7}, {raw:'ok',issue:'blocked'},
    {raw:'𠮷'.repeat(8192),remark:'a'}, {raw:'\ud800'}, {raw:'a',remark:'\udfff'}]) {
    await assert.rejects(propose(ctx,s,{},signal),{code:'SIZE'});
  }
  assert.equal(ctx.preparations.length,0);
  await propose(ctx,{raw:'𠮷'.repeat(8192)}, {}, signal);assert.equal(ctx.requests.length,1);
});

test('validate Unicode lengths, field types, tag grammar, category and nonempty editable content',async()=>{
  const {propose}=await api(), signal=new AbortController().signal;
  for (const invalid of [{title:'𠮷'.repeat(121)},{title:'a\nheading'},{title:'\ud800'}, {body:'  '}, {body:'𠮷'.repeat(4001)}, {body:'\u0081'},
    {category:'../../invented'},{project:7},{project:'a\tb'},{keywords:new Array(13).fill('x')}, {keywords:[null]},
    {tags:['#bad']},{tags:['hello world']},{tags:['１２３']},{tags:['a//b']},{tags:new Array(11).fill('z')}]) {
    await assert.rejects(propose(fixture(chunks({...article,...invalid})),source,{},signal),{code:'FORMAT'});
  }
});

test('bound output bytes and block count; malformed JSON, unexpected tool or truncated/failed stream produce no partial suggestion',async()=>{
  const {propose}=await api();const signal=new AbortController().signal, stop={type:'finish',reason:{kind:'stop'}};
  const text=t=>({type:'text-delta',index:0,text:t});
  for (const [stream,code] of [
    [[text('```json\n{}\n```'),stop],'FORMAT'], [[text('你'.repeat(8193)),stop],'FORMAT'], [[{...text('{}'),index:-1},stop],'FORMAT'],
    [[...Array.from({length:33},(_,i)=>({...text(''),index:i})),stop],'FORMAT'],
    [[text(JSON.stringify(article)),{type:'tool-call-delta',index:1,name:'anything',argumentsDelta:'{}'},stop],'FORMAT'],
    [[text(JSON.stringify(article)),{type:'finish',reason:{kind:'max-tokens'}}],'FORMAT'], [[text(JSON.stringify(article))],'MODEL'],
    [[{type:'finish',reason:{kind:'aborted'}}],'CANCELLED'],
    [[{type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'PRIVATE'}}}],'RATE'],
    [function*(){throw Error('PRIVATE from adapter');},'MODEL']]) {
    const ctx=fixture(stream);await assert.rejects(propose(ctx,source,catalog,signal),{code,message:code});assert.equal(ctx.requests.length,1);
  }
});

test('abort before prepare, during prepare and during the stream; no later dispatch/matching',async()=>{
  const {propose}=await api();const local={get folders(){throw Error('cancelled call must not match');}};
  let ctl=new AbortController(), ctx=fixture();ctl.abort();
  await assert.rejects(propose(ctx,source,local,ctl.signal),{code:'CANCELLED'});assert.equal(ctx.preparations.length,0);
  ctl=new AbortController();ctx=fixture(chunks(),()=>ctl.abort());
  await assert.rejects(propose(ctx,source,local,ctl.signal),{code:'CANCELLED'});assert.equal(ctx.requests.length,0);
  ctl=new AbortController();let closed=false;ctx=fixture(function*(){try { yield chunks()[1];ctl.abort();yield* chunks(); } finally {closed=true;}});
  await assert.rejects(propose(ctx,source,local,ctl.signal),{code:'CANCELLED'});assert.equal(closed,true);assert.equal(ctx.requests.length,1);
});

test('missing service, selection, provider or unavailable credentials reject without fetching a replacement',async()=>{
  const {propose}=await api();const signal=new AbortController().signal;
  for (const get of [()=>undefined, k=>k==='llm'?{}:{currentSelection:()=>null},
    k=>k==='llm'?{listProviders:()=>[]}:{currentSelection:()=>({provider:'offline',model:'mock'})}]) {
    await assert.rejects(propose({get},source,catalog,signal),{code:'NO_MODEL'});
  }
  const ctx=fixture([],()=>{throw Object.assign(Error('never expose provider secrets'),{code:'MISSING_CREDENTIAL'});});
  await assert.rejects(propose(ctx,source,catalog,signal),{code:'NO_MODEL',message:'NO_MODEL'});assert.equal(ctx.requests.length,0);
});

test('multiblock deltas may split a Unicode character; extra streamed tokens cannot overflow the UTF-8 cap',async()=>{
  const {propose}=await api(), text=JSON.stringify({...article,title:'𠮷'}), cut=text.indexOf('𠮷')+1;
  const stream=[{type:'text-delta',index:1,text:text.slice(0,cut)},{type:'text-delta',index:1,text:''},
    {type:'text-delta',index:1,text:text.slice(cut)}, {type:'finish',reason:{kind:'stop'}}];
  assert.equal((await propose(fixture(stream),source,catalog,new AbortController().signal)).title,'𠮷');
});

test('category remains editable even when the model fills all ten tag slots',async()=>{
  const {propose}=await api(), tags=Array.from({length:10},(_,i)=>'tag'+i);
  const out=await propose(fixture(chunks({...article,tags})),source,catalog,new AbortController().signal);
  assert.deepEqual(out.tags,['代码逻辑',...tags.slice(0,9)]);
});

test('existing suggestWithHost keeps the same prompt purpose, request projection and response contract',async()=>{
  const {suggestWithHost}=await import('../integrated/lib/model.js');const old={title:'旧标题',summary:'旧摘要',tags:['标签']};
  const ctx=fixture(chunks(old));assert.deepEqual(await suggestWithHost(ctx,{...source,private:'secret'},new AbortController().signal),old);
  const [o]=ctx.requests;assert.equal(o.purpose,'suishouji-suggestion');assert.match(o.system,/结合备注/);assert.equal(o.messages[0].content[0].text,JSON.stringify(source));
});

// Optional contract smoke in the shipped DSH runtime (Electron-as-Node), still with
// no profile, credentials or network adapter. Normal `node --test` needs no DSH packages.
if (process.versions.electron && process.env.ELECTRON_RUN_AS_NODE==='1' && process.env.DSH_INSTALL_DIR) {
  test('installed DSH prepareCall dispatches only the allowed capture to an isolated offline adapter',async()=>{
    const load=require('node:module').createRequire(require('node:path').join(process.env.DSH_INSTALL_DIR,'package.json'));
    const {Context}=load('@deepseek-ai/cordis'), {default:Llm,LlmAdapter}=load('@deepseek-ai/dsh-llm');
    const DefaultModel=load('@deepseek-ai/dsh-agent-default-model').default;
    const {propose}=await api(), ctx=new Context(), signal=new AbortController().signal;let calls=0;
    class Offline extends LlmAdapter {async *stream(o) {
      calls++;assert.deepEqual(o.messages,[{role:'user',content:[{type:'text',text:JSON.stringify(source)}]}]);
      assert.ok(!o.tools && !o.sessionId);yield* chunks();
    }}
    try {
      await ctx.plugin(Llm);await ctx.plugin(DefaultModel,{provider:'offline',model:'fixture'});
      await ctx.plugin(Object.assign(x=>{x.llm.registerAdapter(['offline'],new Offline());},{inject:['llm']}));
      const out=await propose(ctx,{...source,thoughts:'never send'},catalog,signal);
      assert.equal(calls,1);assert.equal(out.folder,'项目/Atlas/代码逻辑');assert.deepEqual(out.links,['项目/Atlas/断网重试.md']);
    } finally {await ctx.fiber.dispose();}
  });
}
