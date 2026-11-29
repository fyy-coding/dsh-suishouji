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
    assert.equal(manifest.name,NAME); assert.equal(manifest.version,'2.3.0','this acceptance suite requires the installed 2.3.0 package');
    assert.ok(cmd(), 'real command must be installed');
    assert.equal(cmd().recordInput, false);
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
