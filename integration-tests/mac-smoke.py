"""Run a trusted CaptureWindow in a disposable macOS GUI login session (no DSH needed).

From the repository root, for example on an Apple Silicon runner:
  python3 -I -S -B integration-tests/mac-smoke.py --arch arm64 --kind packaged \
    integrated/bin/darwin-arm64/CaptureWindow
For a separate fresh Xcode build use --kind sdk and pass its binary path.
The image case starts at the Host editor frame (generated 3×2 PNG); it does
not test clipboard capture, Host attachment storage or a note on disk.
No accessibility/screen capture, real keypress, capture intent, model or vault.
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import platform
import select
import shutil
import socket
import subprocess
import tempfile
import time


HERE = Path(__file__).resolve().parent
MACHINE = {'arm64': 'arm64', 'x64': 'x86_64'}
A, B = 'Ctrl+Alt+Shift+Command+7', 'Ctrl+Alt+Shift+Command+8'
DEADLINE = 10
LIMIT = 16 * 1024 * 1024  # protocol 2.2; ordinary smoke frames are tiny
# Generated in memory, six synthetic RGB pixels, no user image, network or file reference.
FIXTURE_PNG = ('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFklEQVR4nGP4z8DAAMH/'
               '//8vLy8HMgFLyAdg19uPNwAAAABJRU5ErkJggg==')
TEXT_FIELDS = ('id', 'raw', 'thoughts', 'title', 'tags', 'source')


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


class Peer:
    """Only owned child PIDs, with a private stdin/stdout and clipboard-guard ACK."""
    def __init__(self, binary, root, env, label):
        self.label = label
        self.buf = bytearray()
        self.probe, child = socket.socketpair()  # local, unnamed, no listener
        self.probe.settimeout(DEADLINE)
        try:
            fd = child.fileno()
            self.p = subprocess.Popen([str(binary), '--dsh-managed-v1'], cwd=root,
                                      env=dict(env, SSJ_GUARD_FD=str(fd)), pass_fds=(fd,),
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, bufsize=0)
        except BaseException:
            self.probe.close()
            raise
        finally:
            child.close()
        try:
            check(self.probe.recv(1) == b'G', f'{label}: clipboard guard not active; refused to send init')
        except BaseException:
            self.close()
            raise

    def probe_one(self, op):
        self.probe.sendall(op)
        reply = self.probe.recv(1)
        check(reply, self.label + ': probe closed')
        return reply

    def view(self, expected):
        check(self.probe_one(b'V') == expected, self.label + ': unexpected AppKit window visibility')

    def focus(self, expected):
        check(self.probe_one(b'F') == expected,
              self.label + ': expected two visible editable named text views, no editor buttons, correct first responder')

    def preview(self, present):
        check(self.probe_one(b'I') == (b'I' if present else b'-'),
              self.label + ': unexpected synthetic image preview state')

    def local_key(self, op):
        check(op in (b'X', b'J', b'S', b'L', b'T', b'B', b'D') and self.probe_one(op) == b'K',
              self.label + ': refused to send local NSEvent to the editor')

    def wait_hidden(self):
        until = time.monotonic() + 4
        while True:
            state = self.probe_one(b'V')
            if state == b'H':
                return
            check(state == b'E' and time.monotonic() < until,
                  self.label + ': editor did not hide after save acknowledgement')
            time.sleep(0.05)

    def send(self, msg):
        # Deliberately closed command set; do not add capture or simulated hotkeys.
        check(msg['t'] in {'init', 'bind', 'intent', 'editor', 'error', 'saved', 'hide', 'quit'} and
              (msg['t'] != 'intent' or msg.get('action') == 'manual'), 'unsafe fixture intent')
        self.p.stdin.write((json.dumps(msg, ensure_ascii=True) + '\n').encode('ascii'))

    def reply(self):
        until = time.monotonic() + DEADLINE
        fd = self.p.stdout.fileno()
        while b'\n' not in self.buf:
            left = until - time.monotonic()
            check(left > 0 and select.select([fd], [], [], max(left, 0))[0], self.label + ': reply timeout')
            chunk = os.read(fd, 4096)
            check(chunk, f'{self.label}: premature EOF (status={self.p.poll()}, 87=clipboard regression)')
            self.buf.extend(chunk)
            check(len(self.buf) <= LIMIT, self.label + ': oversized frame')
        frame, _, tail = self.buf.partition(b'\n')
        self.buf = bytearray(tail)
        # Never print pipe contents (even on failure).
        obj = json.loads(frame.decode('utf-8'))
        check(isinstance(obj, dict), self.label + ': expected object')
        return obj

    def key(self, op, key, expected):
        self.send({'t': op, 'key': key})
        obj = self.reply()
        check(obj.get('t') == 'key' and obj.get('key') == key and obj.get('ok') is expected,
              f'{self.label}: {op} {key} expected ok={expected}')

    def fence(self):
        # All key/wnd actions return synchronously on the owned child's main thread.
        # A later FIFO bind ACK bounds the resulting frames without relying on sleeps.
        self.send({'t': 'bind', 'key': A})
        frames = []
        for _ in range(24):
            msg = self.reply()
            if msg.get('t') == 'key':
                check(msg.get('key') == A and msg.get('ok') is True, 'lost test key at editor barrier')
                return frames
            frames.append(msg)
        raise RuntimeError('editor sent too many frames before barrier')

    def manual(self):
        self.send({'t': 'intent', 'action': 'manual'})
        obj = self.reply()
        check(obj.get('t') == 'open' and obj.get('origin') == 'manual' and obj.get('raw') == ''
              and not obj.get('source') and 'imagePng' not in obj, self.label + ': expected empty manual draft')

    def finish(self, action):
        if action == 'eof':
            self.p.stdin.close()  # no quit, no signal
        else:
            self.send({'t': 'quit'})  # stdin stays open until *after* exit
        code = self.p.wait(timeout=DEADLINE)
        check(code == 0, f'{self.label}: {action} exit {code} (87=clipboard regression)')

    def close(self):
        try:
            if self.p.poll() is None:  # only on teardown/error; never counts as an exit test
                self.p.kill()
                self.p.wait(timeout=DEADLINE)
        finally:
            self.p.stdin.close()
            self.p.stdout.close()
            self.probe.close()


def editor_case(peer, populated, finish):
    peer.manual()
    field = 'thoughts' if populated else 'raw'
    # No pasteboard capture. Treat the multiline CRLF input and invisible legacy
    # metadata as immutable synthetic fixtures, just as the Host supplies them.
    draft = dict(id=f'fixture-{field}-{finish}', created='2026-01-01T00:00:00Z',
                 origin='clipboard' if populated else 'manual',
                 raw='synthetic\r\n合成原文' if populated else '', thoughts='已有备注：' if populated else '',
                 title='fixture-title', tags='fixture-tag', source='fixture-source')
    def snapshot(frame, expected):
        check(all(frame.get(k) == expected[k] for k in TEXT_FIELDS),
              f'{field}/{finish}: wrong snapshot (frame contents withheld)')

    peer.send({'t': 'editor', 'draft': draft, 'message': ''})
    check(not peer.fence(), 'opening the editor must not submit or change a draft')
    peer.focus(b'N' if populated else b'R')
    for op in (b'X', b'J', b'X'):  # x, Shift+Return, x sent ONLY to owned NSWindow
        peer.local_key(op)
    edits = peer.fence()
    check(all(x.get('t') == 'patch' for x in edits), 'typing or Shift+Return submitted/closed editor')
    expected = dict(draft, **{field: draft[field] + 'x\nx'})  # append, do not replace prefilled remarks
    peer.local_key(b'T')
    peer.focus(b'R' if populated else b'N')
    peer.local_key(b'B')
    peer.focus(b'N' if populated else b'R')
    peer.send({'t': 'error', 'message': 'Synthetic error; keep edits'})
    check(not peer.fence(), 'unexpected action while displaying error')
    peer.view(b'E')

    peer.local_key(b'S' if finish == 'save' else b'L')  # Return or Escape
    frames = peer.fence()
    check(frames and frames[-1].get('t') == finish and
          all(x.get('t') == 'patch' for x in frames[:-1]), f'{field}: expected one {finish}')
    if finish == 'save':
        snapshot(frames[-1], expected)
    else:
        check(len(frames) >= 2, 'Escape must emit final patch before hide request')
        snapshot(frames[-2], expected)
    peer.view(b'E')  # never hide before the Host acknowledges save/hide
    if finish == 'save':
        peer.send({'t': 'saved', 'message': 'Synthetic acknowledgement'})
        check(not peer.fence(), 'unexpected action on saved acknowledgement')
        peer.wait_hidden()
    else:
        peer.send({'t': 'hide'})
        check(not peer.fence(), 'unexpected action on hide acknowledgement')
        peer.view(b'H')


def image_case(peer, remove):
    # Start at the authoritative Host -> editor boundary, not a pasteboard read.
    # Two independent drafts: save a pure image; then remove an image with a note.
    peer.manual()
    draft = dict(id='fixture-image-' + ('remove' if remove else 'only'),
                 created='2026-01-01T00:00:00Z', origin='clipboard', raw='',
                 thoughts='fixture-note:' if remove else '', title='', tags='', source='', imagePng=FIXTURE_PNG)
    state = {k: draft[k] for k in TEXT_FIELDS}

    def expect_frames(action=None):
        # Strict frame schema: image bytes/references/paths must not round-trip
        # in patch, save or removeImage. Never print the frame or contents.
        frames = peer.fence()
        if action:
            check(frames and frames[-1] == dict(state, t=action),
                  'image draft: missing or incorrect id-scoped ' + action)
            frames = frames[:-1]
        check(all(f == dict(state, t='patch') for f in frames), 'image draft: unexpected patch/side effect')

    peer.send({'t': 'editor', 'draft': draft, 'message': ''})
    check(not peer.fence(), 'image draft changed on opening')
    peer.preview(True)
    peer.focus(b'N')  # empty raw, present image -> remark; unlike a blank text draft
    if remove:
        peer.local_key(b'X')  # append to the note; remove must carry this precise snapshot
        state['thoughts'] += 'x'
        expect_frames()
        peer.local_key(b'D')  # Cmd+Shift+Backspace to this NSWindow only
        expect_frames('removeImage')
        peer.preview(True)  # sending the request is NOT permission to clear the image
        ack = {k: v for k, v in draft.items() if k != 'imagePng'}
        ack.update(state)
        peer.send({'t': 'editor', 'draft': ack, 'message': 'Synthetic removal acknowledgement'})
        check(not peer.fence(), 'unexpected action on authoritative editor ACK')
        peer.preview(False)
        peer.focus(b'R')
        peer.local_key(b'X')  # make a valid text-only draft; the edited note must survive
        state['raw'] += 'x'
        expect_frames()
    peer.local_key(b'S')
    expect_frames('save')
    peer.view(b'E')  # an image-only submission must also wait for the Host
    peer.preview(not remove)
    peer.send({'t': 'saved', 'message': 'Synthetic acknowledgement'})
    check(not peer.fence(), 'unexpected action on image save acknowledgement')
    peer.wait_hidden()


def unavailable_image_case(peer):
    # The Host could not load its attachment. Even with valid text, Enter must
    # not silently turn an inaccessible image into a text-only save.
    peer.manual()
    draft = dict(id='fixture-unavailable', raw='valid synthetic text', thoughts='fixture-note',
                 title='', tags='', source='', origin='clipboard', created='2026-01-01T00:00:00Z',
                 imageUnavailable=True)
    peer.send({'t': 'editor', 'draft': draft, 'message': ''})
    check(not peer.fence(), 'unavailable image generated an unsolicited action')
    peer.preview(False)
    peer.focus(b'N')
    peer.local_key(b'S')
    check(not peer.fence(), 'unavailable image produced a save/side effect')
    peer.view(b'E')
    peer.send({'t': 'hide'})  # close the synthetic draft; no real persistence is attempted
    check(not peer.fence(), 'unexpected action on fixture teardown')
    peer.view(b'H')


def fresh_id_case(peer):
    # Replace the still-open page directly at the Host boundary. No interim hide,
    # manual recovery or general pasteboard. Old image/remark/raw/hidden metadata
    # would now be observable in preview, focus and exact snapshots on Enter.
    old = dict(id='synthetic-A', raw='old raw', thoughts='old remark', source='old source',
               title='old title', tags='old tags', imagePng=FIXTURE_PNG)
    for replacement in ('blank', 'text', 'image'):
        peer.send({'t': 'editor', 'draft': old, 'message': 'old status'})
        check(not peer.fence(), 'old fixture changed when presented')
        peer.preview(True)
        new = {'id': 'synthetic-B-' + replacement}
        if replacement == 'text':
            new['raw'] = 'new text'
        elif replacement == 'image':
            new['imagePng'] = FIXTURE_PNG
        peer.send({'t': 'editor', 'draft': new, 'message': ''})
        check(not peer.fence(), 'new id emitted a patch for old controls')
        peer.preview(replacement == 'image')
        peer.focus(b'R' if replacement == 'blank' else b'N')
        state = {k: new.get(k, '') for k in TEXT_FIELDS}
        if replacement == 'blank':
            peer.local_key(b'X')
            state['raw'] = 'x'
            check(all(f == dict(state, t='patch') for f in peer.fence()), 'old data carried into blank draft')
        peer.local_key(b'S')
        check(peer.fence() == [dict(state, t='save')], 'new id inherited old text or metadata')
        # Immediate follow-up in the same stdin FIFO: old saved timer must not
        # swallow a new explicit intent. Manual exercises that route without capture.
        peer.send({'t': 'saved', 'message': 'previous draft saved'})
        peer.manual()
    peer.send({'t': 'hide'})
    check(not peer.fence(), 'unexpected action in fresh-id teardown')


def exercise(binary, root, env):
    with ExitStack() as stack:
        def peer(label):
            p = Peer(binary, root, env, label)
            stack.callback(p.close)
            return p

        a = peer('owner')
        a.key('init', A, True)
        a.view(b'H')                         # current process's AppKit windows only
        a.key('bind', A, True)               # idempotent same-key bind
        b = peer('contender')
        b.key('init', A, False)              # real second process competes for A
        b.manual()                           # manual works even after a failed init registration
        b.key('bind', B, True)
        a.key('bind', B, False)              # failed replacement
        b.key('bind', A, False)              # A is still owned, not silently lost on failure
        print('PASS init, collision, idempotence, failed replacement retains old key', flush=True)

        for populated in (False, True):
            for finish in ('save', 'hide'):
                editor_case(a, populated, finish)
        print('PASS empty/populated focus, two editable views, no content buttons, and local NSEvents '
              'in both fields: Tab/Shift+Tab focus, Shift+Return newline, Return save, Escape patch/hide; Host ACK required', flush=True)

        for remove in (False, True):
            image_case(a, remove)
        unavailable_image_case(a)
        fresh_id_case(a)
        print('PASS replacement editor clears prior text/preview/hidden metadata and accepts a post-save intent', flush=True)
        print('PASS synthetic Host PNG preview, image-only Return, note focus, id-scoped remove, '
              'preview retained until editor ACK, unavailable attachment blocks save; '
              'no clipboard capture or attachment storage tested', flush=True)

        a.finish('eof')                      # OS closed the only writer; no helper termination by harness
        b.key('bind', A, True)               # A can now be acquired; successful change releases B
        c = peer('witness')
        c.key('init', B, True)
        c.key('bind', A, False)
        b.finish('quit')                     # release A without waiting for EOF
        c.key('bind', A, True)
        c.finish('eof')
        print('PASS EOF/quit exits and cross-process reacquisition; successful bind releases old key', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arch', choices=MACHINE, required=True)
    parser.add_argument('--kind', choices=('packaged', 'sdk'), required=True)
    parser.add_argument('binary', type=Path)
    args = parser.parse_args()
    machine = MACHINE[args.arch]
    check(platform.system() == 'Darwin' and platform.machine() == machine,
          'Use the matching native macOS GUI runner, not translation or a cross-build.')
    translated = subprocess.check_output(['/usr/sbin/sysctl', '-in', 'sysctl.proc_translated'],
                                         text=True, timeout=10).strip()
    check(translated != '1', 'Refusing a Rosetta process; use the native runner architecture')
    src = args.binary.resolve(strict=True)
    check(src.is_file() and src.name == 'CaptureWindow', 'Expected CaptureWindow file')
    with tempfile.TemporaryDirectory(prefix='ssj-mac-smoke-') as d:
        root = Path(d).resolve()
        home, tmp = root / 'user', root / 'tmp'
        home.mkdir(); tmp.mkdir()
        env = dict(HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(tmp),
                   LANG='en_US.UTF-8', PATH='/usr/bin:/bin:/usr/sbin:/sbin')
        buildenv = dict(env)
        if os.environ.get('DEVELOPER_DIR'):
            buildenv['DEVELOPER_DIR'] = os.environ['DEVELOPER_DIR']
        # Test the exact bytes, independent of a source ZIP/checkout's executable mode.
        binary = root / 'CaptureWindow'
        shutil.copyfile(src, binary); binary.chmod(0o700)
        digest = hashlib.sha256(binary.read_bytes()).hexdigest()
        if args.kind == 'packaged':
            name = f'bin/darwin-{args.arch}/CaptureWindow'
            hashes = json.loads((HERE.parent / 'integrated/lib/native-hashes.json').read_text(encoding='utf-8'))
            check(hashes.get(name) == digest, 'Bundled helper does not match package inventory')
        archs = subprocess.check_output(['/usr/bin/xcrun', 'lipo', '-archs', str(binary)],
                                        env=buildenv, text=True, timeout=30).split()
        check(archs == [machine], f'Expected thin {machine} Mach-O, got {archs}')
        print(f'Testing {args.kind} {args.arch} sha256={digest}', flush=True)
        guard = root / 'clipboard-guard.dylib'
        subprocess.run(['/usr/bin/xcrun', '--sdk', 'macosx', 'clang', '-arch', machine,
                        '-dynamiclib', '-fobjc-arc', '-fblocks', str(HERE / 'mac-smoke.m'),
                        '-framework', 'AppKit', '-framework', 'Foundation', '-o', str(guard)],
                       env=buildenv, check=True, timeout=90)
        if args.kind == 'sdk':
            # Source unit: inert NSObject fixtures expose only items/types/data/text.
            # No access to a system OR named pasteboard, even for empty/failure tests.
            native = HERE.parent / 'integrated/native/macos'
            check_unit = root / 'origin-unit'
            subprocess.run(['/usr/bin/xcrun', '--sdk', 'macosx', 'clang', '-arch', machine,
                            '-fobjc-arc', '-I', str(native), str(HERE / 'mac-smoke.origins.m'),
                            str(native / 'ClipboardImage.m'), str(native / 'Raster.c'),
                            '-framework', 'AppKit', '-framework', 'Foundation', '-framework', 'CoreGraphics',
                            '-framework', 'ImageIO', '-lz', '-o', str(check_unit)], env=buildenv, check=True, timeout=90)
            subprocess.run([str(check_unit)], cwd=root, env=env, check=True, timeout=15)
            print('PASS clipboard-origin contract on inert item fixtures (no pasteboard access)', flush=True)
        env['DYLD_INSERT_LIBRARIES'] = str(guard)
        exercise(binary, root, env)
        print(f'PASS {args.kind} {args.arch} {digest}: native helper protocol only; '
              'not Desktop/plugin installation, real keypress, visual QA, signing or notarization.')


if __name__ == '__main__':
    main()
