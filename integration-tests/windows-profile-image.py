"""PNG ingress / recovery / rendered pixels / real save on an isolated installed DSH profile."""
import base64
import hashlib
import struct
import zlib

A=((217,23,171),(17,189,79)); B=((239,193,31),(35,79,227))


def require(ok, message):
    if not ok: raise AssertionError(message)


def fixture(colors):
    # Independently encode a deterministic, opaque 32x16 PNG with two solid swatches.
    def chunk(k,v): return struct.pack('>I',len(v))+k+v+struct.pack('>I',zlib.crc32(k+v))
    row=b'\x00'+bytes(colors[0])*16+bytes(colors[1])*16
    return (b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',32,16,8,2,0,0,0))+
            chunk(b'IDAT',zlib.compress(row*16))+chunk(b'IEND',b''))


def image_editor(win,pid,process,root,desktop,until,colors):
    # As in win32_qa.Editor, bind only to verified controls of our child process. The image has its own hint.
    C,W,U=win.C,win.W,win.U
    win.verify_desktop(desktop)
    view=win.Editor.__new__(win.Editor); view.pid,view.process,view.root,view.desktop=pid,process,root,desktop
    view.tid=view.thread(root)
    cbtype=C.WINFUNCTYPE(win.B,W.HWND,C.c_ssize_t); children=[]
    @cbtype
    def collect(hwnd,_): children.append(hwnd); return True
    win.api(U,'EnumChildWindows',win.B,W.HWND,cbtype,C.c_ssize_t)(root,collect,0)
    clsname=win.api(U,'GetClassNameW',C.c_int,W.HWND,W.LPWSTR,C.c_int)
    visible=win.api(U,'IsWindowVisible',win.B,W.HWND); rect=win.api(U,'GetWindowRect',win.B,W.HWND,C.POINTER(W.RECT))
    edits=[]; labels=set(); surfaces=[]
    for hwnd in children:
        view.thread(hwnd)
        if not visible(hwnd): continue
        cls=C.create_unicode_buffer(256); win.need(clsname(hwnd,cls,len(cls))); kinds=cls.value.upper().split('.')
        require('BUTTON' not in kinds,'unexpected visible button during image capture')
        if 'EDIT' in kinds:
            bounds=W.RECT(); win.need(rect(hwnd,C.byref(bounds))); edits.append((bounds.top,hwnd)); continue
        text=C.create_unicode_buffer(180); view.send(hwnd,0x000d,len(text),C.byref(text)); labels.add(text.value)
        if not text.value: surfaces.append(hwnd)
    require(len(edits)==2 and edits[0][0]!=edits[1][0],'raw and remark must both remain editable')
    view.fields=dict(zip(('raw','thoughts'),(hwnd for _,hwnd in sorted(edits))))
    require({'原文','备注（可选）'}<=labels and any('Enter 保存' in s and 'Ctrl+Shift+Backspace' in s and '移除图片' in s for s in labels),'missing image editor labels/keys')
    until('visible PictureBox painted with both exact expected PNG swatches',lambda:any(has_swatches(win,view,h,colors) for h in surfaces),5)
    other=B if colors==A else A
    require(not any(has_swatches(win,view,h,other) for h in surfaces),'stale image pixels from another draft remained visible')
    until('remark focus for image draft',lambda:view.focus()=='thoughts',4)
    return view


def has_swatches(win,view,hwnd,colors):
    # Paint only this verified fixture-owned HWND into a fresh off-screen DIB. No screenshot, GetDC,
    # screen copy/BitBlt, WM_PRINT of desktop, user-window enumeration, or clipboard access.
    C,W=win.C,win.W; G=C.WinDLL('gdi32',use_last_error=True); H=win.H; P=win.P
    view.thread(hwnd); bounds=W.RECT(); win.need(win.api(win.U,'GetClientRect',win.B,W.HWND,C.POINTER(W.RECT))(hwnd,C.byref(bounds)))
    w,h=bounds.right,bounds.bottom
    if w<8 or h<8 or w*h>2000000: return False
    class Header(C.Structure):
        _fields_=[('size',W.DWORD),('w',W.LONG),('h',W.LONG),('planes',W.WORD),('bpp',W.WORD),('compression',W.DWORD),('bytes',W.DWORD),('x',W.LONG),('y',W.LONG),('colors',W.DWORD),('important',W.DWORD)]
    hdr=Header(C.sizeof(Header),w,-h,1,32,0,w*h*4,0,0,0,0); bits=P(); bitmap=None; old=None
    dc=win.need(win.api(G,'CreateCompatibleDC',H,H)(None))
    select=win.api(G,'SelectObject',H,H,H)
    try:
        bitmap=win.need(win.api(G,'CreateDIBSection',H,H,P,W.UINT,C.POINTER(P),H,W.DWORD)(dc,C.byref(hdr),0,C.byref(bits),None,0))
        old=win.need(select(dc,bitmap)); view.thread(hwnd)
        # A raw WM_PRINTCLIENT cannot marshal an HDC across processes. PrintWindow asks this HWND's
        # owner to paint its client into our memory DC; never pass a root desktop or another app's HWND.
        if not win.api(win.U,'PrintWindow',win.B,W.HWND,H,W.UINT)(hwnd,dc,1): return False  # PW_CLIENTONLY
        win.need(win.api(G,'GdiFlush',win.B)())
        # Channel order for an uncompressed 32-bit BI_RGB DIB is BGRx, not RGBA. Alpha may be undefined.
        row=C.string_at(bits.value+(h//2)*w*4,w*4); samples=[row[i:i+3] for i in range(0,len(row),4)]
        return all(samples.count(bytes(rgb[::-1]))>=3 for rgb in colors)
    finally:
        if old: select(dc,old)
        if bitmap: win.api(G,'DeleteObject',win.B,H)(bitmap)
        win.api(G,'DeleteDC',win.B,H)(dc)


def finish(host,win,pid,process,desk,inbox,until,saved_note):
    root=inbox.parent; ids=set()
    def files(ext): return set(root.rglob('*.'+ext))
    def visible():
        hwnds=until('unique owned editor',lambda:win.visible_windows(pid)); require(len(hwnds)==1,'ambiguous editor'); return hwnds[0]
    def view(colors): return image_editor(win,pid,process,visible(),desk,until,colors)
    def hidden(): until('native editor hidden',lambda:not win.visible_windows(pid),5)
    def capture(kind):
        identity=host.action('fixture '+kind+' '+str(pid))['id']
        require(identity not in ids,'explicit capture reused a previous identity'); ids.add(identity); return identity
    def save(editor,note_id,colors,remark):
        before=files('md'); prior=files('png'); editor.post_key('thoughts','enter'); hidden()
        md,body=saved_note(inbox,before,files('md'),expected_id=note_id)
        expected=fixture(colors); digest=hashlib.sha256(expected).hexdigest()
        dest=inbox/'_attachments'/(note_id+'-'+digest+'.png')
        require(md.parent==inbox and dest not in prior and files('png')==prior|{dest} and dest.read_bytes()==expected,'wrong ID, duplicate attachment, or PNG bytes differ')
        embed='![图片摘录](./_attachments/'+dest.name+')'; end='<!-- ssj-capture-end -->'
        require(body.count('![图片摘录]')==body.count(embed)==1 and body.index(end)<body.index(embed),'wrong/duplicate/misplaced image embed')
        if remark: require('```text\n备注：'+remark+'\n```\n' in body,'saved remark missing or changed')
        else: require('备注：' not in body,'fresh capture B inherited an old remark')
        require('data:image' not in body and base64.b64encode(expected).decode() not in body,'image data leaked into Markdown')
        return md,dest
    initial=files('md'); require(len(initial)==2 and not files('png'),'unexpected output before image test')
    aid=capture('A'); editor=view(A); remark='保留在 A 的备注 '+aid
    require(editor.text('raw')==editor.text('thoughts')=='','A contained preexisting text'); editor.append('thoughts',remark)
    editor.post_key('thoughts','escape'); hidden()
    require('未保存草稿：有' in host.action('status')['text'],'Esc failed to suspend A')
    for kind in ('empty','unreadable'):
        capture(kind); editor=win.Editor(pid,process,visible(),desk)  # requires text-only hint, no image controls
        until('focus raw on blank capture',lambda:editor.focus()=='raw',4)
        require(editor.text('raw')==editor.text('thoughts')=='','blank capture reused suspended content')
        editor.post_key('raw','escape'); hidden()
    require(initial==files('md') and not files('png'),'Esc or an empty/error receipt published files')
    print('PASS suspended PNG A + remark; explicit empty and unreadable receipts each showed a fresh blank text editor, no publication')
    bid=capture('B'); editor=view(B); require(editor.text('raw')==editor.text('thoughts')=='','new B inherited A fields')
    md_b,png_b=save(editor,bid,B,''); original_b=md_b.read_bytes()
    require('未保存草稿：有' in host.action('status')['text'],'saving B destroyed the suspended A')
    print('PASS explicit PNG B receives distinct ID and shows only B pixels, blank remark; one Enter saves only its own exact PNG and embed')
    host.action('manual'); editor=view(A)
    require(editor.text('raw')=='' and editor.text('thoughts')==remark,'manual failed to restore original A and remark')
    md_a,png_a=save(editor,aid,A,remark)
    require(md_b!=md_a and png_b!=png_a and md_b.read_bytes()==original_b and png_b.read_bytes()==fixture(B),'saving A mutated or merged B')
    require('未保存草稿：无' in host.action('status')['text'],'finished image drafts were retained')
    print('PASS /manual restored exact A pixels + remark; one Enter saved distinct original A ID, exact A bytes/relative embed without mutating B')
