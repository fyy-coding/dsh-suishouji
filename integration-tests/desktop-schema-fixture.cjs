'use strict';
// Invoked only by windows-profile.py in its fresh disposable test home. Electron's
// ASAR-aware fs can read these exact Desktop distributions; standalone pnpm cannot.
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const root=fs.realpathSync(process.cwd());
assert.match(path.basename(root),/^ssj-profile-qa-/);
assert.equal(fs.realpathSync(process.env.DSH_PROFILE_DIR),path.join(root,'dsh','profiles','ssj-qa'));
assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE==='1');
const modules=path.dirname(path.dirname(process.env.DSH_INSTALL_DIR));
const target=path.join(root,'desktop-deps'); fs.mkdirSync(target);
function copy(from,to){
  fs.mkdirSync(to);
  for(const ent of fs.readdirSync(from,{withFileTypes:true})){
    const src=path.join(from,ent.name), dest=path.join(to,ent.name);
    if(ent.name==='node_modules') continue;
    if(ent.isDirectory()) copy(src,dest);
    else { assert.ok(ent.isFile(),`unexpected fixture file type: ${ent.name}`); fs.writeFileSync(dest,fs.readFileSync(src),{flag:'wx'}); }
  }
}
// Intentionally whitelist the complete, public runtime closure. A changed Desktop
// distribution gets reviewed, not silently fetched from the network or user's store.
const pkgs={'@deepseek-ai/schemastery':'3.19.0','@deepseek-ai/cosmokit':'1.9.0','@standard-schema/spec':'1.1.0'};
for(const [name,version] of Object.entries(pkgs)){
  const src=path.join(modules,name), pkg=JSON.parse(fs.readFileSync(path.join(src,'package.json'),'utf8'));
  assert.equal(pkg.name,name); assert.equal(pkg.version,version);
  assert.ok(Object.keys(pkg.dependencies??{}).every(dep=>Object.hasOwn(pkgs,dep)));
  copy(src,path.join(target,name.slice(name.lastIndexOf('/')+1)));
}
