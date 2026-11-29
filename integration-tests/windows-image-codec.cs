// Test-only program. Build separately from the shipped EXE. No clipboard API calls from these tests:
// injected format enumeration/getters refer only to HGLOBALs/HBITMAPs owned by each fixture.
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Text;
using Suishouji.Native;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class WindowsImageChecks {
    const uint Png=0xc123, Mime=0xc456, Html=0xc789;
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint options,UIntPtr size);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr data);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr data);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    static void Need(bool v,string s){if(!v)throw new Exception(s);}
    sealed class Source : IDisposable {
        readonly List<uint> order=new List<uint>();readonly Dictionary<uint,IntPtr> handles=new Dictionary<uint,IntPtr>();internal readonly List<uint> reads=new List<uint>();
        internal void Add(uint format,byte[] bytes){IntPtr h=GlobalAlloc(0x42,(UIntPtr)bytes.Length);Need(h!=IntPtr.Zero,"alloc");IntPtr p=GlobalLock(h);Need(p!=IntPtr.Zero,"lock");try{Marshal.Copy(bytes,0,p,bytes.Length);}finally{GlobalUnlock(h);}Put(format,h);}
        internal void Put(uint format,IntPtr h){handles[format]=h;order.Add(format);}
        uint Next(uint prev){int i=prev==0?0:order.IndexOf(prev)+1;return i<order.Count?order[i]:0;}
        internal Map Frame(){return Win.SafeCapture(delegate{string raw,source;Raster.Input img;Win.ReadOpened(Png,Mime,Html,handles.ContainsKey,delegate(uint f){reads.Add(f);return handles[f];},Next,out img,out raw,out source);using(img)return Win.CaptureFrame(img,raw,source);});}
        public void Dispose(){foreach(var item in handles){if(item.Key==2)DeleteObject(item.Value);else GlobalFree(item.Value);}}
    }
    static byte[] Solid(){using(Bitmap b=new Bitmap(2,2,PixelFormat.Format32bppArgb)){
        b.SetPixel(0,0,Color.Red);b.SetPixel(1,0,Color.Blue);b.SetPixel(0,1,Color.Lime);b.SetPixel(1,1,Color.FromArgb(64,0,0,255));using(MemoryStream o=new MemoryStream()){b.Save(o,ImageFormat.Png);return o.ToArray();}}}
    static void Le(byte[] b,int n,uint x){Array.Copy(BitConverter.GetBytes(x),0,b,n,4);}
    static void Be(byte[] b,int n,uint x){for(int i=0;i<4;i++)b[n+i]=(byte)(x>>(24-8*i));}
    static uint Crc(byte[] b,int start,int n){uint v=0xffffffff;for(int i=start;i<start+n;i++){v^=b[i];for(int j=0;j<8;j++)v=(v>>1)^((v&1)!=0?0xedb88320U:0);}return ~v;}
    static byte[] AddChunk(byte[] b,string name,byte[] data){byte[] part=new byte[12+data.Length],outData=new byte[b.Length+part.Length];Be(part,0,(uint)data.Length);Encoding.ASCII.GetBytes(name).CopyTo(part,4);data.CopyTo(part,8);Be(part,8+data.Length,Crc(part,4,data.Length+4));Array.Copy(b,outData,33);part.CopyTo(outData,33);Array.Copy(b,33,outData,33+part.Length,b.Length-33);return outData;}
    static byte[] Dib(bool v5){int size=v5?124:40;byte[] b=new byte[size+16];Le(b,0,(uint)size);Le(b,4,2);Le(b,8,v5?unchecked((uint)-2):2);b[12]=1;b[14]=(byte)(v5?32:24);
        if(v5){Le(b,16,3);Le(b,40,0xff0000);Le(b,44,0xff00);Le(b,48,0xff);Le(b,52,0xff000000);new byte[]{0,0,255,255,255,0,0,255,0,255,0,255,255,0,0,64}.CopyTo(b,size);}
        else new byte[]{0,255,0,255,0,0,0,0,0,0,255,255,0,0,0,0}.CopyTo(b,size);return b;}
    static void Check(Map m,int alpha){Need((string)m["origin"]=="clipboard" && (string)m["raw"]=="" && (string)m["source"]=="" && m.ContainsKey("imagePng"),"image frame: "+Wire.Str(m,"message"));string encoded=(string)m["imagePng"];byte[] b=Convert.FromBase64String(encoded);
        Need(b.Length<=Raster.MaxPng && b[24]==8 && b[25]==6 && b[28]==0,"canonical PNG");int i=8;while(i<b.Length){int n=(b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3];string k=Encoding.ASCII.GetString(b,i+4,4);Need(k=="IHDR"||k=="IDAT"||k=="IEND","source metadata persisted");i+=n+12;}
        using(Bitmap v=Raster.Thumbnail(encoded)){Need(v.Width==2&&v.Height==2&&v.GetPixel(0,0).R==255&&v.GetPixel(1,0).B==255&&v.GetPixel(0,1).G==255&&Math.Abs(v.GetPixel(1,1).A-alpha)<2,"pixel channels/orientation/alpha");}}
    static void Good(uint f,byte[] bytes,int alpha){using(Source s=new Source()){s.Add(13,Encoding.Unicode.GetBytes("never read\0"));s.Add(f,bytes);Check(s.Frame(),alpha);Need(s.reads.Count==1 && s.reads[0]==f,"read text alongside image");}}
    static void Empty(Map o,string why){Need((string)o["t"]=="open" && (string)o["origin"]=="clipboard" && (string)o["raw"]=="" && (string)o["source"]=="" && Wire.Str(o,"message").Length>0 && !o.ContainsKey("imagePng"),"explicit empty frame: "+why);}
    static void Bad(uint f,byte[] bytes,string why){using(Source s=new Source()){s.Add(13,Encoding.Unicode.GetBytes("no fallback\0"));s.Add(f,bytes);Empty(s.Frame(),why);Need(s.reads.Count==1 && s.reads[0]==f,"should not fall back: "+why);}}
    static void Noise(){const int w=2200,h=1300;using(Bitmap b=new Bitmap(w,h,PixelFormat.Format32bppArgb)){BitmapData d=b.LockBits(new Rectangle(0,0,w,h),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);try{byte[] row=new byte[d.Stride];Random rng=new Random(962);for(int y=0;y<h;y++){rng.NextBytes(row);Marshal.Copy(row,0,IntPtr.Add(d.Scan0,y*d.Stride),row.Length);}}finally{b.UnlockBits(d);}bool refused=false;try{Raster.Encode(b);}catch(Exception){refused=true;}Need(refused,"oversize PNG encode");}}
    [STAThread] public static int Main(){try{byte[] png=Solid();Good(Png,AddChunk(png,"tEXt",Encoding.ASCII.GetBytes("fixture\0mock-private-metadata")),64);Good(Mime,png,64);
        using(Source s=new Source()){s.Add(8,Dib(false));s.Add(Png,png);Check(s.Frame(),64);Need(s.reads.Count==1 && s.reads[0]==Png,"PNG preference above DIB");}
        Good(8,Dib(false),255);Good(17,Dib(true),64);
        using(Bitmap b=new Bitmap(2,2)){b.SetPixel(0,0,Color.Red);b.SetPixel(1,0,Color.Blue);b.SetPixel(0,1,Color.Lime);b.SetPixel(1,1,Color.Blue);using(Source s=new Source()){s.Put(2,b.GetHbitmap());Check(s.Frame(),255);}}
        using(Source s=new Source()){s.Add(13,Encoding.Unicode.GetBytes("mock text\0"));s.Add(Html,Encoding.UTF8.GetBytes("Version:1.0\r\nSourceURL:https://example.invalid/test\r\n<html>"));Map m=s.Frame();Need(!m.ContainsKey("imagePng") && Wire.Str(m,"raw")=="mock text" && Wire.Str(m,"source")=="https://example.invalid/test","text-only behavior");}
        using(Source s=new Source()){Empty(s.Frame(),"empty clipboard");s.Add(15,new byte[64]);Empty(s.Frame(),"file drop not imported");Need(s.reads.Count==0,"read unsupported CF_HDROP");}Empty(Win.SafeCapture(delegate{throw new InvalidOperationException("剪贴板正在使用中");}),"busy");Empty(Win.SafeCapture(delegate{throw new Exception();}),"unexpected error");Need(Wire.Str(Win.ManualOpen(),"origin")=="manual" && Wire.Str(Win.ReturnOpen(),"origin")=="return","non-capture distinction");
        Bad(Png,new byte[Raster.MaxPng+32],"8 MiB stream");byte[] b0=(byte[])png.Clone();Be(b0,16,8193);Bad(Png,b0,"side");b0=(byte[])png.Clone();Be(b0,16,8192);Be(b0,20,8192);Bad(Png,b0,"pixels");b0=(byte[])png.Clone();b0[29]^=1;Bad(Png,b0,"CRC");Bad(Png,AddChunk(png,"acTL",new byte[8]),"APNG");
        b0=Dib(false);Le(b0,4,8193);Bad(8,b0,"oversized DIB");b0=Dib(true);Le(b0,4,4096);Bad(17,b0,"truncated DIB");b0=Dib(true);Le(b0,112,124);Bad(17,b0,"profile");b0=Dib(true);Le(b0,40,0x55);Bad(17,b0,"masks");
        Noise();Console.WriteLine("PASS synthetic PNG/MIME > DIB(V5) > text; top/bottom orientation, alpha, CF_BITMAP HBITMAP, text+SourceURL, metadata strip, byte/pixel/CRC/mask/profile/APNG rejection, 8 MiB output cap; no system clipboard");return 0;
    }catch(Exception e){Console.Error.WriteLine(e);return 1;}}
}

// Compiled to a separate test-only GUI executable, never linked as an entry point into the release.
internal static class SyntheticCaptureWindow {
    static int seq;
    static Map Next(){int n=++seq;if(n==4)throw new InvalidOperationException("模拟剪贴板不可读");
        using(Raster.Input image=new Raster.Input{pixels=new Bitmap(1,1,PixelFormat.Format32bppArgb)}){image.pixels.SetPixel(0,0,Color.FromArgb(255,n,21,31));return Win.CaptureFrame(image,"","");}}
    [STAThread] public static int Main(string[] args){return Program.Run(args,Next);}
}
