#!/usr/bin/env python3
"""Offline structural/CodeDirectory verification. This does not run AppKit or establish Apple trust."""
import argparse
import hashlib
import pathlib
import plistlib
import struct

CPU={'arm64':0x100000c,'x64':0x1000007}
ALLOWED={'/usr/lib/libSystem.B.dylib','/usr/lib/libobjc.A.dylib','/usr/lib/libz.1.dylib'}
for name,ver in [('AppKit','C'),('CoreFoundation','A'),('Foundation','C'),('Carbon','A'),('ImageIO','A'),('CoreGraphics','A')]:
    ALLOWED.add(f'/System/Library/Frameworks/{name}.framework/Versions/{ver}/{name}')
ALLOWED.add('/System/Library/Frameworks/Carbon.framework/Versions/A/Frameworks/HIToolbox.framework/Versions/A/HIToolbox')

def check(ok,why):
    if not ok:raise ValueError(why)

def verify(path,arch):
    data=path.read_bytes();mag,cpu,_,typ,count,cmdbytes,flags,_=struct.unpack_from('<8I',data)
    check(mag==0xfeedfacf and cpu==CPU[arch] and typ==2 and flags&0x200000,'wrong architecture/PIE/executable type')
    pos=32;deps=set();commands=set();sig=None;bounds=32+cmdbytes;minos=None
    for _ in range(count):
        code,n=struct.unpack_from('<II',data,pos);check(n>=8 and pos+n<=bounds<=len(data),'invalid load command');commands.add(code)
        if code in [0xc,0x80000018,0x8000001f,0x80000023]:
            j=struct.unpack_from('<I',data,pos+8)[0];check(24<=j<n,'bad dylib index');name=data[pos+j:pos+n].split(b'\0')[0].decode('utf-8');deps.add(name)
        if code==0x1d:sig=struct.unpack_from('<II',data,pos+8)
        if code==0x32:
            plat,minos=struct.unpack_from('<II',data,pos+8);check(plat==1,'expected macOS')
        pos+=n
    check(pos==bounds and minos==12<<16 and 0x80000028 in commands,'bad deployment target or no entry point');check(deps<=ALLOWED,'unexpected dependency: '+repr(deps-ALLOWED));check(any('AppKit.framework/' in n for n in deps) and any('Carbon.framework/' in n for n in deps),'missing AppKit/Carbon load commands');check(sig,'missing embedded signature')
    off,length=sig;check(bounds<=off and off+length<=len(data),'bad signature extent');blob=data[off:off+length];magic,extent,n=struct.unpack_from('>3I',blob)
    check(magic==0xfade0cc0 and 12+8*n<=extent<=len(blob),'bad SuperBlob');cd=None;ent=None
    for j in range(n):
        slot,ix=struct.unpack_from('>II',blob,12+8*j);check(ix+8<=extent,'bad subblob offset');sigmagic,nbytes=struct.unpack_from('>II',blob,ix);check(nbytes>=8 and ix+nbytes<=extent,'bad subblob extent')
        if slot==0 and sigmagic==0xfade0c02:cd=blob[ix:ix+nbytes]
        if slot==5:ent=blob[ix:ix+nbytes];check(sigmagic==0xfade7171 and plistlib.loads(ent[8:])=={},'binary requests entitlements')
    check(cd is not None,'no primary CodeDirectory');_,size,_,fl,hashOff,_,specials,pages,limit=struct.unpack_from('>9I',cd);hashBytes,hashType,_,shift=struct.unpack_from('4B',cd,36)
    check(fl&2 and hashBytes==32 and hashType==2 and shift in (12,14),'expected ad-hoc SHA-256 CodeDirectory');page=1<<shift
    check(hashOff>=specials*32 and hashOff+pages*32<=size and pages==(off+page-1)//page and limit==off,'invalid code-page coverage')
    if ent:check(specials>=5 and cd[hashOff-5*32:hashOff-4*32]==hashlib.sha256(ent).digest(),'entitlement hash mismatch')
    for i in range(pages):
        want=cd[hashOff+32*i:hashOff+32*(i+1)];check(want==hashlib.sha256(data[i*page:min(off,(i+1)*page)]).digest(),'invalid signed page '+str(i))
    return f'{len(data)} bytes, macOS 12.0, {len(deps)} system libraries, {pages} SHA-256 pages of {page} bytes, sha256={hashlib.sha256(data).hexdigest()}'

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('arch',choices=CPU);p.add_argument('binary',type=pathlib.Path);a=p.parse_args();print(verify(a.binary,a.arch))
