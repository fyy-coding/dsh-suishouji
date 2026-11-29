'use strict';
// Test-only wire seam. No capture command, OS clipboard, model, fake package or fake IPC peer.
// Feed ONLY four named, closed fixtures into the already-flowing Readable belonging to the
// installed helper. The production decoder/state handles them and its real stdin goes to WinForms.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {ChildProcess} = require('node:child_process');
const fixtures = Object.freeze({
  A:{imagePng:'iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAIklEQVR4nGO4Kb6aJCS4158kxDBqwagFoxaMWjBqwVCwAAACZrgfn8QSEQAAAABJRU5ErkJggg=='},
  B:{imagePng:'iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAIklEQVR4nGN4f1CeJKTs/5gkxDBqwagFoxaMWjBqwVCwAAA1jyQuTB/vSwAAAABJRU5ErkJggg=='},
  empty:{message:'合成测试：没有图片或文字。'}, unreadable:{message:'合成测试：无法读取。'},
});
exports.inject = (kind, pid, profile) => {
  assert.ok(Object.hasOwn(fixtures,kind));
  const root=fs.realpathSync(process.cwd());
  assert.ok(path.basename(root).startsWith('ssj-profile-qa-'));
  assert.equal(profile,path.join(root,'dsh','profiles','ssj-qa'));
  assert.equal(fs.realpathSync(process.env.SUISHOUJI_PLUGIN_TEST_HOME),path.join(profile,'data','suishouji-integrated'));
  const file=fs.realpathSync(path.join(profile,'node_modules','@suishouji','dsh-integrated','bin','win32-x64','CaptureWindow.exe'));
  const rel=path.relative(profile,file); assert.ok(!path.isAbsolute(rel) && !rel.startsWith('..'));
  // Python passed the PID obtained independently via Win32 parent PID + QueryFullProcessImageName.
  const found=process._getActiveHandles().filter(c=>c instanceof ChildProcess && c.pid===pid);
  assert.equal(found.length,1,'no unique live test-Host-owned child at verified PID');
  const [c]=found; assert.equal(c.exitCode,null); assert.equal(c.killed,false);
  assert.equal(fs.realpathSync(c.spawnfile),file); assert.deepEqual(c.spawnargs.slice(1),['--dsh-managed-v1']);
  assert.equal(c.stdout.readableFlowing,true); assert.ok(c.stdin.writable);
  const frame={t:'open',origin:'clipboard',raw:'',source:'',...fixtures[kind]};
  const sink=c.stdin, original=sink.write, descriptor=Object.getOwnPropertyDescriptor(sink,'write');
  let draft;
  // Synchronously observe only this request's editor reply, forwarded byte-for-byte to the actual child.
  // No permanent listener, global/prototype patch or arbitrary command/data input.
  try {
    sink.write=function(...args){
      const reply=JSON.parse(String(args[0])); if(reply.t==='editor'){assert.equal(draft,undefined); draft=reply.draft;}
      return Reflect.apply(original,this,args);
    };
    c.stdout.push(Buffer.from(JSON.stringify(frame)+'\n','utf8'));
  } finally {if(descriptor)Object.defineProperty(sink,'write',descriptor); else delete sink.write;}
  assert.equal(sink.write,original); assert.ok(draft && typeof draft.id==='string' && draft.id.length===26 && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(draft.id),'expected fresh editor with valid note ID');
  assert.equal(draft.raw,''); assert.equal(draft.thoughts,''); assert.equal(draft.source,'');
  assert.equal(draft.imagePng || '',frame.imagePng || '','unexpected image in fresh editor reply');
  return draft.id;
};
