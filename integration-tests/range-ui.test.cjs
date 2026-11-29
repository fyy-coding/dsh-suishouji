'use strict';
// Offline checks of the shipped ES module and markup. No DOM emulation, real browser,
// vault, service, network, model, or substitute renderer is used here.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname,'../integrated/lib/review-ui');
const html = fs.readFileSync(path.join(dir,'index.html'),'utf8');
const js = fs.readFileSync(path.join(dir,'review.js'),'utf8');
const css = fs.readFileSync(path.join(dir,'style.css'),'utf8');
const moduleUnderTest = import('../integrated/lib/review-ui/review.js');
const tagAttrs = data => Object.fromEntries([...data.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1],m[2]]));
function row(n, change = {}) {
  return {id:`01K6XCT2MBD3W73F${String(n).padStart(10,'0')}`,title:`摘录 ${n}`,created:'2026-11-29T13:40:14.123+08:00',
    raw:`<script>literal raw ${n}</script>`,remark:'公开备注',issue:'',progress:'pending',
    edit:{title:`摘录 ${n}`,body:`<script>literal raw ${n}</script>`,folder:'.',project:'',tags:[],links:[]},...change};
}
const makeState = rows => ({from:'2026-11-20',to:'2026-11-29',phase:'review',folders:['.','知识/整理'],notes:['知识/相关页.md'],rows,truncated:false});

test('HTML loads exactly the two local assets, runs the module, and uses native labelled controls', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.deepEqual(scripts.map(m => ({attrs:tagAttrs(m[1]),body:m[2].trim()})), [{attrs:{src:'/review.js',type:'module'},body:''}]);
  const resources = [...html.matchAll(/(?:src|href)="([^"]+)"/gi)].map(m => m[1]).sort();
  assert.deepEqual(resources,['/review.js','/style.css']);
  assert.doesNotMatch(html,/<form\b|\son\w+\s*=|\sstyle\s*=|javascript:|unsafe-(?:inline|eval)/i);
  assert.match(html,/form-action 'none'/); assert.match(html,/<dialog\b[^>]*aria-labelledby=/);
  for (const m of html.matchAll(/<button\b([^>]*)>/gi)) assert.equal(tagAttrs(m[1]).type,'button');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]); assert.equal(new Set(ids).size,ids.length);
  for (const m of js.matchAll(/\b(?:on|input|text|showText|options)\('([\w-]+)'\s*,|\$\('([\w-]+)'\)/g)) assert.ok(ids.includes(m[1] || m[2]),m[0]);
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const attrs = tagAttrs(m[2]); if (attrs.type === 'radio') assert.ok(html.includes('<label>' + m[0]));
    else assert.ok(html.includes(`for="${attrs.id}"`), `missing label for ${attrs.id}`);
  }
  assert.match(css,/prefers-color-scheme:\s*dark/); assert.match(css,/:focus-visible/); assert.match(css,/@media\(max-width:/);
  for (const phrase of ['原文','可公开备注','模型','不做 OCR','未提交','跳过','关联页']) assert.ok(html.includes(phrase));
});

test('capability and write contracts: clean fragment, no persistence/executable HTML, trusted confirmation only', () => {
  assert.match(js,/location\.hash\.slice\(1\)/); assert.match(js,/history\.replaceState\(null, '', location\.pathname\)/);
  assert.ok(js.indexOf('history.replaceState') < js.indexOf('await fetch('));
  assert.doesNotMatch(js,/\b(?:localStorage|sessionStorage|indexedDB|sendBeacon|XMLHttpRequest|WebSocket|innerHTML|outerHTML|insertAdjacentHTML|eval|Function|document\.cookie|document\.write|window\.open|console\.)\b/);
  assert.doesNotMatch(css,/@import|url\s*\(/i);
  assert.match(js,/fetch\('\/api\/' \+ route/); assert.match(js,/method:'POST'/);
  assert.match(js,/Authorization:'Bearer ' \+ secret/); assert.match(js,/'Content-Type':'application\/json'/);
  assert.match(js,/body:JSON.stringify\(payload\)/); assert.match(js,/redirect:'error'/);
  // A no-referrer *policy* on same-origin POST can serialize Origin as null. Omit Referer
  // independently instead. The transport checks the browser's actual loopback Origin.
  assert.match(js,/referrer:'', referrerPolicy:'same-origin'/);
  assert.deepEqual(js.match(/action\('apply',/g),["action('apply',"]);
  assert.match(js,/on\('confirm','click',[\s\S]+?snapshot\(ev\.isTrusted\)[\s\S]+?closeDialog\(\); void action\('apply',approved\)/);
  assert.match(js,/typeof result\?\.error === 'string'/); assert.match(js,/error\.business = response\.ok/);
});

test('polling merges suggestion updates into untouched fields only; focus-specific buffers and manual choice survive', async () => {
  const {mergeDraft,setField,chooseVersion} = await moduleUnderTest;
  const initial = row(1), draft = mergeDraft(initial);
  assert.equal(draft.decision,''); assert.equal(draft.mode,'original');
  setField(draft,'title','我的标题'); setField(draft,'project','项目甲'); setField(draft,'tags',['个人偏好']);
  draft.tagEntry='还在输入'; draft.query='关联搜索'; draft.decision='keep';
  const suggested = {...initial,progress:'suggested',edit:{...initial.edit,title:'AI 标题',body:'AI 正文',project:'模型项目',folder:'知识/整理',tags:['代码逻辑'],links:['知识/相关页.md']}};
  assert.equal(mergeDraft(suggested,draft),draft); assert.equal(draft.values.title,'我的标题');
  assert.equal(draft.values.body,initial.raw); assert.equal(draft.values.folder,'知识/整理'); assert.equal(draft.values.project,'项目甲');
  assert.deepEqual(draft.values.tags,['个人偏好']); assert.deepEqual(draft.values.links,['知识/相关页.md']);
  assert.deepEqual([draft.mode,draft.tagEntry,draft.query,draft.decision],['custom','还在输入','关联搜索','keep']);
  chooseVersion(draft,suggested,'ai'); assert.equal(draft.values.title,'AI 标题'); assert.equal(draft.values.body,'AI 正文');
  chooseVersion(draft,suggested,'original'); assert.equal(draft.values.body,initial.raw);
  chooseVersion(draft,suggested,'custom'); assert.equal(draft.values.title,'我的标题'); assert.equal(draft.values.project,'项目甲');
  const untouched = mergeDraft(initial); mergeDraft(suggested,untouched); assert.equal(untouched.mode,'ai'); assert.equal(untouched.values.body,'AI 正文');
});

test('a 200-row scope without a model permits manual work, including the last row; absent text never invents OCR', async () => {
  const {mergeDraft,setField,chooseVersion,prepareBatch} = await moduleUnderTest;
  const scope = makeState(Array.from({length:200},(_,i) => row(i,{progress:'failed',message:'没有可用模型'})));
  const last = scope.rows.at(-1); last.raw=''; last.remark='只有公开备注'; last.issue='未进行 OCR';
  const drafts=new Map(scope.rows.map(r => [r.id,mergeDraft(r)]));
  assert.equal(prepareBatch(scope,drafts).items.length,0);
  const d=drafts.get(last.id); chooseVersion(d,last,'ai'); assert.notEqual(d.mode,'ai');
  chooseVersion(d,last,'original'); assert.equal(d.values.body,'只有公开备注');
  setField(d,'body','人工摘录'); d.decision='keep'; drafts.get(scope.rows[0].id).decision='skip';
  const result=prepareBatch(scope,drafts); assert.equal(result.items.length,1); assert.equal(result.items[0].id,last.id); assert.equal(result.items[0].body,'人工摘录');
  assert.equal(mergeDraft({...last,canArchive:false},d).decision,''); assert.equal(prepareBatch(scope,drafts).items.length,0);
});

test('preview copies only approved payload fields, names paths, skips read-only rows; confirmation grants at most one write', async () => {
  const {mergeDraft,setField,prepareBatch,makeApproval} = await moduleUnderTest;
  const a=row(11),b=row(12,{canArchive:false}),c=row(13,{progress:'saved'}),d=row(14);
  const state=makeState([a,b,c,d]); const drafts=new Map(state.rows.map(r => [r.id,mergeDraft(r)]));
  for (const [id,draft] of drafts) draft.decision=id===d.id?'skip':'keep';
  const draft=drafts.get(a.id); setField(draft,'title','<标签>/ #规则^'); setField(draft,'folder','知识/整理');
  setField(draft,'tags',['个人偏好','代码逻辑']); setField(draft,'links',['知识/相关页.md']);
  const {items,paths}=prepareBatch(state,drafts); assert.equal(items.length,1);
  assert.deepEqual(Object.keys(items[0]).sort(),['body','folder','id','links','project','tags','title']);
  assert.deepEqual(paths,['知识/整理/2026-11-29 标签 规则-0000000011.md']);
  draft.values.tags.push('后来修改'); setField(draft,'body','确认后变化');
  assert.deepEqual(items[0].tags,['个人偏好','代码逻辑']); assert.equal(items[0].body,a.raw);
  const approve=makeApproval(items); assert.equal(approve(false),null); assert.equal(approve(undefined),null);
  assert.deepEqual(approve(true),{items}); assert.equal(approve(true),null);
  mergeDraft({...a,progress:'saved',edit:{...a.edit,body:'实际保存内容'}},draft);
  assert.equal(draft.decision,''); assert.equal(draft.values.body,'实际保存内容');
});

test('field and transport limits fail before confirming; exact Unicode/byte boundaries, catalogue restrictions and tag drafts', async () => {
  const {mergeDraft,prepareBatch}=await moduleUnderTest;
  const a=row(1), state=makeState([a]), draft=mergeDraft(a), ds=new Map([[a.id,draft]]); draft.decision='keep';
  const bad=(field,value,input) => {const v=draft.values[field];draft.values[field]=value;assert.equal(prepareBatch(state,ds).issue.field,input);draft.values[field]=v;};
  bad('title','🐈'.repeat(121),'title'); bad('title','a\u0000b','title'); bad('folder','随手记整理','folder');
  bad('project','界'.repeat(81),'project'); bad('body','界'.repeat(87382),'body'); bad('tags',['#代码逻辑'],'tag-input');
  bad('tags',['１２３'],'tag-input'); bad('links',['未列出的.md'],'search'); bad('links',Array(6).fill('知识/相关页.md'),'search');
  draft.tagEntry='待添加';assert.equal(prepareBatch(state,ds).issue.field,'tag-input');draft.tagEntry='';
  draft.values.title='🐈'.repeat(120);draft.values.tags=['代码逻辑/索引'];draft.values.body=''; assert.ok(prepareBatch(state,ds).items);
  const rows=Array.from({length:8},(_,n)=>row(n)); const big=makeState(rows), many=new Map(rows.map(r=>[r.id,mergeDraft(r)]));
  for(const d of many.values()){d.decision='keep';d.values.body='x'.repeat(256*1024);}
  assert.match(prepareBatch(big,many).issue.message,/2 MiB/); many.values().next().value.decision='skip';assert.equal(prepareBatch(big,many).items.length,7);
});
