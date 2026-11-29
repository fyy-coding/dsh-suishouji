'use strict';
// Usage: node integration-tests/capture-upgrade.cjs <trusted unpacked 2.2.0 package dir>
// Only loads its packaged state implementation, never a real profile's data or clipboard.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { savedDraft, assertInbox } = require('./draft-file-fixture.cjs');
const old = path.resolve(process.argv[2] || '.');
assert.equal(require(path.join(old,'package.json')).name, '@suishouji/dsh-integrated');
assert.equal(require(path.join(old,'package.json')).version, '2.2.0');
const before = require(path.join(old,'lib/state.cjs')), after = require('../integrated/lib/state.cjs');
const synthetic = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFklEQVR4nGP4z8DAAMH///8vLy8HMgFLyAdg19uPNwAAAABJRU5ErkJggg==';
const tmp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(path.join(tmp,'ssj-evolve-')), key='Ctrl+Alt+N';
let state,phase='setup';
function close() {const oldState=state;state=null;oldState?.dispose();}
function forType(type) {
  phase=type+' / prepare 2.2.0 draft';
  const home = path.join(root,type), vault=path.join(root,'vault-'+type);
  fs.mkdirSync(home,{mode:0o700}); fs.mkdirSync(vault);
  const settingsFile=path.join(home,'settings.json');
  const settings=JSON.stringify({v:1,vault,inbox:'in',hotkey:key});
  fs.writeFileSync(settingsFile,settings);
  let last;
  function boot(lib) {
    close(); state=lib.createState({home,platform:'win32',send(m){last=m;},suggest(){throw Error('unexpected model');}});
    state.init(); state.onMessage({t:'key',key,ok:true});
  }
  const msg = m => state.onMessage(m);
  const open = data => { msg({t:'open',raw:'',...data}); assert.equal(last.t,'editor'); return last.draft; };
  const patch = (t,d,extra) => msg({t, id:d.id,raw:d.raw,title:d.title,thoughts:d.thoughts,tags:d.tags,source:d.source,...extra});
  boot(before);
  const a=open({origin:'clipboard',...(type==='image'?{imagePng:synthetic}:{raw:'合成 A，中文\r\n  one'})});
  patch('patch',a,{thoughts:'private-A'});msg({t:'hide'});
  // This *old* binary has no Windows sharing-violation retry. On an OS-level I/O
  // error only, repeat the user's Esc action; do not modify its files or suppress
  // failed provenance checks. Never retry any candidate action in this upgrade test.
  if (process.platform==='win32' && last.t==='error' && last.message==='本地读写失败；请检查目录权限与可用空间。') {
    console.warn('Old 2.2.0 fixture: repeating Esc once after an OS-level I/O failure');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,350); msg({t:'hide'});
  }
  assert.equal(last.t,'hide',last.message);
  phase=type+' / boot candidate';boot(after);assert.equal(state.status().pending,true);
  const blank=open({origin:'clipboard',message:'合成失败：读取不可用'});
  assert.deepEqual([blank.raw,blank.imagePng,blank.source,blank.thoughts],['',undefined,'','']);
  const b=open({origin:'clipboard',raw:'合成 B\r\n  two'});
  assert.notEqual(b.id,a.id);assert.notEqual(b.id,blank.id);assert.equal(b.thoughts,'');assert.equal(b.imagePng,undefined);
  patch('save',b);assert.equal(last.t,'saved');
  const dir=path.join(vault,'in'), {name,text:saved}=savedDraft(dir,b);
  assertInbox(dir,name);
  assert.ok(saved.includes(b.raw));assert.ok(!saved.includes('private-A'));assert.ok(!saved.includes(a.id));
  boot(after);const restored=open({origin:'manual'});
  assert.deepEqual(restored,{...a,thoughts:'private-A'});
  assert.equal(fs.readFileSync(settingsFile,'utf8'),settings);close();
}
try {forType('text');forType('image');console.log('PASS: real 2.2.0 text & image drafts → new blank/current B → save B → restart → manual restores exact A; config unchanged.');}
catch (e) { console.error('Failed during '+phase); try { close(); } catch (secondary) { console.error('Cleanup: '+secondary.message); } throw e; }
finally { assert.equal(path.dirname(root),tmp);assert.match(path.basename(root),/^ssj-evolve-[\w-]+$/u);fs.rmSync(root,{recursive:true,force:true}); }
