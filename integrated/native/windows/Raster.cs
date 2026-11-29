// Only raster pixels cross the Host boundary. No paths, shell objects, HTML images,
// codec discovery, color profile loading, managed clipboard deserialization or disk IO.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;

namespace Suishouji.Native {
internal static class Raster {
    internal const int MaxPng=8*1024*1024, MaxSide=8192, MaxPixels=16777216;
    const int MaxDib=MaxPixels*4+8192;
    internal static InvalidOperationException Bad(string why){return new InvalidOperationException("未导入图片："+why+"。");}
    internal static void Size(int w,int h){if(w<=0 || h<=0 || w>MaxSide || h>MaxSide || (long)w*h>MaxPixels)throw Bad("尺寸超过 8192 边长或 16777216 像素限制，或尺寸无效");}
    static int Be(byte[] b,int o){return (b[o]<<24)|(b[o+1]<<16)|(b[o+2]<<8)|b[o+3];}
    static uint Le(byte[] b,int o){return (uint)(b[o]|(b[o+1]<<8)|(b[o+2]<<16)|(b[o+3]<<24));}
    static int U16(byte[] b,int o){return b[o]|(b[o+1]<<8);}
    static readonly uint[] crcTable=Table();
    static uint[] Table(){uint[] t=new uint[256];for(uint i=0;i<256;i++){uint v=i;for(int j=0;j<8;j++)v=(v>>1)^((v&1)!=0?0xedb88320U:0U);t[i]=v;}return t;}
    static uint Crc(byte[] b,int offset,int count){uint v=0xffffffff;for(int i=offset;i<offset+count;i++)v=crcTable[(v^b[i])&255]^(v>>8);return ~v;}
    static void Header(byte[] b,out int w,out int h){
        if(b.Length<33 || Be(b,0)!=unchecked((int)0x89504e47) || Be(b,4)!=0x0d0a1a0a || Be(b,8)!=13 || Be(b,12)!=0x49484452)throw Bad("PNG 标头无效");
        w=Be(b,16);h=Be(b,20);Size(w,h);
    }
    // Preflight lengths/CRC/IHDR before native decode. Strip *all* unneeded chunks, including
    // ICC profiles, text, EXIF, DPI and arbitrary private data. Reject animations, not a silent first frame.
    static byte[] Clean(byte[] b,bool validateData,out int w,out int h){
        if(b.Length>MaxPng)throw Bad("PNG 超过 8 MiB"); Header(b,out w,out h);
        int depth=b[24],color=b[25],channels=color==0||color==3?1:color==2?3:color==4?2:color==6?4:0;
        bool legal=channels!=0 && (depth==8 || (depth==16 && color!=3) || ((depth==1 || depth==2 || depth==4) && (color==0 || color==3)));
        if(!legal || b[26]!=0 || b[27]!=0 || b[28]>1)throw Bad("不支持该 PNG 像素格式");
        using(MemoryStream safe=new MemoryStream())using(MemoryStream z=new MemoryStream()){
            safe.Write(b,0,8);int i=8,n=0,palette=0;bool data=false,ended=false,alpha=false;
            while(i+12<=b.Length){int len=Be(b,i),k=Be(b,i+4);if(++n>4096 || len<0 || len>b.Length-i-12 || (uint)Be(b,i+8+len)!=Crc(b,i+4,len+4))throw Bad("PNG 数据或校验和损坏");
                bool keep=true;int o=i+8;
                if(data && k!=0x49444154)ended=true;
                switch(k){
                    case 0x49484452: if(i!=8)throw Bad("重复的 PNG 标头");break; // IHDR
                    case 0x504c5445: if(data||palette!=0||color==0||color==4||len==0||len>768||len%3!=0 || (color==3 && len/3>(1<<depth)))throw Bad("PNG 调色板无效");palette=len/3;break;
                    case 0x74524e53: if(data||alpha||!(color==0&&len==2 || color==2&&len==6 || color==3&&len>0&&len<=palette))throw Bad("PNG 透明度表无效");alpha=true;break;
                    case 0x49444154: if(ended || (color==3 && palette==0))throw Bad("PNG 图像块顺序无效");data=true;if(validateData)z.Write(b,o,len);break;
                    case 0x49454e44: if(!data || len!=0)throw Bad("PNG 结束块无效");
                        // HGLOBAL sizes can include allocator alignment after IEND, never copy padding.
                        if(b.Length-i-12>15)throw Bad("PNG 末尾有多余数据");for(int j=i+12;j<b.Length;j++)if(b[j]!=0)throw Bad("PNG 末尾有多余数据");
                        safe.Write(b,i,12);if(validateData)CheckInflate(z.ToArray(),w,h,channels*depth,b[28]);return safe.ToArray();
                    case 0x6163544c:case 0x6663544c:case 0x66644154: throw Bad("不支持动画 PNG，请复制静态截图");
                    default: if((b[i+4]&32)==0)throw Bad("不支持该 PNG 关键块");keep=false;break;
                }
                if(keep)safe.Write(b,i,len+12);i+=len+12;
            }
        }throw Bad("PNG 数据不完整");
    }
    static readonly int[] X0={0,4,0,2,0,1,0},Y0={0,0,4,0,2,0,1},DX={8,8,4,4,2,2,1},DY={8,8,8,4,4,2,2};
    static void CheckInflate(byte[] z,int w,int h,int bpp,int interlace){
        if(z.Length<6 || (z[0]&15)!=8 || (z[0]>>4)>7 || ((z[0]<<8)+z[1])%31!=0 || (z[1]&32)!=0)throw Bad("PNG 压缩头无效");
        byte[] row=new byte[1+(w*bpp+7)/8];uint a=1,b=0; // bounded by known scanlines (even for Adam7)
        using(MemoryStream input=new MemoryStream(z,2,z.Length-6,false))using(DeflateStream def=new DeflateStream(input,CompressionMode.Decompress)){
            for(int pass=0;pass<(interlace==0?1:7);pass++){
                int cols=interlace==0?w:Math.Max(0,(w-X0[pass]+DX[pass]-1)/DX[pass]),rows=interlace==0?h:Math.Max(0,(h-Y0[pass]+DY[pass]-1)/DY[pass]);if(cols==0)continue;
                int count=1+(cols*bpp+7)/8;
                for(int y=0;y<rows;y++){int at=0,r;while(at<count && (r=def.Read(row,at,count-at))!=0)at+=r;
                    if(at!=count || row[0]>4)throw Bad("PNG 像素数据损坏");
                    for(int start=0;start<count;){int end=Math.Min(count,start+5552);for(;start<end;start++){a+=row[start];b+=a;}a%=65521;b%=65521;}
                }
            }
            if(def.ReadByte()!=-1 || ((b<<16)|a)!=(uint)Be(z,z.Length-4))throw Bad("PNG 解压长度或校验值无效");
        }
    }
    sealed class BoundedPng : MemoryStream {
        public override void Write(byte[] b,int o,int n){if(Position>MaxPng-n)throw Bad("编码后超过 8 MiB");base.Write(b,o,n);}
        public override void SetLength(long n){if(n>MaxPng)throw Bad("编码后超过 8 MiB");base.SetLength(n);}
    }
    static Bitmap Draw(Image img,int w,int h){Bitmap dst=new Bitmap(w,h,PixelFormat.Format32bppArgb);try{using(Graphics g=Graphics.FromImage(dst)){
        g.CompositingMode=CompositingMode.SourceCopy;if(img.Width!=w || img.Height!=h)g.InterpolationMode=InterpolationMode.HighQualityBilinear;
        g.DrawImage(img,new Rectangle(0,0,w,h),0,0,img.Width,img.Height,GraphicsUnit.Pixel);
    }return dst;}catch{dst.Dispose();throw;}}
    static Bitmap Decode(byte[] b,bool small){int w,h;byte[] clean=Clean(b,true,out w,out h);
        using(MemoryStream ms=new MemoryStream(clean,false))using(Image src=Image.FromStream(ms,false,true)){
            if(src.Width!=w || src.Height!=h)throw Bad("解码尺寸不符");double factor=small?Math.Min(1.0,Math.Min(480.0/w,180.0/h)):1.0;
            return Draw(src,Math.Max(1,(int)Math.Round(w*factor)),Math.Max(1,(int)Math.Round(h*factor)));
        }
    }
    internal static Bitmap Thumbnail(string base64){
        if(base64.Length==0 || base64.Length>((MaxPng+2)/3)*4 || base64.Length%4!=0)throw Bad("PNG 编码长度无效");
        return Decode(Convert.FromBase64String(base64),true);
    }
    internal static byte[] Encode(Bitmap img){using(BoundedPng output=new BoundedPng()){
        try{img.Save(output,ImageFormat.Png);}catch(ExternalException){throw Bad("PNG 编码失败或编码后超过 8 MiB");}
        int w,h;byte[] result=Clean(output.ToArray(),false,out w,out h);return result;
    }}
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr data);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct GdiBitmap {internal int type,width,height,stride;internal ushort planes,bpp;internal IntPtr bits;}
    [StructLayout(LayoutKind.Sequential)] struct Info {internal int size,width,height;internal ushort planes,bpp;internal uint compression,image;internal int x,y;internal uint colors,important;}
    [DllImport("gdi32.dll",EntryPoint="GetObjectW")] static extern int ObjectInfo(IntPtr h,int size,out GdiBitmap bm);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc,IntPtr bmp,uint start,uint rows,IntPtr buffer,ref Info info,uint usage);
    internal sealed class Input : IDisposable {
        internal byte[] png;internal Bitmap pixels;
        internal string AsBase64(){if(png!=null){using(Bitmap normalized=Decode(png,false))return Convert.ToBase64String(Encode(normalized));}return Convert.ToBase64String(Encode(pixels));}
        public void Dispose(){if(pixels!=null)pixels.Dispose();png=null;}
    }
    // Copy the selected image during the single open transaction; PNG decode/encode happens AFTER close.
    // Prefer explicit registered PNG. Otherwise request the first offered native bitmap format (prior
    // to Windows' on-demand synthesized conversions), so we can validate the original dimensions first.
    internal static Input Snapshot(uint png,uint mime,Func<uint,bool> available,Func<uint,IntPtr> get,Func<uint,uint> next){
        uint f=0;if(png!=0 && available(png))f=png;else if(mime!=0 && available(mime))f=mime;
        if(f==0){uint p=0;int n=0;while((p=next(p))!=0){if(++n>4096)throw Bad("剪贴板格式数量异常");if(p==2||p==8||p==17){f=p;break;}}}
        if(f==0)return null;IntPtr data=get(f);if(data==IntPtr.Zero)throw Bad("无法取得图像数据");
        if(f==2)return new Input{pixels=FromHandle(data)};
        bool isPng=f==png||f==mime;ulong size=GlobalSize(data).ToUInt64();
        if(size<(isPng?33UL:40UL) || size>(isPng?(ulong)MaxPng:(ulong)MaxDib))throw Bad(isPng?"PNG 长度无效或超过 8 MiB":"位图数据超限或标头不完整");
        IntPtr ptr=GlobalLock(data);if(ptr==IntPtr.Zero)throw Bad("无法锁定图像数据");
        try{int len=(int)size;if(isPng){byte[] header=new byte[33];Marshal.Copy(ptr,header,0,33);int w,h;Header(header,out w,out h);byte[] bytes=new byte[len];Marshal.Copy(ptr,bytes,0,len);return new Input{png=bytes};}
            return new Input{pixels=FromDib(ptr,len)};
        }finally{GlobalUnlock(data);}
    }
    static Bitmap FromHandle(IntPtr data){GdiBitmap bm;int n=Marshal.SizeOf(typeof(GdiBitmap));if(ObjectInfo(data,n,out bm)!=n)throw Bad("Windows 位图句柄无效");Size(bm.width,bm.height);
        if(bm.planes!=1 || bm.bpp<1 || bm.bpp>32 || bm.stride<=0 || (long)bm.stride*bm.height>MaxDib)throw Bad("Windows 位图格式或数据大小无效");
        Bitmap dst=new Bitmap(bm.width,bm.height,PixelFormat.Format32bppArgb);try{BitmapData d=dst.LockBits(new Rectangle(0,0,bm.width,bm.height),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
            try{if(d.Stride!=bm.width*4)throw Bad("不支持目标行布局");IntPtr dc=CreateCompatibleDC(IntPtr.Zero);if(dc==IntPtr.Zero)throw Bad("无法分配位图上下文");
                try{Info info=new Info{size=40,width=bm.width,height=-bm.height,planes=1,bpp=32};if(GetDIBits(dc,data,0,(uint)bm.height,d.Scan0,ref info,0)!=bm.height)throw Bad("无法取得 Windows 位图像素");}
                finally{DeleteDC(dc);}byte[] row=new byte[d.Stride];for(int y=0;y<bm.height;y++){IntPtr p=IntPtr.Add(d.Scan0,y*d.Stride);Marshal.Copy(p,row,0,row.Length);for(int j=3;j<row.Length;j+=4)row[j]=255;Marshal.Copy(row,0,p,row.Length);}
            }finally{dst.UnlockBits(d);}return dst;
        }catch{dst.Dispose();throw;}
    }
    // Deliberately restricted packed-DIB parser. No decompressor/profile/bitmap-file loader on this path.
    static Bitmap FromDib(IntPtr ptr,int len){byte[] hdr=new byte[Math.Min(140,len)];Marshal.Copy(ptr,hdr,0,hdr.Length);
        int head=(int)Le(hdr,0),w=(int)Le(hdr,4),height=(int)Le(hdr,8);if(head!=40 && head!=52 && head!=56 && head!=108 && head!=124 || head>len)throw Bad("不支持该 DIB 标头");
        if(height==Int32.MinValue)throw Bad("位图高度无效");int h=Math.Abs(height);Size(w,h);int bits=U16(hdr,14),comp=(int)Le(hdr,16),offset=head;uint colors=Le(hdr,32);
        if(U16(hdr,12)!=1 || (bits!=24 && bits!=32) || (comp!=0 && comp!=3 && comp!=6) || (comp!=0 && bits!=32))throw Bad("仅支持未压缩 24/32 位 RGB 与标准 32 位色罩位图");
        if(head==124 && (Le(hdr,112)!=0 || Le(hdr,116)!=0))throw Bad("不支持带嵌入或外部色彩配置的 DIB");
        bool alpha=false;if(comp!=0){int masks=comp==6?4:3;if(head==40)offset+=masks*4;
            if((head!=40 && head<40+masks*4) || len<offset || Le(hdr,40)!=0xff0000 || Le(hdr,44)!=0xff00 || Le(hdr,48)!=0xff)throw Bad("不支持非标准颜色掩码");
            if(comp==6 || head>=56){uint a=Le(hdr,52);if(a!=0 && a!=0xff000000 || (comp==6 && a==0))throw Bad("透明掩码无效");alpha=a!=0;}
        }
        long stride=((long)w*bits+31)/32*4,first=offset+(long)colors*4,bytes=stride*h;uint claimed=Le(hdr,20);
        if(first>len || bytes>len-first || (claimed!=0 && (claimed<bytes || claimed>len-first)))throw Bad("位图像素长度与标头不符");
        Bitmap dst=new Bitmap(w,h,PixelFormat.Format32bppArgb);try{BitmapData d=dst.LockBits(new Rectangle(0,0,w,h),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
            try{byte[] src=new byte[stride],outRow=new byte[w*4];for(int y=0;y<h;y++){int sy=height>0?h-1-y:y;Marshal.Copy(IntPtr.Add(ptr,(int)(first+sy*stride)),src,0,src.Length);
                for(int x=0;x<w;x++){int a=x*(bits/8),b=x*4;outRow[b]=src[a];outRow[b+1]=src[a+1];outRow[b+2]=src[a+2];outRow[b+3]=alpha?src[a+3]:(byte)255;}Marshal.Copy(outRow,0,IntPtr.Add(d.Scan0,y*d.Stride),outRow.Length);}
            }finally{dst.UnlockBits(d);}return dst;
        }catch{dst.Dispose();throw;}
    }
}
}
