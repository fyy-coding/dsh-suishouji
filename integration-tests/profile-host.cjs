'use strict';
// Test harness only. The published package is installed & selected by the isolated profile,
// never imported from the workspace. Machine-readable replies are on a dedicated prefix.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline');
const {createRequire} = require('node:module');
const NAME = '@suishouji/dsh-integrated';
const reply = x => process.stdout.write(`@@SSJ@@${JSON.stringify(x)}\n`);
async function main() {
  const root = fs.realpathSync(process.cwd());
  const expected = p => path.join(root, p);
  assert.equal(fs.realpathSync(process.env.DSH_HOME), expected('dsh'));
  const profileDir = expected(path.join('dsh','profiles','ssj-qa'));
  assert.equal(fs.realpathSync(process.env.DSH_PROFILE_DIR), profileDir);
  if (process.env.SUISHOUJI_PLUGIN_TEST_HOME) assert.equal(fs.realpathSync(process.env.SUISHOUJI_PLUGIN_TEST_HOME), path.join(profileDir,'data','suishouji-integrated'));
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(process.versions.electron && path.isAbsolute(process.env.DSH_INSTALL_DIR));
  const load = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const {createLaunchEnvironmentSnapshot} = load('@deepseek-ai/dsh-launch-environment');
  const {runProfile} = load('@deepseek-ai/dsh/profile-boot');
  const environment = createLaunchEnvironmentSnapshot([{source: 'process', values: process.env}]);
  const tools = path.join(path.dirname(process.execPath), 'resources', 'runtime', 'primary-runtime', 'dependencies');
  const packageManager = {command:path.join(tools,'node','bin','node.exe'), args:[path.join(tools,'pnpm','bin','pnpm.mjs')],
    env:{...process.env, NPM_CONFIG_OFFLINE:'true', NPM_CONFIG_IGNORE_SCRIPTS:'true', NPM_CONFIG_STORE_DIR:expected('store')}};
  const {ctx, shutdown} = await runProfile({environment, profile: 'ssj-qa', patchFiles: [], args: [], packageManager});
  const manager = ctx.get('pluginManager');
  const commands = ctx.get('commands');
  assert.ok(ctx.get('loader') && ctx.get('hmr') && manager && commands, 'isolated Loader, HMR, PluginManager and Commands must be live');
  assert.equal(fs.realpathSync(ctx.get('profileContext').dir), expected(path.join('dsh', 'profiles', 'ssj-qa')));
  const agent = {id:'ssj-fixture'};
  const cmd = () => commands.find(agent, 'suishouji');
  const assertActive = async () => {
    const entries = (await manager.listPlugins()).filter(p => p.moduleName === NAME);
    assert.equal(entries.length, 1, 'manager inventory must contain one published host module');
    assert.equal(entries[0].fiberPhase, 'active', entries[0].diagnostic);
    const manifest=JSON.parse(fs.readFileSync(path.join(profileDir,'node_modules',NAME,'package.json'),'utf8'));
    assert.equal(manifest.name,NAME); assert.equal(manifest.version,require('../integrated/package.json').version,'artifact must match the local release manifest');
    assert.ok(cmd(), 'real command must be installed');
    assert.equal(cmd().recordInput, false);
    const inspectRange = rawInput => cmd().handler({rawInput,agent,signal:new AbortController().signal,attachments:[]});
    const rangeStatus = await inspectRange('review status');
    assert.equal(rangeStatus.kind,'success');assert.match(rangeStatus.text,/没有范围审阅/);
    const badDates = await inspectRange('organize 2025-02-30');
    assert.equal(badDates.kind,'error');assert.match(badDates.text,/起止日期/); // validation only: no vault, model or browser
  };
  const toggle = async (on, entry=false) => {
    const row = entry && (await manager.listPlugins()).find(p => p.moduleName === NAME);
    const changed = entry ? await manager.setPluginEnabled(row.entryId, on) : await manager.setBundleEnabled(NAME, on);
    assert.equal(changed.application, 'applied', JSON.stringify(changed));
    assert.equal(changed.changed, true);
    if (on) await assertActive();
    else assert.equal(cmd(), undefined, 'command must be gone on live deselection');
  };
  reply({event:'boot', version:load('@deepseek-ai/dsh/package.json').version, electron:process.versions.electron});
  for await (const line of rl.createInterface({input:process.stdin, terminal:false})) {
    const action = line.trim();
    try {
      if (action === 'install') {
        assert.equal(cmd(), undefined, 'new profile must not already expose this plugin');
        const changed = await manager.installBundle(expected('candidate.tgz'));
        assert.equal(changed.application, 'applied', JSON.stringify(changed));
        await assertActive();
      } else if (action === 'config') {
        const settings=ctx.get('settings'); assert.ok(settings,'actual host settings service must be active');
        const defaults={batchAiEnabled:true,batchCandidateLimit:200};
        const descriptor=()=>settings.describe().find(v=>v.ns==='suishouji-integrated');
        const form=descriptor(); assert.ok(form,'Config must be projected on the installed entry');
        assert.equal(form.applies,'live'); assert.equal(form.autoGenerate,true); assert.deepEqual(form.value,defaults);
        // Inspect uses this public projector on the live Loader entry's Config. Test the
        // real package, not a test schema or a hand-written JSON Schema approximation.
        const {createConfigProjector,isNativeConfigSchema}=load('@deepseek-ai/dsh-app-boot');
        const entry=ctx.get('configEditor').entries().find(row=>row.options.id===form.ns);
        const native=entry?.fiber?.runtime?.Config; assert.ok(isNativeConfigSchema(native));
        const {schema:jsonSchema,acceptsMissing,limitations}=(await createConfigProjector())(native,'config');
        assert.equal(acceptsMissing,true); assert.deepEqual(limitations,[]);
        const props=jsonSchema.anyOf.find(n=>n.properties).properties;
        assert.deepEqual(Object.keys(props).sort(),Object.keys(defaults).sort());
        assert.equal(props.batchAiEnabled.default,true); assert.ok(props.batchAiEnabled.anyOf.some(n=>n.type?.includes('boolean')));
        assert.equal(props.batchCandidateLimit.default,200);
        assert.ok(props.batchCandidateLimit.anyOf.some(n=>n.type?.includes('integer')&&n.minimum===1&&n.maximum===200));
        const schema=form.schema, fields=schema.refs[schema.uid].dict;
        assert.deepEqual(Object.keys(fields).sort(),Object.keys(defaults).sort());
        const ai=schema.refs[fields.batchAiEnabled], limit=schema.refs[fields.batchCandidateLimit];
        assert.equal(ai.type,'boolean'); assert.equal(ai.meta.default,true); assert.equal(limit.type,'number');
        assert.deepEqual([limit.meta.min,limit.meta.max,limit.meta.step,limit.meta.default],[1,200,1,200]);
        for(const f of [ai,limit]) for(const lang of ['en','zh']) assert.ok(f.meta.description[lang]);
        for(const bad of [0,201,1.5,'2']) await assert.rejects(settings.update(form.ns,{batchCandidateLimit:bad},form.revision));
        await assert.rejects(settings.update(form.ns,{batchAiEnabled:'false'},form.revision));
        const updated={batchAiEnabled:false,batchCandidateLimit:1};
        await settings.update(form.ns,updated,form.revision); assert.deepEqual(descriptor().value,updated);
        const status=async()=>{const r=await cmd().handler({rawInput:'status',agent,signal:new AbortController().signal,attachments:[]});assert.equal(r.kind,'success');return r.text;};
        assert.match(await status(),/批量 AI：关闭；批量候选上限：1；/);
        await settings.replace(form.ns,{},descriptor().revision); assert.deepEqual(descriptor().value,defaults);
        assert.match(await status(),/批量 AI：开启（仅手动生成）；批量候选上限：200；/);
      } else if (action === 'enabled-at-boot') await assertActive();
      else if (action === 'enable-entry' || action === 'disable-entry') await toggle(action === 'enable-entry',true);
      else if (action === 'enable' || action === 'disable') await toggle(action === 'enable');
      else if (action === 'manual' || action === 'status') {
        const result = await cmd().handler({rawInput:` ${action}`, signal:new AbortController().signal, agent, attachments:[]});
        assert.equal(result.kind, 'success', result.text);
        if (action === 'status') { reply({event:action, text:result.text}); continue; }
      } else if (/^fixture (?:A|B|empty|unreadable) [1-9][0-9]*$/.test(action)) {
        const [,kind,pid]=action.split(' ');
        const id=require('./windows-profile-image-seed.cjs').inject(kind,Number(pid),profileDir);
        reply({event:action,id}); continue;
      } else if (action === 'exit') {
        await shutdown.shutdown(0); reply({event:'exit'}); return;
      } else throw Error('Unsupported harness action'); // No capture/clipboard/AI command, by construction.
      reply({event:action});
    } catch (e) { reply({event:'error', message:e.stack}); }
  }
  await shutdown.shutdown(0);
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
