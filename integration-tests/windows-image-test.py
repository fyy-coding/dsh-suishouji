"""Windows image codec and packaged helper tests, no global input, clipboard or DSH profile access.
Run from anywhere: python -I -S -B <path>/windows-image-test.py
"""
import base64, ctypes as C, json, os, queue, shutil, struct, subprocess, sys, tempfile, threading, time, traceback, zlib
from ctypes import wintypes as W
from pathlib import Path
here=Path(__file__).resolve().parent
root=here.parent
sys.path.insert(0,str(here))
import win32_qa as qa


def codec(fake):
    csc=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    src=root/'integrated/native/windows'
    with tempfile.TemporaryDirectory(prefix='ssj_image_codec_') as temp:
        out=Path(temp)/'OwnedFixture.exe'
        args=[str(csc),'/nologo','/platform:x64','/optimize+','/warnaserror+','/codepage:65001','/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll'];sources=[str(src/'CaptureWindow.cs'),str(src/'Raster.cs'),str(here/'windows-image-codec.cs')]
        subprocess.run([*args,'/target:exe','/main:WindowsImageChecks','/out:'+str(out),*sources],check=True);subprocess.run([*args,'/target:winexe','/main:SyntheticCaptureWindow','/out:'+str(fake),*sources],check=True)
        subprocess.run([str(out)],check=True,timeout=50)


def png(w,h,color,noise=False):
    def chunk(t,data):return struct.pack('>I',len(data))+t+data+struct.pack('>I',zlib.crc32(t+data))
    if noise:
        import random
        r=random.Random(763)
        rows=b''.join(b'\x00'+r.randbytes(w*4) for _ in range(h))
    else: rows=(b'\x00'+bytes(color)*w)*h
    return base64.b64encode(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(rows))+chunk(b'IEND',b'')).decode('ascii')


def until(fn):
    end=time.monotonic()+6
    while time.monotonic()<end:
        v=fn()
        if v:return v
        time.sleep(.018)
    raise AssertionError('Timed out: '+str(fn))


class ImageEditor(qa.Editor):
    # Same isolation/exact HWND guards as the packaged integration suite; keep its text-only
    # frozen-label assertion independent from this test's changing image hint.
    def __init__(self,pid,handle,root,desk):
        qa.verify_desktop(desk);self.pid,self.process,self.root,self.desktop=pid,handle,root,desk;self.tid=self.thread(root)
        cb=C.WINFUNCTYPE(qa.B,W.HWND,C.c_ssize_t);self.children=[]
        @cb
        def each(hwnd,_):self.children.append(hwnd);return True
        qa.api(qa.U,'EnumChildWindows',qa.B,W.HWND,cb,C.c_ssize_t)(root,each,0)
        self.fields={};self.labels=set();self.faces=[];edits=[];buttons=[]
        for hwnd in self.children:
            self.thread(hwnd)
            if not qa.api(qa.U,'IsWindowVisible',qa.B,W.HWND)(hwnd):continue
            cls=C.create_unicode_buffer(200);qa.need(qa.api(qa.U,'GetClassNameW',C.c_int,W.HWND,W.LPWSTR,C.c_int)(hwnd,cls,200));rect=W.RECT();qa.need(qa.api(qa.U,'GetWindowRect',qa.B,W.HWND,C.POINTER(W.RECT))(hwnd,C.byref(rect)))
            kind=cls.value.upper().split('.')
            if 'EDIT' in kind:edits.append((rect.top,hwnd))
            elif 'BUTTON' in kind:buttons.append(hwnd)
            else:
                buf=C.create_unicode_buffer(256);self.send(hwnd,13,256,C.byref(buf));self.labels.add(buf.value)
                # PictureBox is the only image-height non-text control; rendering is verified separately in codec checks.
                if rect.bottom-rect.top in range(135,151) and not buf.value:self.faces.append(hwnd)
        assert len(edits)==2 and not buttons,'image editor lost its zero-button layout';self.fields=dict(zip(('raw','thoughts'),[a[1] for a in sorted(edits)]))

    def remove(self,ime=False,repeat=False):
        qa.verify_desktop(self.desktop);hwnd=self.fields[self.focus()];tid=self.thread(hwnd);ours=qa.api(qa.K,'GetCurrentThreadId',qa.D)();attach=qa.api(qa.U,'AttachThreadInput',qa.B,qa.D,qa.D,qa.B);qa.need(attach(ours,tid,True))
        keytype=W.BYTE*256;prior=keytype();get=qa.api(qa.U,'GetKeyboardState',qa.B,C.POINTER(W.BYTE));put=qa.api(qa.U,'SetKeyboardState',qa.B,C.POINTER(W.BYTE));post=qa.api(qa.U,'PostMessageW',qa.B,W.HWND,W.UINT,qa.SIZE,C.c_ssize_t)
        try:
            qa.need(get(prior));keys=keytype.from_buffer_copy(prior)
            for k in (0x10,0x11,0xa0,0xa2):keys[k]=0x80
            qa.need(put(keys))
            try:
                if ime:self.send(hwnd,0x010d,0,None)
                qa.need(post(hwnd,0x0100,8,0x000e0001|(0x40000000 if repeat else 0)));qa.need(post(hwnd,0x0101,8,0xc00e0001));time.sleep(.15)
                if ime:self.send(hwnd,0x010e,0,None)
            finally:qa.need(put(prior))
        finally:qa.need(attach(ours,tid,False))


def ui(desk):
    qa.verify_desktop(desk);exe=root/'integrated/bin/win32-x64/CaptureWindow.exe'
    p=subprocess.Popen([str(exe),'--dsh-managed-v1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL);q=queue.Queue()
    def collect():
        for line in p.stdout:q.put(json.loads(line))
    th=threading.Thread(target=collect,daemon=True);th.start()
    def tx(data):p.stdin.write(json.dumps(data,ensure_ascii=False,separators=(',',':')).encode()+b'\n');p.stdin.flush()
    def rx(t):
        x=q.get(timeout=8);assert x.get('t')==t,(t,x.get('t'));assert t=='open' or 'imagePng' not in x;return x
    def silent():
        try:x=q.get(timeout=.22)
        except queue.Empty:return
        raise AssertionError('Unexpected event: '+str(x.get('t')))
    def editor():return ImageEditor(p.pid,p._handle,until(lambda:qa.visible_windows(p.pid))[0],desk)
    text_hint='Enter 保存 · Shift+Enter 换行 · Esc 暂存';image_hint=text_hint+' · Ctrl+Shift+Backspace 移除图片'
    draft={'id':'img','raw':'','title':'hidden','thoughts':'','tags':'old','source':''};big=png(1050,920,None,True);assert len(big)>4*1024*1024
    try:
        tx({'t':'init','key':'Ctrl+Alt+Shift+F18'});rx('key');assert not qa.visible_windows(p.pid)
        # No capture intent or hotkey is sent by this fixture. Only the generated Host frame drives preview.
        tx({'t':'editor','draft':dict(draft,imagePng=big)});e=until(lambda: editor() if qa.visible_windows(p.pid) else None);until(lambda:e.focus()=='thoughts');assert image_hint in e.labels and e.faces
        # Delay a second open ACK while the old editor remains visible. An old draft projection
        # cannot drop keystrokes: its editors stay disabled for the entire request/response gap.
        e.append('thoughts','fixture');assert rx('patch')['thoughts']=='fixture';draft.update(thoughts='fixture')
        enabled=qa.api(qa.U,'IsWindowEnabled',qa.B,W.HWND);parent=qa.api(qa.U,'GetParent',W.HWND,W.HWND)
        def interactive(hwnd):
            e.thread(hwnd)
            while hwnd:
                if not enabled(hwnd):return False
                if hwnd==e.root:break
                hwnd=parent(hwnd)
            return True
        tx({'t':'intent','action':'manual'});rx('open');assert not interactive(e.fields['raw']) and not interactive(e.fields['thoughts']);tx({'t':'intent','action':'manual'});silent();assert qa.visible_windows(p.pid) and not interactive(e.fields['thoughts'])
        tx({'t':'error','message':'测试主进程繁忙'});until(lambda:interactive(e.fields['thoughts']));until(lambda:e.focus()=='thoughts');assert e.text('thoughts')=='fixture'
        tx({'t':'intent','action':'manual'});rx('open');assert not interactive(e.fields['thoughts']);tx({'t':'editor','draft':dict(draft,imagePng=big)});until(lambda:interactive(e.fields['thoughts']));until(lambda:e.focus()=='thoughts');assert e.text('thoughts')=='fixture'
        e.shift_enter('thoughts');patch=rx('patch');assert patch['thoughts']=='fixture\r\n';e.post_key('thoughts','escape');rx('hide');assert qa.visible_windows(p.pid);tx({'t':'hide'});until(lambda:not qa.visible_windows(p.pid));draft.update(thoughts=patch['thoughts'])
        tx({'t':'editor','draft':dict(draft,imagePng=big),'message':'已恢复手动选择的草稿。'});e=until(lambda:editor() if qa.visible_windows(p.pid) else None);until(lambda:e.focus()=='thoughts');assert e.faces and e.text('thoughts')==draft['thoughts']
        e.post_key('thoughts','enter');saved=rx('save');assert saved['title']=='hidden' and saved['thoughts']==draft['thoughts'];tx({'t':'error','message':'测试保存失败'});until(lambda:e.focus()=='thoughts')
        # Explicit remove sends metadata/text only and does not change UI until Host replies.
        e.remove(repeat=True);silent();e.remove();rm=rx('removeImage');assert rm['id']=='img' and rm['thoughts']==draft['thoughts'];assert editor().faces
        tx({'t':'editor','draft':draft});e=until(lambda:editor() if text_hint in editor().labels else None);assert not e.faces and e.text('thoughts')==draft['thoughts']
        # A corrupt preview or explicit unavailable flag must not emit a silent text-only save.
        for invalid in ({'imagePng':'bad!'},{'imageUnavailable':True}):
            tx({'t':'editor','draft':dict(draft,**invalid)});e=until(lambda:editor() if image_hint in editor().labels else None);assert not e.faces and any('无法预览' in a for a in e.labels)
            until(lambda:e.focus()=='thoughts');e.post_key('thoughts','enter');silent();e.remove(ime=True);silent();e.remove();assert rx('removeImage')['id']==draft['id'];tx({'t':'editor','draft':draft});until(lambda:text_hint in editor().labels)
        # A valid image alone is sufficient; no required caption/remark. Removal was not implicit on Enter.
        tx({'t':'editor','draft':dict(draft,thoughts='',imagePng=png(4,3,(255,0,0,255)))});e=until(lambda:editor() if image_hint in editor().labels else None);until(lambda:e.focus()=='thoughts');e.post_key('thoughts','enter');s=rx('save');assert s['thoughts']==s['raw']=='' and s['id']=='img';tx({'t':'saved','message':'已保存'});until(lambda:not qa.visible_windows(p.pid))
        # Exact ASCII frame length (excluding LF). A 16 MiB message is accepted; 16 MiB+1 is fatal.
        prefix=b'{"t":"intent","action":"manual","unused":"';suffix=b'"}';cap=16*1024*1024
        def boundary(n):p.stdin.write(prefix+b'x'*(n-len(prefix)-len(suffix))+suffix+b'\n');p.stdin.flush()
        boundary(cap);assert rx('open')['origin']=='manual';boundary(cap+1);p.wait(timeout=4);assert p.returncode==0
    finally:
        p.stdin.close();p.wait(timeout=3);p.stdout.close();th.join(timeout=1)
    assert p.returncode==0

def simulated(fake,desk):
    # Only this separate binary accepts fake capture intents; production has NO flag or injection endpoint.
    qa.verify_desktop(desk);assert fake.name=='SyntheticCaptureWindow.exe' and fake.parent.name.startswith('ssj_image_ui_')
    p=subprocess.Popen([str(fake),'--dsh-managed-v1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL);q=queue.Queue()
    th=threading.Thread(target=lambda:[q.put(json.loads(line)) for line in p.stdout],daemon=True);th.start()
    def tx(o):p.stdin.write(json.dumps(o,ensure_ascii=False).encode()+b'\n');p.stdin.flush()
    def rx(t):
        x=q.get(timeout=7);assert x['t']==t,(t,x['t']);return x
    def barrier():tx({'t':'drain'});rx('drained')
    def intent(a='capture'):tx({'t':'intent','action':a})
    def view():return ImageEditor(p.pid,p._handle,until(lambda:qa.visible_windows(p.pid))[0],desk)
    def check_img(o,n):
        assert o['origin']=='clipboard' and o['raw']==o['source']=='';img=base64.b64decode(o['imagePng']);i=8;data=b''
        while i<len(img):
            ln=int.from_bytes(img[i:i+4],'big');kind=img[i+4:i+8]
            if kind==b'IDAT':data+=img[i+8:i+8+ln]
            i+=12+ln
        assert zlib.decompress(data)[1:]==bytes([n,21,31,255]),'not the most recent explicit sample'
    def send_editor(id,frame=None,raw='',thoughts='',message='',**meta):
        d=dict(id=id,raw=raw,thoughts=thoughts,**meta)
        if frame and 'imagePng' in frame:d['imagePng']=frame['imagePng']
        tx({'t':'editor','draft':d,'message':message})
    def button(label):
        root=until(lambda:qa.visible_windows(p.pid))[0];guard=ImageEditor.__new__(ImageEditor);guard.pid,guard.process,guard.root=p.pid,p._handle,root;guard.tid=guard.thread(root);kids=[];cb=C.WINFUNCTYPE(qa.B,W.HWND,C.c_ssize_t)
        @cb
        def each(hwnd,_):kids.append(hwnd);return True
        qa.api(qa.U,'EnumChildWindows',qa.B,W.HWND,cb,C.c_ssize_t)(root,each,0)
        for hwnd in kids:
            guard.thread(hwnd)
            if not qa.api(qa.U,'IsWindowVisible',qa.B,W.HWND)(hwnd):continue
            buf=C.create_unicode_buffer(100);guard.send(hwnd,13,100,C.byref(buf))
            if buf.value==label:guard.send(hwnd,0x00f5,0,None);return
        raise AssertionError('missing button: '+label)
    try:
        tx({'t':'init','key':'Ctrl+Alt+Shift+F17'});rx('key');intent('manual');assert rx('open')['origin']=='manual';send_editor('old',raw='old source',thoughts='prior remark',source='prior URL',title='prior title');barrier();e=view();until(lambda:e.focus()=='thoughts')
        intent();one=rx('open');check_img(one,1);intent();intent();intent('manual');barrier() # #2 superseded by #3; no extra open while waiting
        send_editor('not-visible-B',one,raw='stale');latest=rx('open');check_img(latest,3);assert e.text('raw')=='old source' and not qa.api(qa.U,'IsWindowEnabled',qa.B,W.HWND)(e.fields['raw'])
        send_editor('C',latest,raw='C caption',thoughts='C remark',source='private');barrier();e=view();assert e.faces and e.text('thoughts')=='C remark';until(lambda:e.focus()=='thoughts')
        intent();bad=rx('open');assert bad['origin']=='clipboard' and bad['raw']==bad['source']=='' and 'imagePng' not in bad and '不可读' in bad['message'];send_editor('empty',message=bad['message']);barrier();e=view();until(lambda:e.focus()=='raw');assert not e.faces and e.text('raw')==e.text('thoughts')=='' and bad['message'] in e.labels
        # Build a nonempty native EDIT undo buffer which would cross a draft with equal visible text.
        e.append('thoughts','old');hw=e.fields['thoughts'];e.send(hw,0xb1,0,qa.P(3));s=C.create_unicode_buffer('');e.send(hw,0xc2,1,C.byref(s));assert e.text('thoughts')=='' and e.send(hw,0xc6,0,None) # EM_CANUNDO
        until(lambda:(not q.empty()));assert rx('patch')['id']=='empty';send_editor('fresh');barrier();e=view();assert e.send(e.fields['thoughts'],0xc6,0,None)==0 and e.text('thoughts')==''
        # Synthesize IME only on the isolated native EDIT: capture #5/#6 snapshot at gesture,
        # keep the older draft editable through IME finalization, then emit patch before latest open.
        hw=e.fields['raw'];until(lambda:e.focus()=='raw');e.send(hw,0x010d,0,None);intent();intent();barrier();e.post_key('raw','enter');time.sleep(.06);e.append('raw','定稿');e.send(hw,0x010e,0,None)
        m=rx('patch');assert m['raw'].endswith('定稿') and m['id']=='fresh' and m['source']=='' and m['title']=='';latest=rx('open');check_img(latest,6);send_editor('IME-new',latest);barrier();e=view();assert e.text('raw')==e.text('thoughts')==''
        # After saved ACK there is no active write: #7 must work during the brief success banner.
        until(lambda:e.focus()=='thoughts');e.post_key('thoughts','enter');assert rx('save')['id']=='IME-new';tx({'t':'saved','message':'已保存'});intent();check_img(rx('open'),7)
        # Navigation back from settings & batch is neither capture nor /manual; no image samples used.
        for page in ('settings','batch'):
            tx({'t':page,'cfg':{'vault':'','inbox':'','hotkey':'Ctrl+Alt+N'}});barrier();button('返回摘录');assert rx('open')['origin']=='return';send_editor('back');barrier()
        # If hidden during composition the pending #8 must not re-open. Next explicit #9 is new.
        e=view();until(lambda:e.focus()=='raw');e.send(e.fields['raw'],0x010d,0,None);intent();barrier();tx({'t':'hide'});barrier();assert not qa.visible_windows(p.pid);intent();ninth=rx('open');check_img(ninth,9);intent();barrier();send_editor('confirmed-nine',ninth,thoughts='已确认');check_img(rx('open'),10);tx({'t':'error','message':'新摘录未能暂存'});barrier();e=view();assert e.faces and e.text('thoughts')=='已确认' and '新摘录未能暂存' in e.labels;until(lambda:e.focus()=='thoughts');e.post_key('thoughts','enter');assert rx('save')['id']=='confirmed-nine'
    finally:
        p.stdin.close();p.wait(timeout=4);p.stdout.close();th.join(timeout=1)
    assert p.returncode==0

if __name__=='__main__':
    if '--worker' in sys.argv:
        log=Path(sys.argv[sys.argv.index('--worker')-1])
        try:ui(sys.argv[-1]);simulated(log.parent/'SyntheticCaptureWindow.exe',sys.argv[-1]);log.write_text('PASS synthetic clipboard open/new-ID reset, clear-undo, deferred IME, delayed ACK latest snapshot, success-banner recapture, return; private desktop: >4 MiB image frame/preview, notes focus and restore, Shift+Enter, Escape+ACK, image-only Enter, removal+ACK, invalid/missing-image save guard, IME/repeat, delayed open ACK and error recovery, exact 16 MiB frame cap; no clipboard/profile',encoding='utf-8')
        except BaseException:log.write_text(traceback.format_exc(),encoding='utf-8');raise
    else:
        with tempfile.TemporaryDirectory(prefix='ssj_image_ui_') as tmp:
            codec(Path(tmp)/'SyntheticCaptureWindow.exe');log=Path(tmp)/'result';code=qa.on_desktop(root,[str(Path(__file__).resolve()),str(log)]);print(log.read_text(encoding='utf-8') if log.exists() else 'No UI result');raise SystemExit(code)
