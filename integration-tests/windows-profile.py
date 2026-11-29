"""Isolated DSH Desktop loader + installed Windows artifact lifecycle acceptance. Stdlib only."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import traceback
import uuid

HERE = Path(__file__).resolve().parent
NAME = '@suishouji/dsh-integrated'
KEY = 'Ctrl+Alt+Shift+F24'


def check(ok, message):
    if not ok: raise AssertionError(message)


def until(what, probe, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        found = probe()
        if found: return found
        time.sleep(0.08)
    raise TimeoutError('Timed out: ' + what)


def write_json(p, value):
    p.write_text(json.dumps(value, ensure_ascii=True), encoding='utf8')


class Host:
    def __init__(self, exe, root, env):
        self.root = root
        self.err = (root/'host.stderr').open('ab')
        self.p = subprocess.Popen([str(exe), '--expose-internals', str(HERE/'profile-host.cjs')],
                                  cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.err)
        self.q = queue.Queue()
        def drain():
            try:
                for line in self.p.stdout:
                    if line.startswith(b'@@SSJ@@'): self.q.put(json.loads(line[7:]))
            finally: self.q.put(None)
        self.thread = threading.Thread(target=drain, daemon=True); self.thread.start()

    def action(self, name, timeout=25):
        if name != 'boot': self.p.stdin.write(name.encode('ascii') + b'\n'); self.p.stdin.flush()
        try: result = self.q.get(timeout=timeout)
        except queue.Empty: raise TimeoutError('No host reply: '+name) from None
        check(result and result.get('event') == name, f'{name}: {result}')
        return result

    def hard_stop(self):
        self.p.kill(); self.p.wait(timeout=8)

    def close(self):
        if self.p.poll() is None: self.hard_stop()
        self.p.stdin.close(); self.thread.join(2); self.p.stdout.close(); self.err.close()


def child_env(root, desktop):
    win = Path(os.environ['SystemRoot']); sw = win/'System32'
    tools = desktop.parent/'resources'/'runtime'/'primary-runtime'/'dependencies'
    home, temp = root/'user', root/'tmp'
    paths = {'USERPROFILE':home, 'HOME':home, 'APPDATA':home/'Roaming', 'LOCALAPPDATA':home/'Local',
             'TEMP':temp, 'TMP':temp, 'DSH_HOME':root/'dsh', 'DSH_PROFILE_DIR':root/'dsh'/'profiles'/'ssj-qa',
             'SUISHOUJI_PLUGIN_TEST_HOME':root/'dsh'/'profiles'/'ssj-qa'/'data'/'suishouji-integrated',
             'PNPM_HOME':root/'pnpm-home', 'XDG_CONFIG_HOME':home/'config', 'XDG_CACHE_HOME':home/'cache',
             'XDG_DATA_HOME':home/'data', 'XDG_STATE_HOME':home/'state'}
    for p in paths.values(): p.mkdir(parents=True, exist_ok=True)
    env = {k:str(p) for k,p in paths.items()}
    env.update(SystemRoot=str(win), WINDIR=str(win), ComSpec=str(sw/'cmd.exe'),
               PATH=os.pathsep.join(map(str,[tools/'node'/'bin', sw, win])),
               DSH_INSTALL_DIR=str(desktop.parent/'resources'/'app.asar'/'dsh'/'node_modules'/'@deepseek-ai'/'dsh'),
               ELECTRON_RUN_AS_NODE='1', DSH_TELEMETRY_DISABLED='1', NO_COLOR='1',
               SYSTEMDRIVE=home.drive, PATHEXT='.COM;.EXE;.BAT;.CMD',
               NPM_CONFIG_USERCONFIG=str(root/'empty.npmrc'), NPM_CONFIG_GLOBALCONFIG=str(root/'empty.npmrc'))
    (root/'empty.npmrc').write_text('', encoding='ascii')
    return env, tools


def saved_note(inbox, before, after, expected_id=None):
    check(before <= after and len(after-before)==1, 'plain Enter must publish exactly one new Markdown')
    md, = after-before
    check(md.parent==inbox and not md.is_symlink() and md.is_file() and md.stat().st_nlink==1, 'unexpected Markdown path or file type')
    body=md.read_bytes().decode('utf-8')  # no universal-newline normalization of fixture bytes
    header=re.match(r'---\nid: "([0-7][0-9A-HJKMNP-TV-Z]{25})"\ntitle: "[^\n]*"\ncreated: "(\d{4}-\d\d-\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)"\n',body,re.ASCII)
    check(header and (expected_id is None or header[1]==expected_id), 'missing or wrong leading draft identity')
    stem=f'{header[2]} {header[3]}：{header[4]}：{header[5]} 随手记-草稿'
    candidate=inbox/(stem+'.md'); ordinal=1
    while candidate in before:
        ordinal+=1; candidate=inbox/f'{stem}-{ordinal}.md'
    check(md.name==candidate.name, 'wrong creation-time filename or collision suffix')
    index=inbox/'.suishouji-names'
    check(index.is_dir() and index.resolve()==index, 'missing or redirected filename index')
    for leaf,value in [(header[1]+'.name',md.name),(header[1]+'.done','1'),(md.stem+'.owner',header[1])]:
        record=index/leaf
        check(record.is_file() and record.resolve()==record and record.stat().st_nlink==1 and record.read_bytes()==value.encode('utf-8'), 'incorrect filename index record')
    check(len(list(index.iterdir()))==3*len(after), 'unexpected filename index records after publication')
    return md,body


def exercise_editor(host, win, pid, process, desk, inbox):
    def notes():
        files=set(inbox.parent.rglob('*.md'))
        check(all(p.parent==inbox for p in files),'test vault received unexpected Markdown outside its configured inbox')
        return files
    def opening():
        host.action('manual')  # never default command / capture; manual UI never touches clipboard
        hwnds=until('visible manual editor on isolated desktop', lambda:win.visible_windows(pid))
        check(len(hwnds)==1,'ambiguous native editor')
        return win.Editor(pid,process,hwnds[0],desk)
    def focused(editor,name): until('keyboard focus on '+name,lambda:editor.focus()==name,3)
    def hidden(): until('native editor hidden',lambda:not win.visible_windows(pid),4)
    def saved(before,raw,thoughts):
        hidden(); _,body=saved_note(inbox,before,notes())
        check('capture_format: 2\n---\n' in body and '## 我的想法' not in body,'unexpected draft file version or legacy thoughts section')
        section='## 原始摘录\n\n```text\n'+raw+'\n```\n'
        check(body.count(section)==1,'saved note missing exact synthetic original')
        if thoughts:
            expect='```text\n备注：'+thoughts+'\n```\n'
            check(body.count(expect)==1 and body.index(expect)<body.index(section),'nonempty remark was lost, changed, or misplaced')
        else:
            check('备注：' not in body and '## 备注' not in body and body.count('```text\n')==1,'empty remark still emitted a block')
        check('未保存草稿：无' in host.action('status')['text'],'pressing Enter did not finish the draft')
    initial=notes(); check(not initial,'fresh test inbox not empty'); key=uuid.uuid4().hex
    raw='qa-'+key+' 原文'; first='备注草稿 '+key; last='继续第二行'
    editor=opening(); focused(editor,'raw'); check(all(not editor.text(k) for k in editor.fields),'fresh draft is not empty')
    editor.append('raw',raw); editor.post_key('raw','tab'); focused(editor,'thoughts'); editor.append('thoughts',first)
    editor.post_key('thoughts','escape'); hidden()
    check(initial==notes() and '未保存草稿：有' in host.action('status')['text'],'Esc published or discarded the draft')
    editor=opening(); focused(editor,'thoughts')
    check(editor.text('raw')==raw and editor.text('thoughts')==first,'Esc /manual roundtrip lost edits')
    print('PASS manual: two always-visible editors / zero buttons, Tab to remarks, Escape hides and retains both fields; reopen focuses remarks')
    editor.shift_enter('thoughts'); check(initial==notes() and win.visible_windows(pid),'Shift+Enter saved or hid instead of inserting newline')
    editor.append('thoughts',last); editor.post_key('thoughts','enter'); saved(initial,raw,first+'\r\n'+last)
    print('PASS Shift+Enter adds native CRLF without saving; one plain Enter -> one Markdown + byte-exact multiline remark and raw + hidden')
    before=notes(); editor=opening(); focused(editor,'raw'); check(all(not editor.text(k) for k in editor.fields),'new blank draft inherited previous text')
    raw='无备注 '+key; editor.append('raw',raw); editor.post_key('raw','enter'); saved(before,raw,'')
    print('PASS plain Enter in raw publishes exactly one new note with no empty remark block')


def worker(root, desk, args, win):
    win.verify_desktop(desk)
    print('PASS worker bound to unique test desktop (never switched)')
    exe = Path(args.desktop).resolve(strict=True); env, tools = child_env(root, exe)
    profile = Path(env['DSH_PROFILE_DIR']); state = Path(env['SUISHOUJI_PLUGIN_TEST_HOME'])
    write_json(profile/'package.json', {'name':'ssj-qa', 'private':True, 'version':'0.0.0', 'dsh':{'profile':{'bundles':[]}}})
    rows = [{'id':id,'name':'@deepseek-ai/'+pkg} for id,pkg in [('timer','cordis-plugin-timer'),('hmr','dsh-hmr'),
                                                                  ('command-runtime','dsh-commands'),('plugin-manager','dsh-plugin-manager'),
                                                                  ('config-editor','dsh-config-editor'),('settings','dsh-settings')]]
    rows[1]['config']={'root':[]}
    write_json(profile/'cordis.patch.yml',[{'insert':rows}])  # JSON is YAML; no active profile/base bundle used.
    vault = root/'vault'; vault.mkdir(); inbox = vault/'Fixture Inbox'
    write_json(state/'settings.json', {'v':1, 'vault':str(vault), 'inbox':inbox.name, 'hotkey':KEY})
    if not args.framework_only:
        archive = Path(args.artifact).resolve(strict=True)
        # Give the real DSH manager a local tarball, with all of its package operations isolated/offline.
        opts = f'autoInstallPeers: false\noffline: true\nignoreScripts: true\nregistry: http://127.0.0.1:9/\nstoreDir: {json.dumps(str(root/"store"))}\n'
        # Mirror only the reviewed Desktop runtime dependency closure, inside this temporary
        # profile. Use actual distribution bytes, not mocks, lifecycle scripts or the user's store.
        subprocess.run([str(exe),str(HERE/'desktop-schema-fixture.cjs')],cwd=root,env=env,check=True)
        opts+='overrides:\n'
        for directory in sorted((root/'desktop-deps').iterdir()):
            pkg=json.loads((directory/'package.json').read_text(encoding='utf8'))
            tgz=root/(directory.name+'.tgz')
            with tarfile.open(tgz,'w:gz') as tar: tar.add(directory,arcname='package')
            opts+=f'  {json.dumps(pkg["name"])}: {json.dumps("file:"+tgz.as_posix())}\n'
        (profile/'pnpm-workspace.yaml').write_text(opts, encoding='ascii')
        shutil.copyfile(archive,root/'candidate.tgz'); print('ARTIFACT SHA256', hashlib.sha256((root/'candidate.tgz').read_bytes()).hexdigest())
    host = Host(exe, root, env)
    handles = []
    try:
        boot = host.action('boot'); print('PASS actual DSH Loader / HMR / PluginManager / Commands', boot['version'], boot['electron'])
        if args.framework_only:
            host.action('exit'); host.p.stdin.close(); check(host.p.wait(timeout=8)==0,'host failed'); return
        check(win.free_key(), 'test key already occupied; will not claim or release somebody else’s key')
        def active(action):
            host.action(action,45)  # real installation/toggle -> profile patch reconciliation -> Cordis effect
            expected=(profile/'node_modules'/NAME/'bin'/'win32-x64'/'CaptureWindow.exe').resolve(strict=True)
            check(expected.is_relative_to(profile.resolve()), 'installed helper must be physically in temporary profile')
            if action=='install': print('INSTALLED WINDOWS EXE SHA256',hashlib.sha256(expected.read_bytes()).hexdigest())
            last = ['']
            def ready():
                last[0] = host.action('status')['text']; return '小窗已就绪' in last[0] and KEY in last[0]
            try: until('ready and active key',ready)
            except TimeoutError: raise AssertionError('Readiness failure: '+last[0]) from None
            pid,h = until('own expected helper',lambda:win.own_child(host.p.pid,expected)); handles.append(h)
            check(not win.free_key(),'key not owned at OS level')
            check(win.visible_windows(pid)==[],'native window visible before manual')
            print('PASS automatic hidden start + installed EXE identity + OS registration',f'host={host.p.pid} helper={pid}')
            return pid,h
        pid,h=active('install'); host.action('config')
        check(win.wait(h,0)!=0 and not win.free_key() and not win.visible_windows(pid),'live settings edit restarted, released, or revealed the helper')
        print('PASS actual Settings projection / bilingual defaults, bounds, live update + reset on the same hidden helper')
        exercise_editor(host,win,pid,h,desk,inbox)
        host.action('disable'); check(win.wait(h,5000)==0,'disabled helper survived'); check(win.free_key(),'disable did not release key')
        print('PASS live manager disable: command removed, process exited, hotkey released')
        img_spec=importlib.util.spec_from_file_location('image_qa',HERE/'windows-profile-image.py')
        image_qa=importlib.util.module_from_spec(img_spec); img_spec.loader.exec_module(image_qa)
        # Only synthesize this verified child's capture receipts. Never send it a real capture gesture.
        pid,h=active('enable'); image_qa.finish(host,win,pid,h,desk,inbox,until,saved_note)
        host.hard_stop()  # kill *only* host; job stays open, so external wait proves native EOF/death independently.
        check(win.wait(h,5000)==0,'helper survived hard host exit'); check(win.free_key(),'unexpected host exit did not release key')
        print('PASS hard exit of only the host: helper exited on its own, same key acquired again')
        host.close(); env.pop('SUISHOUJI_PLUGIN_TEST_HOME'); host=Host(exe,root,env); host.action('boot')
        pid,h=active('enabled-at-boot')  # no install/enable commands; same saved profile, actual profile state path
        host.action('disable-entry'); check(win.wait(h,5000)==0 and win.free_key(),'plugin-row toggle did not release resources')
        print('PASS cold boot from saved selection without test-home override; live plugin-row disable releases helper and key')
        pid,h=active('enable-entry'); host.action('exit'); host.p.stdin.close(); check(host.p.wait(timeout=8)==0,'host graceful shutdown failed')
        check(win.wait(h,5000)==0 and win.free_key(),'helper survived normal DSH shutdown'); print('PASS plugin-row re-enable and graceful DSH profile shutdown')
    finally:
        host.close()
        for h in handles: win.close(h)


def main():
    if sys.platform!='win32': raise SystemExit('Windows only')
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--framework-only',action='store_true'); mode.add_argument('--artifact',help='trusted release npm/pnpm .tgz')
    parser.add_argument('--desktop',default=os.environ.get('DSH_NODE_EXECUTABLE'),help='Installed DSH Desktop executable')
    parser.add_argument('--worker',nargs=2,help=argparse.SUPPRESS); args=parser.parse_args()
    if not args.desktop: parser.error('Set --desktop or DSH_NODE_EXECUTABLE')
    if not (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode): parser.error('run using python -I -S -B')
    spec=importlib.util.spec_from_file_location('win32_qa',HERE/'win32_qa.py'); win=importlib.util.module_from_spec(spec); spec.loader.exec_module(win)
    if args.worker:
        root=Path(args.worker[0]).resolve(strict=True)
        check(root==Path.cwd() and root.name.startswith('ssj-profile-qa-'),'worker must run in a fresh test cwd')
        # Verify the binding before touching even fixture files (this private mode is not a user entry point).
        win.verify_desktop(args.worker[1])
        with (root/'run.log').open('x',encoding='utf-8',buffering=1) as log:
            sys.stdout=sys.stderr=log
            try: worker(root,args.worker[1],args,win); return 0
            except Exception: traceback.print_exc(file=log); return 1
            finally: sys.stdout,sys.stderr=sys.__stdout__,sys.__stderr__
    opts = ['--framework-only'] if args.framework_only else ['--artifact',str(Path(args.artifact).resolve(strict=True))]
    desktop=str(Path(args.desktop).resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix='ssj-profile-qa-') as tmp:
        root=Path(tmp).resolve(); log=root/'run.log'
        try: return win.on_desktop(root,[str(Path(__file__).resolve()),'--desktop',desktop,*opts])
        finally:
            if log.exists(): sys.stdout.buffer.write(log.read_bytes().decode('utf-8',errors='replace').encode('utf-8'))
            diag=root/'host.stderr'
            if diag.exists() and diag.stat().st_size: sys.stderr.buffer.write(diag.read_bytes()[-6000:])


if __name__=='__main__': sys.exit(main())
