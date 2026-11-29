"""Private desktop, exact-process probes and scoped HWND messages; no clipboard or global input."""
import ctypes as C
import time
from contextlib import contextmanager
from ctypes import wintypes as W
from pathlib import Path
import os
import subprocess
import sys
import uuid

K = C.WinDLL('kernel32', use_last_error=True)
U = C.WinDLL('user32', use_last_error=True)
P, H, D, B, SIZE = W.LPVOID, W.HANDLE, W.DWORD, W.BOOL, C.c_size_t


def api(lib, name, ret, *types):
    f = getattr(lib, name)
    f.argtypes, f.restype = types, ret
    return f


def need(ok):
    if not ok:
        raise C.WinError(C.get_last_error())
    return ok


close = api(K, 'CloseHandle', B, H)
wait = api(K, 'WaitForSingleObject', D, H, D)


class Startup(C.Structure):
    _fields_ = [('cb', D), ('reserved', W.LPWSTR), ('desktop', W.LPWSTR), ('title', W.LPWSTR),
                *[(k, D) for k in ('x','y','xs','ys','xc','yc','fill','flags')],
                ('show', W.WORD), ('reservedSize', W.WORD), ('reserved2', P), ('stdin', H), ('stdout', H), ('stderr', H)]


class ProcessInfo(C.Structure):
    _fields_ = [('process', H), ('thread', H), ('pid', D), ('tid', D)]


class JobBasic(C.Structure):
    _fields_ = [('processTime', C.c_longlong), ('jobTime', C.c_longlong), ('flags', D), ('wsMin', SIZE),
                ('wsMax', SIZE), ('activeLimit', D), ('affinity', SIZE), ('priority', D), ('scheduling', D)]


class JobLimits(C.Structure):
    _fields_ = [('basic', JobBasic), ('io', C.c_ulonglong * 6), ('memory', SIZE * 4)]


def on_desktop(root, worker_args):
    """Never switch input desktop. Contain the worker AND descendants even on timeout/error."""
    name = 'ssj_qa_' + uuid.uuid4().hex
    desktop = need(api(U, 'CreateDesktopW', H, W.LPCWSTR, P, P, D, D, P)(name, None, None, 0, 0x000F01FF, None))
    pi = ProcessInfo()
    job = None
    try:
        job = need(api(K, 'CreateJobObjectW', H, P, W.LPCWSTR)(None, None))
        limits = JobLimits(); limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        need(api(K, 'SetInformationJobObject', B, H, C.c_int, P, D)(job, 9, C.byref(limits), C.sizeof(limits)))
        start = Startup(); start.cb = C.sizeof(start); start.desktop = name
        args = [sys.executable, '-I', '-S', '-B', *worker_args, '--worker', str(root), name]
        line = C.create_unicode_buffer(subprocess.list2cmdline(args))
        need(api(K, 'CreateProcessW', B, W.LPCWSTR, W.LPWSTR, P, P, B, D, P, W.LPCWSTR, P, P)(
            sys.executable, line, None, None, False, 0x08000004, None, str(root), C.byref(start), C.byref(pi)))
        if not api(K, 'AssignProcessToJobObject', B, H, H)(job, pi.process):
            err = C.get_last_error(); api(K, 'TerminateProcess', B, H, W.UINT)(pi.process, 97); raise C.WinError(err)
        if api(K, 'ResumeThread', D, H)(pi.thread) == 0xFFFFFFFF:
            raise C.WinError(C.get_last_error())
        result = wait(pi.process, 180_000)
        if result == 258:
            raise TimeoutError('isolated test worker timed out')
        if result != 0:
            raise C.WinError(C.get_last_error())
        code = D(); need(api(K, 'GetExitCodeProcess', B, H, C.POINTER(D))(pi.process, C.byref(code)))
        return code.value
    finally:
        if job: close(job)  # only the fresh test job; no image-name kills
        if pi.thread: close(pi.thread)
        if pi.process:
            wait(pi.process, 5000); close(pi.process)
        api(U, 'CloseDesktop', B, H)(desktop)


def verify_desktop(name):
    desk = api(U, 'GetThreadDesktop', H, D)(api(K, 'GetCurrentThreadId', D)())
    buf = C.create_unicode_buffer(128); used = D()
    need(api(U, 'GetUserObjectInformationW', B, H, C.c_int, P, D, C.POINTER(D))(desk, 2, buf, C.sizeof(buf), C.byref(used)))
    if buf.value != name or not name.startswith('ssj_qa_'):
        raise RuntimeError('Not on the freshly created non-input test desktop; refusing to launch hosts')


def free_key():
    ident = 0x4B02           # Ctrl+Alt+Shift+F24; never send it
    if not api(U, 'RegisterHotKey', B, W.HWND, C.c_int, W.UINT, W.UINT)(None, ident, 7, 0x87):
        if C.get_last_error() == 1409: return False
        raise C.WinError(C.get_last_error())
    need(api(U, 'UnregisterHotKey', B, W.HWND, C.c_int)(None, ident)); return True


class ProcEntry(C.Structure):
    _fields_ = [('size', D), ('usage', D), ('pid', D), ('heap', SIZE), ('module', D), ('threads', D), ('ppid', D),
                ('basePri', W.LONG), ('flags', D), ('exe', W.WCHAR * 260)]


def own_child(parent_pid, expected):
    snap = api(K, 'CreateToolhelp32Snapshot', H, D, D)(2, 0)
    if snap == H(-1).value: raise C.WinError(C.get_last_error())
    try:
        e = ProcEntry(); e.size = C.sizeof(e)
        first = api(K, 'Process32FirstW', B, H, P); nxt = api(K, 'Process32NextW', B, H, P)
        ok = first(snap, C.byref(e)); matches = []
        while ok:
            if e.ppid == parent_pid and e.exe.casefold() == expected.name.casefold(): matches.append(e.pid)
            ok = nxt(snap, C.byref(e))
        if len(matches) > 1: raise RuntimeError('multiple direct native helpers')
        if not matches: return None
        pid = matches[0]
        h = need(api(K, 'OpenProcess', H, D, B, D)(0x101000, False, pid))  # QUERY_LIMITED_INFORMATION | SYNCHRONIZE
        try:
            length = D(32768); buf = C.create_unicode_buffer(length.value)
            need(api(K, 'QueryFullProcessImageNameW', B, H, D, W.LPWSTR, C.POINTER(D))(h, 0, buf, C.byref(length)))
            if not os.path.samefile(buf.value, expected): raise RuntimeError('helper was not launched from pnpm-installed artifact')
            return pid, h
        except BaseException:
            close(h); raise
    finally:
        close(snap)


def visible_windows(pid):
    # EnumWindows is limited to this thread's isolated desktop. Never ask for another process's title/class.
    cbtype = C.WINFUNCTYPE(B, W.HWND, C.c_ssize_t)
    owner = api(U, 'GetWindowThreadProcessId', D, W.HWND, C.POINTER(D)); visible = api(U, 'IsWindowVisible', B, W.HWND)
    out = []
    @cbtype
    def each(hwnd, _):
        n = D(); owner(hwnd, C.byref(n))
        if n.value == pid and visible(hwnd):
            title = C.create_unicode_buffer(64)
            api(U, 'GetWindowTextW', C.c_int, W.HWND, W.LPWSTR, C.c_int)(hwnd, title, len(title))
            if title.value == '随手记 · DSH': out.append(hwnd)
        return True
    C.set_last_error(0)
    if not api(U,'EnumWindows',B,cbtype,C.c_ssize_t)(each,0) and C.get_last_error(): raise C.WinError(C.get_last_error())
    return out  # A freshly created desktop may contain no windows yet.


class GuiThreadInfo(C.Structure):
    _fields_=[('size',D),('flags',D),*[(k,W.HWND) for k in ('active','focus','capture','menu','move','caret')],('rect',W.RECT)]


class Editor:
    """Only the packaged process's two visible EDIT controls on the worker's private desktop."""
    def __init__(self, pid, process, root, desktop):
        verify_desktop(desktop)
        self.pid,self.process,self.root,self.desktop=pid,process,root,desktop
        self.tid=self.thread(root)
        self.fields={}
        cls_name=api(U,'GetClassNameW',C.c_int,W.HWND,W.LPWSTR,C.c_int)
        visible=api(U,'IsWindowVisible',B,W.HWND)
        rect=api(U,'GetWindowRect',B,W.HWND,C.POINTER(W.RECT))
        cbtype=C.WINFUNCTYPE(B,W.HWND,C.c_ssize_t)
        children=[]
        @cbtype
        def collect(hwnd,_):
            children.append(hwnd); return True  # No exceptions may escape a ctypes callback.
        api(U,'EnumChildWindows',B,W.HWND,cbtype,C.c_ssize_t)(root,collect,0)
        edits=[]; buttons=[]; labels=set()
        for hwnd in children:
            self.thread(hwnd)
            if not visible(hwnd): continue
            cls=C.create_unicode_buffer(256); need(cls_name(hwnd,cls,len(cls))); kind=cls.value.upper().split('.')
            if 'BUTTON' in kind: buttons.append(hwnd)
            if 'EDIT' in kind:
                bounds=W.RECT(); need(rect(hwnd,C.byref(bounds))); edits.append((bounds.top,hwnd))
            else:
                caption=C.create_unicode_buffer(128); self.send(hwnd,0x000d,len(caption),C.byref(caption)); labels.add(caption.value)
        if not {'原文','备注（可选）','Enter 保存 · Shift+Enter 换行 · Esc 暂存'}<=labels:
            raise AssertionError('Visible field labels or the frozen keyboard hint do not match')
        if len(edits)!=2 or buttons or edits[0][0]==edits[1][0]:
            raise AssertionError(f'Expected two distinct visible editor rows and zero buttons; got {len(edits)} edits / {len(buttons)} buttons')
        # Identify by actual visual row; the saved Markdown and focus checks independently prove the roles.
        self.fields=dict(zip(('raw','thoughts'),(hwnd for _,hwnd in sorted(edits))))

    def thread(self, hwnd):
        n=D(); tid=api(U,'GetWindowThreadProcessId',D,W.HWND,C.POINTER(D))(hwnd,C.byref(n))
        if not tid or n.value!=self.pid or wait(self.process,0)!=258 or (hwnd!=self.root and not api(U,'IsChild',B,W.HWND,W.HWND)(self.root,hwnd)):
            raise RuntimeError('Target no longer belongs to the verified live form and process')
        if getattr(self,'tid',tid)!=tid: raise RuntimeError('Unexpected control thread')
        return tid

    def send(self, hwnd, opcode, word, data):
        self.thread(hwnd)
        msg=api(U,'SendMessageTimeoutW',SIZE,W.HWND,W.UINT,SIZE,P,W.UINT,W.UINT,C.POINTER(SIZE))
        ret=SIZE(); need(msg(hwnd,opcode,word,data,2,1200,C.byref(ret))); return ret.value

    def text(self, name):
        buf=C.create_unicode_buffer(1024); self.send(self.fields[name],0x000d,len(buf),C.byref(buf)); return buf.value

    def append(self, name, text):
        hwnd=self.fields[name]; prior=self.text(name); self.send(hwnd,0x00b1,0x7fffffff,P(0x7fffffff))  # EM_SETSEL → end
        buf=C.create_unicode_buffer(text); self.send(hwnd,0x00c2,1,C.byref(buf))  # EM_REPLACESEL, regular EN_CHANGE
        if self.text(name)!=prior+text: raise AssertionError('Native input did not round-trip: '+name)

    def focus(self):
        self.thread(self.root); info=GuiThreadInfo(); info.size=C.sizeof(info)
        need(api(U,'GetGUIThreadInfo',B,D,C.POINTER(GuiThreadInfo))(self.tid,C.byref(info)))
        return next((key for key,hwnd in self.fields.items() if hwnd==info.focus),None)

    def post_key(self, name, key):
        if key not in ('escape','enter','tab') or self.focus()!=name: raise RuntimeError('Key/focus outside editor contract')
        hwnd=self.fields[name]; self.thread(hwnd)
        vk,scan={'escape':(0x1b,0x01),'enter':(0x0d,0x1c),'tab':(0x09,0x0f)}[key]
        post=api(U,'PostMessageW',B,W.HWND,W.UINT,SIZE,C.c_ssize_t)
        # Post to the *verified control*, not SendMessage/direct WM_CHAR: WinForms must process queued WM_KEYDOWN.
        need(post(hwnd,0x0100,vk,1|(scan<<16))); self.thread(hwnd)
        need(post(hwnd,0x0101,vk,1|(scan<<16)|0xc0000000))

    @contextmanager
    def queue_shift(self, name):
        # NEVER change a global/input-desktop state. Only the two test threads on the same private desktop
        # share a queue; SetKeyboardState writes synchronous state, not the async hardware state.
        verify_desktop(self.desktop); tid=self.thread(self.fields[name]); ours=api(K,'GetCurrentThreadId',D)()
        attach=api(U,'AttachThreadInput',B,D,D,B); need(attach(ours,tid,True))
        kb_type=W.BYTE*256; prior=kb_type(); get=api(U,'GetKeyboardState',B,C.POINTER(W.BYTE)); put=api(U,'SetKeyboardState',B,C.POINTER(W.BYTE))
        try:
            need(get(prior)); keys=kb_type.from_buffer_copy(prior)
            if any(keys[k]&0x80 for k in (0x10,0x11,0x12,0x5b,0x5c)): raise RuntimeError('Test queue already has held modifiers')
            keys[0x10]=keys[0xa0]=0x80  # VK_SHIFT/VK_LSHIFT only in test threads' shared queue
            need(put(keys))
            try: yield
            finally: need(put(prior))
        finally: need(attach(ours,tid,False))

    def shift_enter(self, name):
        hwnd=self.fields[name]; before=self.text(name); self.send(hwnd,0x00b1,0x7fffffff,P(0x7fffffff))
        with self.queue_shift(name):
            self.post_key(name,'enter')
            deadline=time.monotonic()+2.0
            while self.text(name)==before and time.monotonic()<deadline: time.sleep(.015)
            if self.text(name)!=before+'\r\n': raise AssertionError('Shift+Enter did not insert exactly one native CRLF')
