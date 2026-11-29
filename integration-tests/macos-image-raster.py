#!/usr/bin/env python3
"""Compile and run the production C raster gate against generated memory-only images.
No GUI, installed plugin, system clipboard or network. Darwin: no args (system zlib).
Windows: --cc <zig.exe> --z-include <headers> --z-lib <zlib.lib> --z-dll-dir <bin>.
This is a parser/encoding test, not runtime evidence for ImageIO, AppKit or Carbon.
"""
import argparse, ctypes as C, os, pathlib, random, struct, subprocess, sys, tempfile, zlib
HERE=pathlib.Path(__file__).resolve().parents[1]/'integrated/native/macos'
SIG=b'\x89PNG\r\n\x1a\n'; LIMIT=8*1024*1024
class R(C.Structure):_fields_=[('p',C.c_void_p),('n',C.c_size_t),('w',C.c_uint32),('h',C.c_uint32)]
def chunk(k,v):return struct.pack('>I',len(v))+k+v+struct.pack('>I',zlib.crc32(k+v))
def png(w=2,h=1,color=6,depth=8,raw=b'\0'+bytes(range(8)),extra=b'',interlace=0,stream=None,after=b''):
    return SIG+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,depth,color,0,0,interlace))+extra+chunk(b'IDAT',zlib.compress(raw) if stream is None else stream)+after+chunk(b'IEND',b'')
def tiff(w=2,h=1,compression=1,photo=2,samples=3,extra=None,page=0,byteorder='<'):
    ix16=lambda x:struct.pack(byteorder+'H',x);ix32=lambda x:struct.pack(byteorder+'I',x)
    tags={256:(4,[w]),257:(4,[h]),258:(3,[8]*samples),259:(3,[compression]),262:(3,[photo]),273:(4,[0]),277:(3,[samples]),278:(4,[h]),279:(4,[w*h*samples])}
    if samples==4:tags[338]=(3,[2])
    tags.update(extra or {});base=8+2+12*len(tags)+4;out=bytearray();payload=bytearray()
    for tag,(typ,values) in sorted(tags.items()):
        v=b''.join((ix16 if typ==3 else ix32)(i) for i in values);out+=ix16(tag)+ix16(typ)+ix32(len(values));
        if tag==273:pos=len(out)
        if len(v)<=4:out+=v.ljust(4,b'\0')
        else:out+=ix32(base+len(payload));payload+=v
    out[pos:pos+4]=ix32(base+len(payload));return (b'II' if byteorder=='<' else b'MM')+ix16(42)+ix32(8)+ix16(len(tags))+out+ix32(page)+payload+b'x'*(w*h*samples)
def run(a,tmp):
    # Dynamic test shim exports only the same four C calls. The shipped helper
    # does not include this shim or a library other than macOS system libraries.
    shim=tmp/'bridge.c';shim.write_text('''#include "Raster.c"
#ifdef _WIN32
#define API __declspec(dllexport)
#else
#define API
#endif
API int c_png(const void*p,size_t n,int w,struct SSJRaster*out){return ssj_png(p,n,w,out);}
API int c_tiff(const void*p,size_t n,struct SSJRaster*out){return ssj_tiff(p,n,out);}
API int c_enc(unsigned char*p,unsigned w,unsigned h,size_t s,struct SSJRaster*out){return ssj_encode(p,w,h,s,out);}
API void c_free(void*p){free(p);}
''',encoding='ascii');lib=tmp/('test.dll' if os.name=='nt' else 'test.so')
    cmd=[a.cc];
    if pathlib.Path(a.cc).stem=='zig':cmd+=['cc']
    cmd+=['-O2','-shared','-fPIC','-I'+str(HERE)];cmd+=(['-I'+a.z_include] if a.z_include else [])
    subprocess.run([*cmd,str(shim),a.z_lib or '-lz','-o',str(lib)],check=True)
    added=os.add_dll_directory(a.z_dll_dir) if os.name=='nt' and a.z_dll_dir else None
    d=C.CDLL(str(lib));d.c_png.argtypes=[C.c_void_p,C.c_size_t,C.c_int,C.POINTER(R)];d.c_tiff.argtypes=[C.c_void_p,C.c_size_t,C.POINTER(R)];d.c_enc.argtypes=[C.c_void_p,C.c_uint,C.c_uint,C.c_size_t,C.POINTER(R)];d.c_free.argtypes=[C.c_void_p];d.c_free.restype=None
    def consume(r):
        try:return C.string_at(r.p,r.n)
        finally:d.c_free(r.p)
    def parse(b,*,wire=0,istiff=False):
        r=R();ok=d.c_tiff(b,len(b),C.byref(r)) if istiff else d.c_png(b,len(b),wire,C.byref(r));return consume(r) if ok else None
    def enc(v,w,h,s):
        buf=C.create_string_buffer(v);r=R();return consume(r) if d.c_enc(buf,w,h,s,C.byref(r)) else None
    checks=0
    def check(v):
        nonlocal checks
        if not v:raise AssertionError('image case '+str(checks+1))
        checks+=1
    baseline=png();check(parse(baseline,wire=1)==baseline)
    for bad in (b'',b'%PDF-1.7',b'<svg/>',b'GIF89a',baseline[:-1],baseline+b'x',baseline[:22]+b'x'+baseline[23:],png(8193),png(4097,4096),png(raw=b'\x05'+b'\0'*8),png(raw=b'\0'*8),png(raw=b'\0'*10),png(stream=zlib.compress(b'\0'*9)+b'x'),png(stream=zlib.compress(b'\0'*9)[:-1]),png(stream=zlib.compress(b'\0'*9)*2),png(extra=chunk(b'acTL',b'12345678')),png(after=chunk(b'fdAT',b'1234')),baseline+b'x'*(LIMIT+1-len(baseline))):check(parse(bad) is None)
    check(parse(png(extra=chunk(b'iTXt',b'never keep me')))==baseline);check(parse(png(extra=chunk(b'iTXt',b'x')),wire=1) is None)
    smallAdam=png(w=1,h=1,raw=b'\0\x01\x02\x03\xff',interlace=1);check(parse(smallAdam)==smallAdam);check(parse(smallAdam,wire=1) is None)
    split=baseline[41:-16];sp=SIG+baseline[8:33]+chunk(b'IDAT',split[:2])+chunk(b'IDAT',split[2:])+chunk(b'IEND',b'');check(parse(sp)==sp)
    check(parse(png(1,1,3,1,raw=b'\0\x80',extra=chunk(b'PLTE',b'\0\0\0\xff\xff\xff'))));check(parse(png(1,1,3,1,raw=b'\0\0')) is None)
    for endian in ('<','>'):
        for spp in (3,4):check(parse(tiff(samples=spp,byteorder=endian),istiff=True))
    # A 2560x1440 uncompressed RGB screenshot is >8 MiB, but can produce a
    # small canonical PNG. Test the TIFF source envelope, not actual CG rendering.
    larger=tiff(2560,1440);check(len(larger)>LIMIT and parse(larger,istiff=True));del larger
    for bad in (tiff(page=8),tiff(extra={330:(4,[0])}),tiff(compression=7),tiff(extra={284:(3,[2])}),tiff(extra={258:(3,[16]*3)}),tiff(w=8193),tiff()[:-1],tiff(extra={279:(4,[4000])}),tiff(samples=4,extra={338:(3,[3])})):check(parse(bad,istiff=True) is None)
    for tag in (258,273):
        overlap=bytearray(tiff());slot=next(10+12*i for i in range(struct.unpack_from('<H',overlap,8)[0]) if struct.unpack_from('<H',overlap,10+12*i)[0]==tag);struct.pack_into('<I',overlap,slot+8,10);check(parse(bytes(overlap),istiff=True) is None)
    with_meta=tiff(extra={270:(3,[0x1111])});san=parse(with_meta,istiff=True);check(san is not None and san!=with_meta and parse(san,istiff=True))
    # Test byte order, transparency, premultiplied -> straight alpha and row
    # packing across differently aligned widths (includes in-place overlaps).
    for w in (1,2,3,4,7,31,128):
        h=3;stride=(w*4+16)&~15;px=bytes((64,32,16,128, 255,1,0,255, 0,0,0,0))
        rows=[];expected=[]
        for y in range(h):
            row=b''.join(px[4*((x+y)%3):4*((x+y)%3)+4] for x in range(w));rows.append(row.ljust(stride,b'\0'));expected.append(b''.join([bytes((128,64,32,128)),bytes((255,1,0,255)),bytes(4)][(x+y)%3] for x in range(w)))
        b=enc(b''.join(rows),w,h,stride);check(b and parse(b,wire=1)==b);pos=8;arr=[];raw=None
        while pos<len(b):
            n=struct.unpack_from('>I',b,pos)[0];typ=b[pos+4:pos+8];arr.append(typ)
            if typ==b'IDAT':raw=zlib.decompress(b[pos+8:pos+8+n]);pos+=0
            pos+=12+n
        check(arr==[b'IHDR',b'IDAT',b'IEND']);line=1+4*w
        for y in range(h):
            row=bytearray(raw[y*line+1:(y+1)*line]);check(raw[y*line]==1)
            for i in range(4,len(row)):row[i]=(row[i]+row[i-4])&255
            check(row==expected[y])
    # Deterministic incompressible opaque RGB generates > 8 MiB even though the
    # geometry is within limits. The encoder must refuse, never truncate.
    w,h=2048,1500;rng=random.Random(2022);rows=[]
    for y in range(h):
        rgb=rng.randbytes(w*3);row=bytearray(w*4+16);row[0:4*w:4]=rgb[::3];row[1:4*w:4]=rgb[1::3];row[2:4*w:4]=rgb[2::3];row[3:4*w:4]=b'\xff'*w;rows.append(row)
    check(enc(b''.join(rows),w,h,w*4+16) is None)
    print(f'{checks} synthetic raster assertions passed (platform C, no clipboard / Apple GUI)')
if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--cc',default='cc');ap.add_argument('--z-include');ap.add_argument('--z-lib');ap.add_argument('--z-dll-dir');ap.add_argument('--tmp',help=argparse.SUPPRESS);a=ap.parse_args()
    if a.tmp:run(a,pathlib.Path(a.tmp))
    else:
        # A worker releases its native DLL mapping even on test failure. Cleanup
        # then works on Windows too, without unloading an active CDLL by hand.
        with tempfile.TemporaryDirectory(prefix='ssj-image-test-') as tmp:
            subprocess.run([sys.executable,'-B',__file__,*sys.argv[1:],'--tmp',tmp],check=True)
