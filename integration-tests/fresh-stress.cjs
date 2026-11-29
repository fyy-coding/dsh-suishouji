'use strict';
// Extra stress check for real local NTFS, with synthetic clipboard frames only.
// Run per process: node integration-tests/fresh-stress.cjs [rounds]
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const tmp=fs.realpathSync(os.tmpdir());const dir=fs.mkdtempSync(path.join(tmp,'ssj-230-case-')),home=path.join(dir,'data'),vault=path.join(dir,'vault'),key=process.platform==='darwin'?'Command+Alt+N':'Ctrl+Alt+N';
const {savedDraft,assertInbox}=require('./draft-file-fixture.cjs');
const faults=[];
for (const k of ['renameSync','unlinkSync','linkSync','openSync','writeFileSync','fsyncSync','closeSync','lstatSync','readFileSync']) {
 const run=fs[k]; fs[k]=function(...args){try{return run.apply(this,args)} catch(e){if(e.code!=='ENOENT' && e.code!=='EEXIST')faults.push([k,e.code]);throw e}};
}
const {createState}=require('../integrated/lib/state.cjs');
const n=Number(process.argv[2]||6);assert.ok(Number.isInteger(n) && n>=1 && n<=200);
let stage,round=0,s;
try{
 fs.mkdirSync(home,{mode:0o700});fs.mkdirSync(vault);
 fs.writeFileSync(path.join(home,'settings.json'),JSON.stringify({v:1,vault,inbox:'in',hotkey:key}));
 let last;s=createState({home,send:o=>last=o});s.init();s.onMessage({t:'key',ok:true,key});
 const expect=(e,t)=>{stage=e.t;s.onMessage(e);assert.equal(last.t,t,last.message);return last.draft};
 const inbox=path.join(vault,'in'), published=[], perSecond=new Map();
 function checkSaved(d){const clock=d.created.slice(0,19),ordinal=(perSecond.get(clock)||0)+1;perSecond.set(clock,ordinal);published.push(savedDraft(inbox,d,ordinal).name);}
 for(round=0;round<n;++round){
  const a=expect({t:'open',origin:'clipboard',raw:'合成A '+round},'editor');
  s.onMessage({...a,t:'patch',thoughts:'合成备注'});expect({t:'hide'},'hide');
  const b=expect({t:'open',origin:'clipboard',raw:'合成B '+round},'editor');assert.notEqual(a.id,b.id);assert.equal(b.thoughts,'');
  expect({t:'save',...b},'saved');checkSaved(b);const a2=expect({t:'open',origin:'manual',raw:''},'editor');assert.equal(a2.id,a.id);expect({t:'save',...a2},'saved');checkSaved(a2);
 }
 assert.equal(new Set(published).size,2*n);assertInbox(inbox,...published);s.dispose();s=null;console.log('PASS:',n,'independent A/B sequences');
}catch(e){console.error({stage,round,faults});throw e}
finally{try{s?.dispose()}catch(e){console.error('Cleanup:',e.message)}assert.equal(path.dirname(dir),tmp);assert.match(path.basename(dir),/^ssj-230-case-[\w-]+$/u);fs.rmSync(dir,{recursive:true,force:true,maxRetries:2})}
