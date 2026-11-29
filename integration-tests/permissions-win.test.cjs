'use strict';
// Real non-admin local NTFS denial. The ACE is applied to a newly created EMPTY
// test inbox only (no inheritance), never to a user's directory. No network/UI.
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {newDraft,atomicJSON,saveNote}=require('../integrated/lib/core.cjs');
const {savedDraft,assertInbox}=require('./draft-file-fixture.cjs');

test('Windows 真 DACL 拒绝新文件：未产生半篇笔记，草稿完整，恢复权限可幂等重试', {skip:process.platform!=='win32'},()=>{
 const bin=path.join(process.env.SystemRoot,'System32');
 const who=execFileSync(path.join(bin,'whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true});
 const sid=who.match(/S-1-\d+(?:-\d+)+/i)?.[0]; assert.ok(sid,'current user SID');
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'ssj-own-permission-test-'));
 const vault=path.join(base,'临时 vault'), inbox='只读收件箱', target=path.join(vault,inbox), state=path.join(base,'draft.json');
 const acl=(...args)=>execFileSync(path.join(bin,'icacls.exe'),[target,...args],{stdio:'pipe',windowsHide:true});
 try{
   fs.mkdirSync(target,{recursive:true});const cfg={vault,inbox},draft=newDraft(' A\r\n\t  🌱\n','manual');
   atomicJSON(state,{draft});const original=fs.readFileSync(state);
   try{acl('/deny',`*${sid}:(WD,AD)`); // FILE_ADD_FILE and FILE_ADD_SUBDIRECTORY (name index) on this directory alone
     assert.throws(()=>saveNote(cfg,draft),e=>['EACCES','EPERM'].includes(e.code));
     assert.deepEqual(fs.readdirSync(target),[]);assert.deepEqual(fs.readFileSync(state),original);
   }finally{acl('/remove:d',`*${sid}`);}
   const restored=JSON.parse(original).draft;const out=saveNote(cfg,restored);assert.equal(saveNote(cfg,restored).existing,true);
   const note=savedDraft(target,restored);assert.equal(out.path,note.file);assertInbox(target,note.name);assert.ok(note.text.includes(restored.raw));
 }finally{if(path.dirname(base)!==os.tmpdir()||!path.basename(base).startsWith('ssj-own-permission-test-'))throw Error('refusing unrelated cleanup');fs.rmSync(base,{recursive:true,force:true});}
});
