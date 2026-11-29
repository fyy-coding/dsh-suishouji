'use strict';
// Independent end-to-end acceptance. No DSH profile, interactive browser, credentials,
// actual clipboard, Obsidian registration or external http(s) endpoints are involved.
// Run: node integration-tests/range-e2e.cjs (offline model). In DSH Desktop's
// ELECTRON_RUN_AS_NODE=1 runtime with DSH_INSTALL_DIR set, use the real Cordis/LlmRuntime.
// Optional: --package-dir <absolute path to the trusted, extracted release package>.
// In this mode EVERY component, from source capture creation through served assets, comes from the artifact.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {createHash}=require('node:crypto');
const {createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const args=process.argv.slice(2);
if(!(args.length===0||(args.length===2&&args[0]==='--package-dir'&&path.isAbsolute(args[1]))))throw Error('Usage: range-e2e.cjs [--package-dir <absolute extracted release directory>]');
const packageRoot=fs.realpathSync(args.length?args[1]:path.resolve(__dirname,'../integrated'));
const manifest=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));assert.equal(manifest.name,'@suishouji/dsh-integrated');
const lib=name=>path.join(packageRoot,'lib',name),moduleFrom=name=>import(pathToFileURL(lib(name)).href);
const {newDraft,saveNote}=require(lib('core.cjs'));
const FROM='2024-06-30',TO='2024-07-01';
const alpha='项目/茶饮研究', beta='项目/调研归档', library='知识库/研究方法';
const reference=library+'/访谈与味觉.md', sameName=alpha+'/访谈与味觉.md';
const marker=Object.freeze({ordinary:'QA-PRIVATE-NOTE-BODY',source:'QA-PRIVATE-SOURCE',outside:'QA-OUTSIDE-RANGE',folder:'QA-PRIVATE-PATH',edited:'手工修订✓：使用盲测，不采用初稿数字。'});
const labelOptions=()=>({batchAiEnabled:true,batchCandidateLimit:200});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const rel=(base,f)=>path.relative(base,f).split(path.sep).join('/');
function fixture(t){
  const parent=fs.realpathSync.native(os.tmpdir()), tmp=fs.mkdtempSync(path.join(parent,'ssj-range-qa-'));
  const owned=fs.lstatSync(tmp,{bigint:true}), vault=path.join(tmp,'QA-合成库');
  t.after(()=>{const now=fs.lstatSync(tmp,{bigint:true});assert.equal(path.dirname(tmp),parent);assert.match(path.basename(tmp),/^ssj-range-qa-[\w-]+$/u);assert.equal(now.dev,owned.dev);assert.equal(now.ino,owned.ino);assert.equal(fs.realpathSync.native(tmp),tmp);fs.rmSync(tmp,{recursive:true,force:true});});
  fs.mkdirSync(vault);
  const cfg={vault,inbox:'00-收件箱/随手记'};
  function note(p,txt){const f=path.join(vault,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,txt,{flag:'wx'});}
  note(reference,`---\ntags: [茶饮, 盲测]\nproject: 茶饮研究\n---\n# 访谈与味觉\n${marker.ordinary}-A\n`);
  note(sameName,`---\ntags:\n  - 茶饮\n  - 访谈\n---\n# 访谈与味觉\n${marker.ordinary}-B\n`);
  note(beta+'/旧项目.md',`---\ntags: [调研, 归档]\n---\n# 旧项目\n${marker.ordinary}-C\n`);
  note(marker.folder+'/仅本地.md',`# 仅本地\n${marker.ordinary}-D\n`);
  function capture(raw,created,remark=''){
    const draft={...newDraft(raw),created,thoughts:remark,source:marker.source};
    const n=saveNote(cfg,draft);return {id:n.id,path:n.path,title:draft.title,raw,remark};
  }
  const a=capture('  茶饮研究：盲测访谈原始摘录 A。\r\n\t保留这一行 😀  ','2024-06-30T00:00:00.000+14:00','备注 A：请区分事实和想法。');
  const b=capture('调研归档：方法复盘原始摘录 B。','2024-07-01T23:59:59.999-11:00');
  const skip=capture('待核实的草案 C，请不要将我归档。','2024-07-01T09:30:21.555+03:00');
  capture(marker.outside+'-before','2024-06-29T23:59:59.999-10:00');
  capture(marker.outside+'-after','2024-07-02T00:00:00.000+14:00');
  return {cfg,tmp,vault,a,b,skip,capture};
}
// Fingerprint every file (including the existing hidden capture-name index). This
// detects new/deleted files AND same-byte rewrites; never follow filesystem links.
function snapshot(vault){
  const dirs=[],files={};
  function visit(dir){for(const child of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const f=path.join(dir,child.name), local=rel(vault,f);assert.ok(!child.isSymbolicLink());
    if(child.isDirectory()){dirs.push(local);visit(f);}else{assert.ok(child.isFile());const stat=fs.statSync(f,{bigint:true});files[local]=[createHash('sha256').update(fs.readFileSync(f)).digest('hex'),String(stat.mtimeNs),String(stat.ino)];}
  }}visit(vault);return {dirs:dirs.sort(),files};
}
function local(addr){const url=new URL(addr);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port);return url;}
function client(addr){
  const start=local(addr),token=start.hash.slice(1);assert.ok(token.length>=24);
  async function request(suffix,opt={}){
    const endpoint=new URL(suffix,start);assert.equal(endpoint.origin,start.origin);endpoint.hash='';
    return fetch(endpoint,{redirect:'error',...opt,signal:AbortSignal.timeout(5000)});
  }
  function post(action,body={},extra={}){const headers={Origin:start.origin,Authorization:'Bearer '+token,'Content-Type':'application/json',...extra};for(const key of Object.keys(headers))if(headers[key]===null)delete headers[key];return request('/api/'+action,{method:'POST',headers,body:JSON.stringify(body)});}
  async function api(action,body){const response=await post(action,body);assert.equal(response.status,200,`API ${action}: ${response.status}`);return response.json();}
  async function until(done){const stop=Date.now()+8000;while(Date.now()<stop){const s=await api('state',{});if(done(s))return s;await wait(20);}assert.fail('session did not reach expected phase in 8 seconds');}
  return {start,request,post,api,until};
}
// All provider outputs are synthetic; even an installed Desktop runtime registers
// exactly one in-memory provider. Never boot a profile or read its model selection.
async function model(t,f,rows=[f.a,f.b,f.skip]){
  const inputs=[];
  const allowed=new Map(rows.map(row=>[row.raw,row]));
  async function* output(o){
    assert.equal(o.model,'fixture');assert.equal(o.purpose,'suishouji-suggestion');assert.ok(!o.tools&&!o.sessionId);
    assert.equal(o.messages.length,1);assert.equal(o.messages[0].role,'user');
    assert.equal(o.messages[0].content.length,1);const [part]=o.messages[0].content;assert.equal(part.type,'text');
    for(const secret of [marker.ordinary,marker.source,marker.outside,marker.folder,f.tmp,reference,sameName])assert.ok(!JSON.stringify(o.messages).includes(secret),'nonconsented context in model input');
    const input=JSON.parse(part.text), row=allowed.get(input.raw);assert.ok(row,'only chosen date-range rows may be sent');
    assert.deepEqual(input,row.remark?{raw:row.raw,remark:row.remark}:{raw:row.raw});inputs.push(input);
    const text=JSON.stringify({title:'离线建议',body:'这是离线模型的初稿。',category:'项目资料',project:row===f.a?'茶饮研究':'调研归档',tags:['研究'],keywords:['访谈','味觉']});
    yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}};
  }
  let ctx,mode;
  if(process.versions.electron){
    assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1');assert.ok(path.isAbsolute(process.env.DSH_INSTALL_DIR||''));
    const load=createRequire(path.join(process.env.DSH_INSTALL_DIR,'package.json'));
    const {Context}=load('@deepseek-ai/cordis'),{default:Llm,LlmAdapter}=load('@deepseek-ai/dsh-llm');
    const DefaultModel=load('@deepseek-ai/dsh-agent-default-model').default;
    ctx=new Context();t.after(async()=>ctx.fiber.dispose());
    class Offline extends LlmAdapter{stream(o){return output(o);}}
    await ctx.plugin(Llm);await ctx.plugin(DefaultModel,{provider:'offline',model:'fixture'});
    await ctx.plugin(Object.assign(c=>{c.llm.registerAdapter(['offline'],new Offline());},{inject:['llm']}));
    assert.deepEqual(ctx.get('llm').listProviders().map(p=>p.id),['offline']);
    mode='real DSH '+load('@deepseek-ai/dsh/package.json').version+' LlmRuntime + isolated offline adapter';
  }else{
    const llm={listProviders:()=>[{id:'offline'}],prepareCall:async({provider,model},signal)=>{
      signal.throwIfAborted();assert.equal(provider,'offline');assert.equal(model,'fixture');return {config:{model},stream:output};}};
    const services={llm,agentDefaultModel:{currentSelection:()=>({provider:'offline',model:'fixture'})}};
    ctx={get:k=>services[k]};mode='in-process offline service fixture (not DSH Runtime)';
  }
  const {propose}=await moduleFrom('range-ai.js');
  return {inputs,mode,propose:(s,c,signal)=>propose(ctx,s,c,signal)};
}
async function session(t,f,opts={}){
  const {createRangeReview}=await moduleFrom('range-session.js');
  const handle=await createRangeReview({cfg:f.cfg,from:FROM,to:TO,limit:200,readOptions:labelOptions,
    openBrowser:false,openOnReady:false,...opts});
  t.after(async()=>handle.close());return {handle,http:client(handle.url)};
}
async function checkPage(h){
  const shell=await h.request('/');assert.equal(shell.status,200);assert.match(shell.headers.get('content-type'),/text\/html/i);
  assert.match(shell.headers.get('cache-control'),/no-store/i);assert.ok(shell.headers.get('content-security-policy'));
  const html=await shell.text();assert.ok(!html.includes(h.start.hash.slice(1)));
  assert.match(html,/<html\s[^>]*lang=["']zh/i);assert.match(html,/src=["']\/?review\.js["']/);
  assert.match(html,/href=["']\/?style\.css["']/);assert.doesNotMatch(html,/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i);
  const js=await h.request('/review.js');assert.equal(js.status,200);const code=await js.text();
  const css=await h.request('/style.css');assert.equal(css.status,200);const text=await css.text();
  assert.match(html,/<script\b(?=[^>]*src=["']\/?review\.js["'])(?=[^>]*type=["']module["'])[^>]*>/i);
  assert.equal(code,fs.readFileSync(lib('review-ui/review.js'),'utf8'));
  assert.match(text,/grid-template-columns/i);assert.match(text,/@media/i);
  for(const word of [/原文/,/正文|内容/,/标签/,/目录/,/项目/,/关联|链接/,/确认写入/,/跳过|不归档|不选/])assert.match(html+'\n'+code,word);
  return moduleFrom('review-ui/review.js'); // real served code's pure draft operations; no fake browser/DOM
}
const rowOf=(s,id)=>{const row=s.rows.find(r=>r.id===id);assert.ok(row,'expected row is visible');return row;};
const selected=(row,edit)=>({id:row.id,...row.edit,...edit});
function savedIn(dir,p){assert.ok(typeof p==='string'&&p.endsWith('.md')&&!path.isAbsolute(p)&&!p.split(/[\\/]/).includes('..'),'vault-relative Markdown output');assert.equal(path.posix.dirname(p.replaceAll('\\','/')),dir);return p.replaceAll('\\','/');}
function mdLinks(text,from){return [...text.matchAll(/\]\(([^\s()]+)\)/gu)].map(m=>{
  assert.ok(!m[1].includes('://')&&!path.isAbsolute(m[1]));return path.resolve(path.dirname(from),...m[1].split('/').map(decodeURIComponent));});}
function publicMdChanges(before,after){for(const [k,v] of Object.entries(before.files))assert.deepEqual(after.files[k],v,'existing file changed: '+k);return Object.keys(after.files).filter(k=>!Object.hasOwn(before.files,k)&&/\.md$/i.test(k)).sort();}

test('date request -> real review HTML/API -> offline suggestions -> edited, selected new Markdown only',{timeout:35000},async t=>{
  const f=fixture(t),initial=snapshot(f.vault),m=await model(t,f),{handle,http}=await session(t,f,{propose:m.propose});
  t.diagnostic(`${args.length?'supplied package directory':'workspace'} ${manifest.name}@${manifest.version}; ${m.mode}; HTTP-served page/CSS/JS (not browser screenshot or clicks)`);
  const ui=await checkPage(http),ready=await http.api('state',{});
  assert.equal(ready.phase,'ready');assert.equal(ready.from,FROM);assert.equal(ready.to,TO);assert.equal(ready.truncated,false);
  assert.deepEqual(ready.rows.map(x=>x.id).sort(),[f.a.id,f.b.id,f.skip.id].sort());
  for(const row of [f.a,f.b,f.skip]){assert.equal(rowOf(ready,row.id).raw,row.raw);assert.equal(rowOf(ready,row.id).remark,row.remark);}
  assert.ok(ready.folders.includes(alpha)&&ready.folders.includes(beta));assert.ok(ready.notes.includes(reference)&&ready.notes.includes(sameName));
  assert.deepEqual(m.inputs,[]);assert.deepEqual(snapshot(f.vault),initial);
  const applyA={items:[selected(rowOf(ready,f.a.id),{title:'不可擅自归档',body:'必须确认',folder:alpha,project:'茶饮研究',tags:['茶饮'],links:[reference]})]};
  for(const headers of [{Authorization:null},{Authorization:'Bearer not-a-review-session'},{Origin:'http://localhost:1'}]){
    const res=await http.post('apply',applyA,headers);assert.ok([400,401,403].includes(res.status),'unauthorized request must be refused');await res.arrayBuffer();}
  assert.deepEqual(snapshot(f.vault),initial);
  assert.deepEqual(await http.api('generate',{}),{ok:true});const review=await http.until(s=>s.phase==='review');
  assert.ok(review.rows.every(r=>r.progress==='suggested'));assert.deepEqual(m.inputs.map(v=>v.raw).sort(),[f.a.raw,f.b.raw,f.skip.raw].sort());
  const aiA=rowOf(review,f.a.id).edit,aiB=rowOf(review,f.b.id).edit,aiC=rowOf(review,f.skip.id).edit;
  assert.equal(aiA.folder,alpha);assert.equal(aiB.folder,beta);assert.equal(aiA.project,'茶饮研究');assert.equal(aiA.body,'这是离线模型的初稿。');
  assert.ok(aiA.tags.includes('研究'));assert.ok(aiA.links.includes(sameName));assert.ok(!aiA.links.includes(reference));
  assert.equal(aiC.project,'','unsupported project guesses must not become archive metadata');
  assert.deepEqual(snapshot(f.vault),initial,'model generation must not write anything to the vault');
  const one=selected(rowOf(review,f.a.id),{title:'盲测方案最终版',body:marker.edited,folder:beta,project:'归档项目甲',tags:['访谈','已复核'],links:[reference]});
  const two=selected(rowOf(review,f.b.id),{title:'归档备忘',body:'手工修订乙，只保留最终决定。',folder:alpha,project:'归档项目乙',tags:['复盘'],links:[sameName]});
  const drafts=new Map(review.rows.map(row=>[row.id,ui.mergeDraft(row)]));
  for(const item of [one,two]){const d=drafts.get(item.id);for(const key of Object.keys(item).filter(k=>k!=='id'))ui.setField(d,key,item[key]);d.decision='keep';}
  drafts.get(f.skip.id).decision='skip';const preview=ui.prepareBatch(review,drafts);
  assert.deepEqual([...preview.items].sort((a,b)=>a.id.localeCompare(b.id)),[one,two].sort((a,b)=>a.id.localeCompare(b.id)));
  assert.deepEqual(snapshot(f.vault),initial,'staging and previewing selected edits must not write');
  const applied=await http.api('apply',{items:preview.items});
  const out=[];
  for(const [item,src,target] of [[one,f.a,reference],[two,f.b,sameName]]){
    const saved=rowOf(applied,item.id);assert.equal(saved.progress,'saved',saved.message);
    const name=savedIn(item.folder,saved.savedFile);out.push(name);
    const output=path.join(f.vault,name), md=fs.readFileSync(output,'utf8');
    for(const expected of [item.title,item.body,item.project,...item.tags])assert.ok(md.includes(expected),'an edited field did not reach disk');
    assert.ok(!md.includes('这是离线模型的初稿。'));const links=mdLinks(md,output);
    assert.ok(links.includes(src.path),'source back-link does not point to the original');assert.ok(links.includes(path.join(f.vault,target)),'chosen knowledge link does not resolve to the selected homonym');
    assert.ok(!links.includes(path.join(f.vault,target===reference?sameName:reference)),'wrong folder selected for same-name knowledge link');
  }
  assert.notEqual(rowOf(applied,f.skip.id).progress,'saved');
  const after=snapshot(f.vault);assert.deepEqual(publicMdChanges(initial,after),out.sort());assert.deepEqual([...preview.paths].sort(),out,'the UI preview must predict the actual archive location');
  // Verify idempotence even when the response to an acknowledged POST was lost.
  const replay=await http.post('apply',{items:[one,two]});await replay.arrayBuffer();assert.deepEqual(snapshot(f.vault),after);
  await handle.close();await assert.rejects(http.post('apply',{items:[one]}));assert.deepEqual(snapshot(f.vault),after);
  const reopened=await session(t,f,{propose:()=>assert.fail('a manual replay must not trigger the model')});
  const recovered=await reopened.http.api('apply',{items:[one]});assert.equal(rowOf(recovered,one.id).progress,'saved');
  assert.deepEqual(snapshot(f.vault),after,'a fresh review must reuse identical confirmation, not duplicate it');
});

test('cancel during an in-flight model call, then manually review; no late proposals or incidental writes',{timeout:20000},async t=>{
  const f=fixture(t), initial=snapshot(f.vault);let calls=0,aborted=false;
  const waiting=(_s,_c,signal)=>new Promise((resolve,reject)=>{calls++;signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true});});
  const {http,handle}=await session(t,f,{propose:waiting});
  const ready=await http.api('state',{});const item=selected(rowOf(ready,f.a.id),{folder:beta,title:'人工整理',body:'中止后人工明确确认的内容。',project:'未使用 AI',tags:['手工'],links:[reference]});
  await http.api('generate',{});await http.until(s=>s.phase==='running'&&s.rows.some(r=>r.progress==='working'));assert.equal(calls,1);
  const busy=await http.api('apply',{items:[item]});assert.ok(busy.error);assert.deepEqual(snapshot(f.vault),initial);
  assert.deepEqual(await http.api('cancel',{}),{ok:true});await http.until(s=>s.phase==='cancelled'&&!s.rows.some(r=>r.progress==='working'));
  assert.equal(aborted,true);assert.equal(calls,1);assert.deepEqual(snapshot(f.vault),initial);
  const applied=await http.api('apply',{items:[item]}),r=rowOf(applied,item.id);assert.equal(r.progress,'saved',r.message);
  const output=savedIn(beta,r.savedFile);assert.deepEqual(publicMdChanges(initial,snapshot(f.vault)),[output]);assert.equal(calls,1);await handle.close();
});

test('disabled model never runs, unchanged sibling survives a stale source; edited knowledge is never overwritten',{timeout:20000},async t=>{
  const f=fixture(t),initial=snapshot(f.vault);let attempts=0;
  const {http}=await session(t,f,{readOptions:()=>({...labelOptions(),batchAiEnabled:false}),propose:()=>{attempts++;return {};}});
  const ready=await http.api('state',{});assert.ok((await http.api('generate',{})).error);assert.equal(attempts,0);assert.deepEqual(snapshot(f.vault),initial);
  const edits=[f.a,f.b].map((s,i)=>selected(rowOf(ready,s.id),{title:'手动条目'+i,body:'手工确认'+i,folder:i?alpha:beta,project:'校验',tags:[],links:[]}));
  fs.appendFileSync(f.a.path,'\n外部编辑器更新过，不能从旧快照归档。\n');const edited=snapshot(f.vault);
  const result=await http.api('apply',{items:edits});assert.equal(rowOf(result,f.a.id).progress,'failed');assert.equal(rowOf(result,f.b.id).progress,'saved');
  const dest=savedIn(alpha,rowOf(result,f.b.id).savedFile);assert.deepEqual(publicMdChanges(edited,snapshot(f.vault)),[dest]);
  const second=await session(t,f,{propose:()=>assert.fail('no model call')});await second.http.api('state',{});
  fs.appendFileSync(path.join(f.vault,dest),'\n用户手工补充了归档正文。\n');const userVersion=snapshot(f.vault);
  const conflict=await second.http.api('apply',{items:[edits[1]]});assert.equal(rowOf(conflict,f.b.id).progress,'failed');assert.deepEqual(snapshot(f.vault),userVersion);
});

test('retry resumes unfinished model rows, retaining the first successful proposal without re-sending it',{timeout:18000},async t=>{
  const f=fixture(t),before=snapshot(f.vault),seen=[];let limited=true;
  const {http}=await session(t,f,{propose:async(source)=>{
    seen.push(source.id);if(limited&&seen.length===2)throw Object.assign(Error('fixture only'),{code:'RATE'});
    return {title:'分类建议'+seen.length,body:'可人工修改',project:'',folder:beta,tags:['复盘'],links:[]};
  }});
  await http.api('generate',{});const partial=await http.until(s=>s.phase==='review');assert.equal(seen.length,2);
  const [ok,bad]=seen;assert.equal(rowOf(partial,ok).progress,'suggested');assert.equal(rowOf(partial,bad).progress,'failed');assert.match(partial.notice,/重试|手动/);
  assert.deepEqual(snapshot(f.vault),before);limited=false;await http.api('generate',{});const completed=await http.until(s=>s.phase==='review');
  assert.equal(seen.length,4);assert.equal(seen.filter(id=>id===ok).length,1);assert.equal(seen.filter(id=>id===bad).length,2);
  assert.deepEqual(rowOf(completed,ok).edit,rowOf(partial,ok).edit);assert.ok(completed.rows.every(r=>r.progress==='suggested'));assert.deepEqual(snapshot(f.vault),before);
});

test('an explicit remark without a raw body can be proposed; a malformed source remains visible but cannot be published',{timeout:20000},async t=>{
  const f=fixture(t),day='2024-04-16',stamp=day+'T12:00:00+00:00';
  const publicRemark=f.capture('',stamp,'仅公开备注的准确文字'),malformed=f.capture('此条结构损坏，不可发送或写入。',stamp);
  const old=fs.readFileSync(malformed.path,'utf8');assert.ok(old.includes('## 原始摘录'));fs.writeFileSync(malformed.path,old.replace('## 原始摘录','## 意外替换的正文结构'));
  const m=await model(t,f,[publicRemark]);const before=snapshot(f.vault),{http}=await session(t,f,{from:day,to:day,propose:m.propose});
  const ready=await http.api('state',{});assert.equal(ready.rows.length,2);assert.equal(rowOf(ready,malformed.id).canArchive,false);assert.ok(rowOf(ready,malformed.id).issue);
  await http.api('generate',{});const evaluated=await http.until(s=>s.phase==='review');assert.equal(rowOf(evaluated,publicRemark.id).progress,'suggested');
  assert.deepEqual(m.inputs,[{raw:'',remark:publicRemark.remark}]);assert.deepEqual(snapshot(f.vault),before);
  const blocked=selected(rowOf(evaluated,malformed.id),{title:'误选损坏数据',body:'不得落盘',folder:alpha,project:'',tags:[],links:[]});
  const res=await http.api('apply',{items:[blocked]});assert.equal(rowOf(res,malformed.id).progress,'failed');assert.deepEqual(snapshot(f.vault),before);
});

test('empty date range offers no writes or model calls',{timeout:14000},async t=>{
  const f=fixture(t),before=snapshot(f.vault);let count=0;
  const {http}=await session(t,f,{from:'2001-01-01',to:'2001-01-02',propose:()=>{count++;return {};}});
  const empty=await http.api('state',{});assert.deepEqual(empty.rows,[]);await http.api('generate',{});const review=await http.api('state',{});
  assert.ok(review.notice);assert.deepEqual(review.rows,[]);assert.ok((await http.api('apply',{items:[]})).error);assert.equal(count,0);assert.deepEqual(snapshot(f.vault),before);
});
