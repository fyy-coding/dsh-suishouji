// DSH-owned Windows UI. All durable state, Markdown IO and model calls belong to the host.
// Compile against the Windows .NET Framework (no NuGet packages, Electron, or SDK runtime).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Suishouji.Native {
internal static class Win {
    [DllImport("kernel32.dll")] internal static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll")] internal static extern uint GetFileType(IntPtr handle);
    [DllImport("user32.dll")] internal static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("imm32.dll")] static extern IntPtr ImmGetContext(IntPtr hwnd);
    [DllImport("imm32.dll")] static extern bool ImmReleaseContext(IntPtr hwnd, IntPtr ctx);
    [DllImport("imm32.dll")] static extern int ImmGetCompositionStringW(IntPtr ctx, uint index, IntPtr buffer, uint length);
    internal static bool Composing(Control field) {
        if (field==null || !field.Focused) return false;
        IntPtr hwnd=field.Handle, ctx=ImmGetContext(hwnd); if(ctx==IntPtr.Zero) return false;
        try {return ImmGetCompositionStringW(ctx,8,IntPtr.Zero,0)>0;} finally {ImmReleaseContext(hwnd,ctx);}
    }
    [DllImport("user32.dll", SetLastError=true)] internal static extern bool RegisterHotKey(IntPtr hwnd, int id, uint mods, uint key);
    [DllImport("user32.dll")] internal static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormat(string format);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr data);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr data);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr data);
    internal static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

    [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint previous);
    // origin is the request kind, not the availability of a payload. Only an explicit manual
    // request may ask the Host to restore a previous draft. Empty/bad captures start fresh.
    internal static Map ManualOpen(){return Wire.Obj("t","open","origin","manual","raw","","source","","message","");}
    internal static Map ReturnOpen(){return Wire.Obj("t","open","origin","return","raw","","source","","message","");}
    static Map EmptyCapture(string msg){return Wire.Obj("t","open","origin","clipboard","raw","","source","","message",msg);}
    internal static Map SafeCapture(Func<Map> capture){try{return capture();}catch(Exception ex){return EmptyCapture(ex is InvalidOperationException && !String.IsNullOrEmpty(ex.Message)?ex.Message:"无法读取或解码剪贴板内容；未导入，可重试或手动输入。");}}
    // Exactly one open/close transaction on explicit capture only. Copy bytes/pixels while valid;
    // compression, pipe writes, host draft selection and any activation happen strictly afterwards.
    internal static Map ReadCapture(){Raster.Input image=null;string raw="",source="";
        if(!OpenClipboard(IntPtr.Zero))throw new InvalidOperationException("剪贴板正在使用中；请重试或手动输入。");
        try{ReadOpened(RegisterClipboardFormat("PNG"),RegisterClipboardFormat("image/png"),RegisterClipboardFormat("HTML Format"),IsClipboardFormatAvailable,GetClipboardData,EnumClipboardFormats,out image,out raw,out source);}
        finally{CloseClipboard();}using(image)return CaptureFrame(image,raw,source);
    }
    internal static Map CaptureFrame(Raster.Input image,string raw,string source){
        if(image!=null)return Wire.Obj("t","open","origin","clipboard","raw","","source","","imagePng",image.AsBase64());
        if(Win.Utf8.GetByteCount(raw)+Win.Utf8.GetByteCount(source)>Limits.Raw)throw new InvalidOperationException("剪贴板文字超过 512 KiB；请手动分段记录。");
        if(raw.Length==0)return EmptyCapture("剪贴板没有图片或文字，可直接输入或粘贴文字。");
        return Wire.Obj("t","open","origin","clipboard","raw",raw,"source",source,"message","");
    }
    internal static void ReadOpened(uint png,uint mime,uint html,Func<uint,bool> available,Func<uint,IntPtr> get,Func<uint,uint> next,out Raster.Input image,out string raw,out string source){
            raw="";source="";image=Raster.Snapshot(png,mime,available,get,next);if(image!=null)return;
            const uint unicode = 13;
            if (!available(unicode)) return;
            IntPtr data = get(unicode), p = GlobalLock(data);
            if (p == IntPtr.Zero) throw new InvalidOperationException("无法读取剪贴板文字；请手动输入。");
            try {
                ulong units = GlobalSize(data).ToUInt64()/2;
                int count = (int)Math.Min(units, (ulong)Limits.Raw + 1);
                string text = Marshal.PtrToStringUni(p, count) ?? "";
                int zero = text.IndexOf('\0');
                if (zero >= 0) text = text.Substring(0, zero);
                if (text.Length > Limits.Raw) throw new InvalidOperationException("摘录过长；请手动分段记录。");
                raw = text;
            } finally { GlobalUnlock(data); }
            if (raw.Length == 0) return;
            if (html == 0 || !available(html)) return;
            data = get(html); p = GlobalLock(data);
            if (p == IntPtr.Zero) return;
            try {
                byte[] bytes = new byte[(int)Math.Min(8192UL, GlobalSize(data).ToUInt64())];
                Marshal.Copy(p, bytes, 0, bytes.Length);
                string head = Encoding.UTF8.GetString(bytes).Split('<', '\0')[0];
                if (!Regex.IsMatch(head, @"\AVersion:\s*\d", RegexOptions.IgnoreCase)) return;
                Match m = Regex.Match(head, @"^SourceURL:[ \t]*(https?://[^\s<>\x00-\x1F]+)[ \t]*\r?$", RegexOptions.IgnoreCase | RegexOptions.Multiline);
                Uri uri;
                if (m.Success && m.Groups[1].Length <= Limits.Source && Uri.TryCreate(m.Groups[1].Value, UriKind.Absolute, out uri) && !String.IsNullOrEmpty(uri.Host)) source = m.Groups[1].Value;
            } finally { GlobalUnlock(data); }
    }
}

// Separate, stable message-only HWND: hiding/recreating a form never loses the actual registration.
internal sealed class Hotkeys : NativeWindow, IDisposable {
    readonly Action fire;
    int active, trial;
    uint modifiers, vk, trialMods, trialVk;
    internal Hotkeys(Action handler) {
        fire = handler;
        CreateParams cp = new CreateParams(); cp.Parent = new IntPtr(-3); // HWND_MESSAGE
        CreateHandle(cp);
    }
    static void Parse(string text, out uint mods, out uint key) {
        const string err = "快捷键需要修饰键和字母、数字、Space 或 F1–F24，例如 Ctrl+Alt+N。";
        string[] parts = text.Split('+'); mods = 0; key = 0;
        if (parts.Length < 2) throw new ArgumentException(err);
        for (int i=0; i<parts.Length-1; ++i) {
            uint m;
            switch (parts[i].Trim().ToLowerInvariant()) {
                case "ctrl": case "control": m=2; break;
                case "alt": case "option": m=1; break;
                case "shift": m=4; break;
                case "win": case "windows": case "super": case "meta": m=8; break;
                default: throw new ArgumentException(err);
            }
            if ((mods & m) != 0) throw new ArgumentException(err); mods |= m;
        }
        string k = parts[parts.Length-1].Trim().ToUpperInvariant(); int n;
        if (k.Length == 1 && ((k[0] >= 'A' && k[0] <= 'Z') || (k[0] >= '0' && k[0] <= '9'))) key=k[0];
        else if (k=="SPACE") key=0x20;
        else if (Regex.IsMatch(k,@"^F(?:[1-9]|1[0-9]|2[0-4])$") && Int32.TryParse(k.Substring(1), out n)) key=(uint)(0x70+n-1);
        else throw new ArgumentException(err);
    }
    internal void Stage(string text) {
        uint m,k; Parse(text, out m, out k);
        if (trial!=0 && trialMods==m && trialVk==k) return;
        Rollback();
        if (active!=0 && modifiers==m && vk==k) return;
        int next=active==1?2:1;
        if (!Win.RegisterHotKey(Handle,next,m|0x4000,k)) throw new InvalidOperationException("快捷键已被占用或由系统保留，请更换组合。");
        trial=next; trialMods=m; trialVk=k;
    }
    internal void Commit() {
        if (trial==0) return;
        if (active!=0) Win.UnregisterHotKey(Handle,active);
        active=trial; modifiers=trialMods; vk=trialVk; trial=0;
    }
    internal void Rollback() { if(trial!=0){Win.UnregisterHotKey(Handle,trial);trial=0;} }
    protected override void WndProc(ref Message m) {
        if (m.Msg==0x0312 && active!=0 && m.WParam.ToInt32()==active) {fire(); return;}
        base.WndProc(ref m);
    }
    public void Dispose(){ Rollback(); if(active!=0){Win.UnregisterHotKey(Handle,active);active=0;} DestroyHandle(); }
}

internal static class Limits {
    internal const int Raw=512*1024, Source=8192, Frame=16*1024*1024;
}
internal static class Wire {
    internal static Map Obj(params object[] pairs){Map m=new Map(); for(int i=0;i<pairs.Length;i+=2) m.Add((string)pairs[i],pairs[i+1]); return m;}
    internal static string Str(Map m,string k){object v; return m!=null && m.TryGetValue(k,out v)?v as string??"":"";}
    internal static Map Child(Map m,string k){object v; return m!=null && m.TryGetValue(k,out v)?v as Map:null;}
    internal static IEnumerable Items(Map m,string k){object v; return m!=null && m.TryGetValue(k,out v) && !(v is string)?v as IEnumerable??new object[0]:new object[0];}
    internal static bool Flag(Map m,string k){object v;return m.TryGetValue(k,out v)&&v is bool&&(bool)v;}
    internal static JavaScriptSerializer Codec(){return new JavaScriptSerializer {MaxJsonLength=Limits.Frame,RecursionLimit=20};}
}

internal static class Program {
    [STAThread] static int Main(string[] args){return Run(args,Win.ReadCapture);}
    internal static int Run(string[] args,Func<Map> readClipboard) {
        // The helper has NO standalone mode. In particular double click, tty, or file redirection
        // cannot become a background hotkey application. First protocol frame still must be init.
        if(args.Length!=1 || args[0]!="--dsh-managed-v1" || Win.GetFileType(Win.GetStdHandle(-10))!=3 || Win.GetFileType(Win.GetStdHandle(-11))!=3) return 0;
        try {
            Win.SetProcessDPIAware(); Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            using(StreamReader input=new StreamReader(Console.OpenStandardInput(),Win.Utf8,false,4096))
            using(StreamWriter output=new StreamWriter(Console.OpenStandardOutput(),Win.Utf8,4096))
            using(View ui=new View(output,readClipboard)) {
                output.NewLine="\n"; output.AutoFlush=true; IntPtr window=ui.Handle;
                Thread reader=new Thread((ThreadStart)delegate {Pump(input,ui);}); reader.Name="DSH control pipe";reader.IsBackground=true;reader.Start();
                Application.Run();
            }
            return 0;
        } catch {return 1;} // Never show a runtime dialog or log private payloads.
    }
    // Do not queue an unbounded string or wait on the GUI to notice EOF. Even a busy embedded
    // Win32 picker or delayed clipboard owner cannot keep the helper alive after its Host leaves.
    static void Pump(TextReader input,View ui){
        try {
            JavaScriptSerializer codec=Wire.Codec(); StringBuilder line=new StringBuilder(); char[] buffer=new char[4096]; int n;
            while((n=input.Read(buffer,0,buffer.Length))!=0){
                for(int i=0;i<n;i++){
                    if(buffer[i]!='\n'){if(line.Length>=Limits.Frame) return; line.Append(buffer[i]); continue;}
                    string json=line.ToString();line.Length=0;if(Win.Utf8.GetByteCount(json)>Limits.Frame)return;
                    Map m=codec.DeserializeObject(json) as Map;
                    if(m==null || Wire.Str(m,"t")=="quit") return;
                    ui.BeginInvoke((MethodInvoker)delegate {if(!ui.Stopping) ui.Dispatch(m);});
                }
            }
        } catch { /* broken/invalid input is equivalent to losing our parent */ }
        finally {
            ui.Stopping=true;
            try {ui.BeginInvoke((MethodInvoker)ui.Shutdown);} catch {}
            // A live-process exit releases all HWNDs and system hotkeys, even inside a modal native call.
            Thread.Sleep(180); Environment.Exit(0); // background watchdog; normal process exit wins
        }
    }
}

// Native automation (and some accessibility clients) use WM_SETTEXT. Multiline Win32
// EDIT does not emit EN_CHANGE for that message. Ensure it follows the ordinary edit path.
internal sealed class InputBox : TextBox {
    int revision; bool composing, candidates;
    internal bool ImeBusy{get{return Focused && (composing || candidates || Win.Composing(this));}}
    internal Action Submit, Later; internal Func<bool> HasImage; internal Action Remove;
    protected override void OnTextChanged(EventArgs e){revision++;base.OnTextChanged(e);}
    // Before TranslateMessage can turn Return into WM_CHAR. Only our two editor
    // controls have these callbacks; shortcuts neither hook the desktop nor affect other views.
    public override bool PreProcessMessage(ref Message m){
        if(m.Msg==0x0100 && Submit!=null){
            Keys k=(Keys)m.WParam.ToInt32();
            if(k==Keys.Back && ModifierKeys==(Keys.Control|Keys.Shift) && HasImage()){
                if(composing || candidates || Win.Composing(this))return false;
                if((m.LParam.ToInt64() & (1L<<30))==0)Remove();return true;
            }
            if(k==Keys.Return || k==Keys.Escape){
                if(composing || candidates || Win.Composing(this))return false; // let the IME commit/cancel
                if(ModifierKeys==Keys.None){
                    if((m.LParam.ToInt64() & (1L<<30))==0){if(k==Keys.Return)Submit();else Later();}
                    return true; // swallow autorepeat, even after a quick error/reopen
                }
                // Shift+Return and paste stay entirely in the native multiline EDIT.
            }
        }
        return base.PreProcessMessage(ref m);
    }
    protected override void WndProc(ref Message m){
        switch(m.Msg){
            case 0x010D: composing=true;break;  // WM_IME_STARTCOMPOSITION
            case 0x010E: composing=false;break; // WM_IME_ENDCOMPOSITION
            case 0x0282: // WM_IME_NOTIFY: candidates may remain open without a composition string
                if(m.WParam.ToInt32()==5)candidates=true;
                else if(m.WParam.ToInt32()==4)candidates=false;break;
            case 0x0008: composing=false;candidates=false;break; // WM_KILLFOCUS
        }
        int before=revision; base.WndProc(ref m);
        if(m.Msg==0x000C && revision==before)OnTextChanged(EventArgs.Empty);
    }
}

internal sealed class Row {
    internal string Id,Text,Preview; internal bool Good;
    public override string ToString(){return Text;}
}

internal sealed class View : Form {
    internal volatile bool Stopping;
    bool shutdownDone;
    readonly StreamWriter output; readonly JavaScriptSerializer codec=Wire.Codec();
    readonly string[] names={"raw","title","thoughts","tags","source"};
    readonly Dictionary<string,TextBox> fields=new Dictionary<string,TextBox>();
    readonly Dictionary<string,string> exact=new Dictionary<string,string>(), lastShown=new Dictionary<string,string>();
    readonly Dictionary<string,int[]> offsets=new Dictionary<string,int[]>();
    readonly System.Windows.Forms.Timer patchTimer=new System.Windows.Forms.Timer(), successTimer=new System.Windows.Forms.Timer(), imeOpenTimer=new System.Windows.Forms.Timer();
    Map deferredOpen,latestCapture,lastAcknowledgedEditor;string deferredId;bool awaitingOpen;
    readonly Func<Map> readClipboard;
    readonly Hotkeys keys;
    string page="", id=""; IntPtr previous;
    bool initialized, painting, changed, inFlight, running, reported, batchPainting, modal, tooLarge;
    const string TextHint="Enter 保存 · Shift+Enter 换行 · Esc 暂存", ImageHint=" · Ctrl+Shift+Backspace 移除图片";
    const string BrokenImage="草稿图片无法预览。请修复图片，或先移除图片再保存。";
    bool hasImage,imageBroken; PictureBox imagePreview; Label hint;
    Label banner,heading,batchStatus; FlowLayoutPanel navigation; TextBox lastField;
    Panel pages;
    TableLayoutPanel editor,prefs,batch;
    Button generate,publish,stop,refresh;
    CheckedListBox list,results;
    TextBox vault,inbox,hotkey,preview;
    HashSet<string> knownResults=new HashSet<string>();
    internal View(StreamWriter writer,Func<Map> readClipboard) {
        this.readClipboard=readClipboard;output=writer; Text="随手记 · DSH"; Name="CaptureWindow"; AccessibleName="随手记";
        AutoScaleMode=AutoScaleMode.Font; Font=new Font("Microsoft YaHei UI",9F); StartPosition=FormStartPosition.CenterScreen;
        ShowInTaskbar=false; ShowIcon=false; MaximizeBox=false; MinimizeBox=false; KeyPreview=true;
        BackColor=SystemColors.Window; MinimumSize=new Size(420,235); ClientSize=new Size(510,265);
        Build(); patchTimer.Interval=100; patchTimer.Tick+=delegate{Flush();};
        successTimer.Interval=650; successTimer.Tick+=delegate{successTimer.Stop();Unlock();HideReturn();};
        imeOpenTimer.Interval=60;imeOpenTimer.Tick+=delegate{CompleteImeOpen();};
        keys=new Hotkeys(delegate{Open(true);});
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(!Stopping && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;RequestHide();}};
    }
    static Label LabelFor(string text){return new Label{Text=text,AutoSize=true,MaximumSize=new Size(1100,0),Margin=new Padding(2,4,4,4),Anchor=AnchorStyles.Left};}
    static TableLayoutPanel Stack(){TableLayoutPanel t=new TableLayoutPanel{ColumnCount=1,RowCount=0,Dock=DockStyle.Fill,Margin=Padding.Empty,Padding=Padding.Empty};t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));return t;}
    static void Add(TableLayoutPanel t,Control c,bool fill=false){int i=t.RowCount++; t.RowStyles.Add(new RowStyle(fill?SizeType.Percent:SizeType.AutoSize,fill?100:0));t.Controls.Add(c,0,i);}
    static FlowLayoutPanel Line(){return new FlowLayoutPanel{AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,Dock=DockStyle.Fill,WrapContents=true,Padding=Padding.Empty,Margin=Padding.Empty};}
    static Button Btn(string name,string label,Action click){Button b=new Button{Name=name,AccessibleName=name,Text=label,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,MinimumSize=new Size(58,28),UseVisualStyleBackColor=true,Margin=new Padding(2,3,5,3)};b.Click+=delegate{click();};return b;}
    static TextBox Box(string name,bool multi){return new InputBox{Name=name,AccessibleName=name,Dock=DockStyle.Fill,Multiline=multi,AcceptsReturn=multi,ScrollBars=multi?ScrollBars.Vertical:ScrollBars.None,MaxLength=Int32.MaxValue,Margin=new Padding(2,1,2,3)};}
    static string Display(string s){return Regex.Replace(s,@"\r\n|\r|\n","\r\n");}
    static TableLayoutPanel Grid(){TableLayoutPanel t=new TableLayoutPanel{Dock=DockStyle.Fill,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,ColumnCount=2,Margin=Padding.Empty};t.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize)); t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));return t;}
    static void Pair(TableLayoutPanel t,string label,Control c){int r=t.RowCount++;t.RowStyles.Add(new RowStyle(SizeType.AutoSize));t.Controls.Add(LabelFor(label),0,r);t.Controls.Add(c,1,r);}
    static int StepForward(string s,int i){return (s[i]=='\r' && i+1<s.Length && s[i+1]=='\n')?2:1;}
    static bool SplitsNewline(string s,int i){return i>0 && i<s.Length && s[i-1]=='\r' && s[i]=='\n';}
    // Native EDIT displays imported CR, LF and CRLF as CRLF. Apply a display edit to
    // the exact wire string, instead of silently normalizing the rest of a pasted excerpt.
    static int[] Project(string original,string shown){
        if(original==shown)return null;
        int[] p=new int[shown.Length+1];int o=0,v=0;
        while(v<shown.Length){int count=StepForward(shown,v),before=o;if(o<original.Length)o+=StepForward(original,o);
            for(int i=1;i<count;i++)p[v+i]=before;v+=count;p[v]=o;}return p;
    }
    string MergeEdit(string key,string original,string shown,string now){
        int[] old=offsets[key];if(old==null)return now;
        int a=0,x=shown.Length,y=now.Length;
        while(a<x && a<y && shown[a]==now[a])a++;
        if(SplitsNewline(shown,a)||SplitsNewline(now,a))a--;
        while(x>a && y>a && shown[x-1]==now[y-1]){x--;y--;}
        if(SplitsNewline(shown,x)||SplitsNewline(now,y)){x++;y++;}
        int first=old[a],end=old[x],n=y-a,shift=first+n-end;
        string next=original.Substring(0,first)+now.Substring(a,n)+original.Substring(end);
        if(next==now)offsets[key]=null;
        else {int[] p=new int[now.Length+1];Array.Copy(old,p,a+1);
            for(int i=1;i<=n;i++)p[a+i]=first+i;
            for(int i=1;i<=shown.Length-x;i++)p[y+i]=old[x+i]+shift;offsets[key]=p;}
        return next;
    }
    TextBox Field(string name){
        InputBox b=(InputBox)Box(name,true);b.Submit=Save;b.Later=RequestHide;b.HasImage=delegate{return hasImage;};b.Remove=RemoveImage;b.Enter+=delegate{lastField=b;};
        fields[name]=b;lastShown[name]=exact[name]="";
        b.TextChanged+=delegate{if(painting||id=="")return;string now=b.Text,was=lastShown[name];if(now==was)return;
            exact[name]=MergeEdit(name,exact[name],was,now);lastShown[name]=now;changed=true;patchTimer.Stop();patchTimer.Start();};return b;
    }
    void Build(){
        TableLayoutPanel root=Stack(); root.Padding=new Padding(15,9,15,12);Controls.Add(root);
        navigation=Line();heading=LabelFor("随手记");heading.Font=new Font(Font,FontStyle.Bold);heading.Margin=new Padding(2,7,14,0);
        navigation.Controls.AddRange(new Control[]{heading,Btn("settings","设置",delegate{Navigate("settings");}),Btn("batch","批量整理",delegate{Navigate("batch");})});Add(root,navigation);
        banner=LabelFor("");banner.AutoEllipsis=true;banner.Dock=DockStyle.Fill;banner.ForeColor=SystemColors.HotTrack;banner.MaximumSize=new Size(0,64);banner.TextChanged+=delegate{banner.Visible=banner.Text.Length!=0;};Add(root,banner);banner.Visible=false;
        pages=new Panel{Dock=DockStyle.Fill,Margin=Padding.Empty};Add(root,pages,true);
        editor=Stack(); prefs=Stack(); batch=Stack(); pages.Controls.AddRange(new Control[]{editor,prefs,batch});
        imagePreview=new PictureBox{Name="imagePreview",AccessibleName="imagePreview",AccessibleDescription="当前草稿图片预览",SizeMode=PictureBoxSizeMode.Zoom,Dock=DockStyle.Fill,TabStop=false,Margin=new Padding(2,1,2,3),BackColor=SystemColors.ControlLight};
        Add(editor,imagePreview);editor.RowStyles[0].SizeType=SizeType.Absolute;editor.RowStyles[0].Height=0;imagePreview.Visible=false;
        Add(editor,LabelFor("原文"));Add(editor,Field("raw"),true);editor.RowStyles[2].Height=65;
        Add(editor,LabelFor("备注（可选）"));Add(editor,Field("thoughts"),true);editor.RowStyles[4].Height=35;
        hint=LabelFor(TextHint);hint.ForeColor=SystemColors.GrayText;Add(editor,hint);
        Add(prefs,LabelFor("选择已有的本地笔记仓库，快捷键只在 DSH 插件运行时生效。"));
        TableLayoutPanel inputs=Grid(), picker=Grid();picker.ColumnStyles.Clear();picker.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));picker.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        vault=Box("vault",false); picker.Controls.Add(vault,0,0);picker.Controls.Add(Btn("choose","选择…",Choose),1,0);Pair(inputs,"笔记仓库",picker);inbox=Box("inbox",false);Pair(inputs,"仓库内收件箱",inbox);hotkey=Box("hotkey",false);Pair(inputs,"全局快捷键",hotkey);Add(prefs,inputs);
        Add(prefs,LabelFor("示例：Ctrl+Alt+N。若组合已被占用，原有快捷键不会被释放。"));
        FlowLayoutPanel choices=Line(); choices.Controls.AddRange(new Control[]{Btn("configure","保存设置",Configure),Btn("back","返回摘录",delegate{Open(false,true);})});Add(prefs,choices);Add(prefs,new Panel(),true);
        BuildBatch(); prefs.Visible=false;batch.Visible=false;
    }
    void BuildBatch(){
        Add(batch,LabelFor("勾选 1–6 条。点击发送后，仅发送勾选的原文和备注给 DSH 默认模型；可能联网并计费。旧笔记中的“我的想法”不会发送。"));
        list=Checks("notes");Add(batch,list,true);
        FlowLayoutPanel tools=Line(); generate=Btn("generate","仅发送勾选的原文和备注",Generate);refresh=Btn("refresh","刷新列表",delegate{Navigate("batch");});stop=Btn("stop","停止",delegate{Send(Wire.Obj("t","stop"));stop.Enabled=false;});tools.Controls.AddRange(new Control[]{generate,refresh,stop});Add(batch,tools);
        batchStatus=LabelFor("");batchStatus.MaximumSize=new Size(1000,62);Add(batch,batchStatus);Add(batch,LabelFor("整理建议 · 选择一项查看全文，勾选要采用的项"));
        results=Checks("results");results.SelectedIndexChanged+=delegate{if(!batchPainting)Preview();};results.ItemCheck+=delegate(object sender,ItemCheckEventArgs e){if(!((Row)results.Items[e.Index]).Good)e.NewValue=CheckState.Unchecked;};Add(batch,results,true);
        preview=Box("preview",true);preview.ReadOnly=true;preview.TabStop=true;Add(batch,preview,true);
        FlowLayoutPanel bottom=Line();publish=Btn("publish","确认发布勾选建议",Publish);bottom.Controls.AddRange(new Control[]{publish,Btn("backBatch","返回摘录",delegate{Open(false,true);})});Add(batch,bottom);
    }
    CheckedListBox Checks(string name){CheckedListBox b=new CheckedListBox{Name=name,AccessibleName=name,Dock=DockStyle.Fill,CheckOnClick=true,IntegralHeight=false,HorizontalScrollbar=true};b.ItemCheck+=delegate{if(!batchPainting) BeginInvoke((MethodInvoker)Buttons);};return b;}
    void Choose(){if(modal||inFlight)return; modal=true;try{using(FolderBrowserDialog d=new FolderBrowserDialog()){d.Description="选择已有 Obsidian 仓库文件夹";d.ShowNewFolderButton=false;if(vault.Text.Length>0)d.SelectedPath=vault.Text;if(d.ShowDialog(this)==DialogResult.OK&&!Stopping)vault.Text=d.SelectedPath;}}finally{modal=false;}}
    void Configure(){if(inFlight||Stopping)return;Lock();Send(Wire.Obj("t","configure","vault",vault.Text,"inbox",inbox.Text,"hotkey",hotkey.Text));}
    void ResizePage(){int h=page=="batch"?680:page=="settings"?360:hasImage?445:265;Size max=Screen.FromControl(this).WorkingArea.Size;ClientSize=new Size(Math.Min(page=="batch"?650:hasImage && page=="editor"?580:510,max.Width-28),Math.Min(h,max.Height-55));}
    void SetImage(Map d){Image old=imagePreview.Image;imagePreview.Image=null;if(old!=null)old.Dispose();
        // Never render a just-captured clipboard value: only the Host-selected draft owns this preview.
        hasImage=d!=null && (d.ContainsKey("imagePng") || Wire.Flag(d,"imageUnavailable"));imageBroken=hasImage;
        if(hasImage && !Wire.Flag(d,"imageUnavailable")){try{imagePreview.Image=Raster.Thumbnail(Wire.Str(d,"imagePng"));imageBroken=false;}catch(Exception){/* keep remove shortcut; do not save as plain text */}}
        bool show=imagePreview.Image!=null;imagePreview.Visible=show;editor.RowStyles[0].Height=show?145:0;
        hint.Text=TextHint+(hasImage?ImageHint:"");
    }
    void Switch(string next){page=next;editor.Visible=page=="editor";navigation.Visible=page!="editor";prefs.Visible=page=="settings";batch.Visible=page=="batch";heading.Text=page=="batch"?"批量整理":"仓库与快捷键";ResizePage();}
    void ShowPage(bool focus){if(!Visible){previous=Win.GetForegroundWindow();Show();}if(focus){if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;Activate();Win.SetForegroundWindow(Handle);}}
    void HideReturn(){CancelImeOpen();bool hadFocus=Win.GetForegroundWindow()==Handle;Hide();if(hadFocus && previous!=IntPtr.Zero && previous!=Handle && Win.IsWindow(previous)) Win.SetForegroundWindow(previous);previous=IntPtr.Zero;}
    void Lock(){inFlight=true;pages.Enabled=false;}
    void Unlock(){inFlight=false;pages.Enabled=true;}
    void Send(Map m){if(Stopping)return;try{output.WriteLine(codec.Serialize(m));}catch{Stopping=true;Shutdown();}}
    Map Snapshot(string t){Map m=Wire.Obj("t",t,"id",id);foreach(string k in names)m[k]=exact[k];return m;}
    bool Fits(){int n=0;foreach(string k in names){string s=exact[k];if(s.Length>Limits.Raw)return false;try{n+=Win.Utf8.GetByteCount(s);}catch(EncoderFallbackException){return false;}}return n<=Limits.Raw;}
    bool Flush(){patchTimer.Stop();if(!changed || id=="")return true;if(!Fits()){banner.Text="草稿超过 512 KiB 或文字编码无效；请缩短后再保存。";tooLarge=true;return false;}if(tooLarge){tooLarge=false;banner.Text="";}Send(Snapshot("patch"));changed=false;return true;}
    void RemoveImage(){if(!hasImage||inFlight||id==""||page!="editor"||!Flush()||!Fits())return;Lock();Send(Snapshot("removeImage"));}
    void Save(){if(deferredOpen!=null || inFlight||id==""||page!="editor"||!Flush())return;if(imageBroken){banner.Text=BrokenImage;return;}if(!Fits()){banner.Text="请缩短摘录后再保存。";return;}Lock();Send(Snapshot("save"));}
    void Navigate(string which){if(inFlight||modal||!Flush())return;Send(Wire.Obj("t",which));}
    void RequestHide(){if(inFlight||modal||!Visible||!Flush())return;Lock();Send(Wire.Obj("t","hide"));}
    bool EditingIme(){return page=="editor" && Visible && (((InputBox)fields["raw"]).ImeBusy || ((InputBox)fields["thoughts"]).ImeBusy);}
    bool FlushForOpen(){if(Flush())return true;banner.Text="当前输入未能暂存，本次没有切换；请缩短后再按热键。";return false;}
    void CancelImeOpen(){imeOpenTimer.Stop();deferredOpen=null;deferredId=null;}
    void CompleteImeOpen(){
        if(deferredOpen==null || Stopping || !Visible || page!="editor" || id!=deferredId || inFlight || modal){CancelImeOpen();return;}
        if(EditingIme())return;Map m=deferredOpen;CancelImeOpen();if(!FlushForOpen())return;Lock();awaitingOpen=true;Send(m);
    }
    void Open(bool capture,bool returnFromView=false){
        if(Stopping||!initialized||modal)return;
        if(inFlight && !successTimer.Enabled){if(capture && awaitingOpen)latestCapture=Win.SafeCapture(readClipboard);return;}
        bool ime=EditingIme();if(!ime){if(!FlushForOpen())return;CancelImeOpen();Lock();}
        successTimer.Stop();Map m=capture?Win.SafeCapture(readClipboard):returnFromView?Win.ReturnOpen():Win.ManualOpen();
        if(ime){ // Snapshot once at the gesture; no clipboard access from the timer. Keep the latest only.
            deferredOpen=m;deferredId=id;banner.Text="完成或取消当前输入法组词后，将打开最新请求的摘录。";imeOpenTimer.Start();return;
        }
        awaitingOpen=true;Send(m); // No edits while awaiting the authoritative Host editor.
    }
    protected override bool ProcessCmdKey(ref Message msg,Keys key){if(page!="editor" && !modal && key==Keys.Escape && !Win.Composing(ActiveControl)){RequestHide();return true;}return base.ProcessCmdKey(ref msg,key);}
    internal void Shutdown(){if(shutdownDone)return;shutdownDone=true;Stopping=true;CancelImeOpen();patchTimer.Stop();successTimer.Stop();Hide();keys.Dispose();Application.ExitThread();}
    protected override void Dispose(bool disposing){if(disposing){imeOpenTimer.Dispose();patchTimer.Dispose();successTimer.Dispose();if(imagePreview!=null && imagePreview.Image!=null){Image old=imagePreview.Image;imagePreview.Image=null;old.Dispose();}}base.Dispose(disposing);}
    internal void Dispatch(Map m){
        if(Stopping)return;string t=Wire.Str(m,"t");
        if(t=="init" || (initialized && t=="bind")){
            string key=Wire.Str(m,"key");bool ok=true;string why="";
            if(t=="init" && initialized){Shutdown();return;}
            initialized=true;
            try{keys.Stage(key);keys.Commit();}catch(Exception e){ok=false;why=e.Message;keys.Rollback();}
            Send(Wire.Obj("t","key","key",key,"ok",ok,"why",why));return;
        }
        if(t=="drain"){Flush();Send(Wire.Obj("t","drained"));return;}
        if(!initialized){Shutdown();return;}
        if(t=="intent"){string a=Wire.Str(m,"action");if(a=="manual"||a=="capture")Open(a=="capture");return;}
        successTimer.Stop();CancelImeOpen();
        if(awaitingOpen && latestCapture!=null && t=="editor"){Map newest=latestCapture;latestCapture=null;lastAcknowledgedEditor=m;Send(newest);return;} // no stale projection or unlocked controls
        Map recover=t=="error"?lastAcknowledgedEditor:null;lastAcknowledgedEditor=null;awaitingOpen=false;latestCapture=null;
        if(recover!=null)Dispatch(recover); // latest open failed: resume the actual Host id, not stale pre-chain controls
        switch(t){
            case "editor": {
                Map d=Wire.Child(m,"draft");if(d==null||Wire.Str(d,"id")==""){Shutdown();return;}
                if(!Flush())return;
                Unlock();painting=true;bool fresh=id!=Wire.Str(d,"id");try{id=Wire.Str(d,"id");foreach(string k in names){string s=Wire.Str(d,k);exact[k]=s;
                    TextBox b;if(!fields.TryGetValue(k,out b))continue; // preserve metadata on the wire, no hidden editable controls
                    string shown=Display(s).Replace('\0','\u2400');if(b.Text!=shown)b.Text=shown;if(fresh)b.ClearUndo();lastShown[k]=b.Text;offsets[k]=Project(s,lastShown[k]);}changed=false;tooLarge=false;}
                finally{painting=false;}
                SetImage(d);string message=Wire.Str(m,"message");banner.Text=imageBroken?(message.Length==0?BrokenImage:message+"  "+BrokenImage):message;Switch("editor");ShowPage(true);
                TextBox focus=fields[hasImage || exact["raw"].Length>0?"thoughts":"raw"];focus.Focus();focus.Select(focus.TextLength,0);break;
            }
            case "settings": {
                if(!Flush())return;Unlock();Map cfg=Wire.Child(m,"cfg");if(cfg==null){Shutdown();return;}
                vault.Text=Wire.Str(cfg,"vault");inbox.Text=Wire.Str(cfg,"inbox");hotkey.Text=Wire.Str(cfg,"hotkey");banner.Text=Wire.Str(m,"message");Switch("settings");ShowPage(true);vault.Focus();break;
            }
            case "batch":{
                if(!Flush())return;Unlock();bool opening=page!="batch";banner.Text="";Switch("batch");RenderBatch(m);ShowPage(opening);break;
            }
            case "error": Unlock();running=false;banner.Text=Wire.Str(m,"message");Buttons();if(page!=""&&!Visible)ShowPage(true);if(page=="editor" && lastField!=null)lastField.Focus();break;
            case "saved":
                patchTimer.Stop();changed=false;id="";tooLarge=false;Lock();banner.Text=Wire.Str(m,"message");successTimer.Start();break;
            case "hide": Unlock();HideReturn();break;
            default: Shutdown();break;
        }
    }
    void RenderBatch(Map m){
        string selectedId=results.SelectedItem!=null?((Row)results.SelectedItem).Id:"";
        HashSet<string> selected=Checked(list),adopted=Checked(results),seen=new HashSet<string>();
        running=Wire.Flag(m,"running");string report=Wire.Str(m,"report");reported=report.Length>0;
        batchPainting=true;list.BeginUpdate();results.BeginUpdate();try{
            list.Items.Clear();results.Items.Clear();int select=-1;
            foreach(object val in Wire.Items(m,"list")){
                Map n=val as Map;string title=Wire.Str(n,"title"),created=Wire.Str(n,"created"),key=Wire.Str(n,"id");if(key=="")continue;
                list.Items.Add(new Row{Id=key,Text=title+(created.Length>=10?"  ·  "+created.Substring(0,10):"")},selected.Contains(key));
            }
            foreach(object val in Wire.Items(m,"results")){
                Map n=val as Map,s=Wire.Child(n,"suggestion");string key=Wire.Str(n,"id"),title=Wire.Str(n,"title"),error=Wire.Str(n,"error");if(key=="")continue;
                bool good=s!=null&&error=="";string full;
                if(good){List<string> tags=new List<string>();foreach(object x in Wire.Items(s,"tags"))if(x is string)tags.Add((string)x);full="建议标题："+Wire.Str(s,"title")+"\r\n\r\n"+Wire.Str(s,"summary")+"\r\n\r\n标签："+String.Join("、",tags.ToArray());}
                else full="未能生成建议："+error;
                int i=results.Items.Add(new Row{Id=key,Text=(good?"采用 · ":"未完成 · ")+title,Preview=full,Good=good},good && (knownResults.Contains(key)?adopted.Contains(key):true));
                seen.Add(key);if(key==selectedId)select=i;
            }
            if(results.Items.Count>0)results.SelectedIndex=select>=0?select:0;
            knownResults=seen;
        }finally{list.EndUpdate();results.EndUpdate();batchPainting=false;}
        batchStatus.Text=Wire.Str(m,"batchNotice")+(reported?"\r\n整理页："+report:"");if(list.Items.Count==0 && batchStatus.Text=="")batchStatus.Text="还没有可整理的摘录，先保存一条再来。";
        Preview();Buttons();
    }
    static HashSet<string> Checked(CheckedListBox box){HashSet<string> ids=new HashSet<string>();foreach(Row r in box.CheckedItems)ids.Add(r.Id);return ids;}
    static string[] Choices(CheckedListBox box,bool success){List<string> ids=new List<string>();foreach(Row r in box.CheckedItems)if(!success||r.Good)ids.Add(r.Id);return ids.ToArray();}
    void Preview(){Row row=results.SelectedItem as Row;preview.Text=row==null?"尚无建议。发送所选原文和备注后，可在这里逐条预览。":Display(row.Preview);}
    void Buttons(){if(page!="batch")return;list.Enabled=!running;results.Enabled=!running&&!reported;refresh.Enabled=!running;stop.Enabled=running;generate.Enabled=!running&&list.CheckedItems.Count>=1&&list.CheckedItems.Count<=6;publish.Enabled=!running&&!reported&&Choices(results,true).Length>0;}
    void Generate(){string[] ids=Choices(list,false);if(running||inFlight||ids.Length==0||ids.Length>6)return;running=true;knownResults.Clear();Buttons();Send(Wire.Obj("t","generate","ids",ids));}
    void Publish(){string[] ids=Choices(results,true);if(inFlight||running||reported||ids.Length==0)return;Lock();Send(Wire.Obj("t","publish","ids",ids));}
}
}
