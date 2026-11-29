#!/usr/bin/env python3
"""Build only the managed macOS view. No package manager, downloads, system changes or App bundle."""
import argparse
import os
import pathlib
import platform
import shutil
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parents[1] / 'bin'
SOURCES = [HERE / name for name in ['CaptureWindow.m','HotKey.m','ClipboardImage.m','Raster.c']]
ARCH = {'arm64': ('arm64', 'aarch64'), 'x64': ('x86_64', 'x86_64')}
# An explicit, link-time-only allowlist of already-public system exports. No runtime
# library is bundled or loaded dynamically by name in our code. The Carbon umbrella
# reexports HIToolbox; link directly to its actual install-name as the SDK does.
# Objective-C class ownership is intentionally split per the actual framework export
# tables, not inferred from the framework that declares/reexports the class header.
def framework(name, ver):
    return f'/System/Library/Frameworks/{name}.framework/Versions/{ver}/{name}'
LIBRARIES = {
    'AppKit': (framework('AppKit','C'), 'NSAlert NSApplication NSButton NSFont NSImage NSImageView NSMenu NSMenuItem NSOpenPanel NSPasteboard NSScrollView NSTextField NSTextView NSView NSWindow', '_NSModalPanelRunLoopMode _NSPasteboardTypeString'),
    'Foundation': (framework('Foundation','C'), 'NSJSONSerialization NSNumber NSString', ''),
    'CoreGraphics': (framework('CoreGraphics','A'), '', '_kCGColorSpaceSRGB _CGColorSpaceCreateWithName _CGColorSpaceRelease _CGImageGetWidth _CGImageGetHeight _CGImageRelease _CGBitmapContextCreate _CGContextDrawImage _CGContextRelease'),
    'ImageIO': (framework('ImageIO','A'), '', '_CGImageSourceCreateWithData _CGImageSourceGetCount _CGImageSourceGetStatusAtIndex _CGImageSourceCreateImageAtIndex _kCGImageSourceShouldCache'),
    'z': ('/usr/lib/libz.1.dylib','','_crc32 _compress2 _inflateInit_ _inflate _inflateEnd'),
    'CoreFoundation': (framework('CoreFoundation','A'), 'NSArray NSData NSDictionary NSException NSMutableArray NSMutableDictionary NSMutableSet', '_CFRelease _NSRunLoopCommonModes ___CFConstantStringClassReference ___NSArray0__ ___NSDictionary0__'),
    'HIToolbox': ('/System/Library/Frameworks/Carbon.framework/Versions/A/Frameworks/HIToolbox.framework/Versions/A/HIToolbox', '', '_GetApplicationEventTarget _GetEventParameter _InstallEventHandler _RegisterEventHotKey _RemoveEventHandler _UnregisterEventHotKey'),
    'objc': ('/usr/lib/libobjc.A.dylib', 'NSObject', '__objc_empty_cache ___objc_personality_v0 _objc_alloc _objc_alloc_init _objc_autoreleasePoolPop _objc_autoreleasePoolPush _objc_autoreleaseReturnValue _objc_begin_catch _objc_destroyWeak _objc_ehtype_vtable _objc_end_catch _objc_exception_rethrow _objc_terminate _objc_enumerationMutation _objc_loadWeakRetained _objc_msgSend _objc_msgSendSuper2 _objc_msgSend_stret _objc_release _objc_retain _objc_retainAutoreleaseReturnValue _objc_retainAutoreleasedReturnValue _objc_storeStrong _objc_storeWeak _objc_unsafeClaimAutoreleasedReturnValue'),
}
FLAGS = ['-Os','-g0','-fobjc-arc','-fno-common','-Wall','-Wextra','-Wno-unused-parameter','-Wno-undeclared-selector','-Wno-deprecated-declarations','-Werror=implicit-function-declaration']

def stubs(folder):
    for name,(install,classes,syms) in LIBRARIES.items():
        targets='[ x86_64-macos, arm64-macos ]'
        text=f"--- !tapi-tbd\ntbd-version: 4\ntargets: {targets}\ninstall-name: '{install}'\nexports:\n  - targets: {targets}\n"
        for kind,items in [('symbols',syms),('objc-classes',classes)]:
            if items: text+=f"    {kind}: [ {', '.join(items.split())} ]\n"
        (folder/('lib'+name+'.tbd')).write_bytes((text+'...\n').encode('ascii'))

def build(arch,zig,temp):
    apple,zarch=ARCH[arch]; target=zarch+'-macos.12.0'; work=temp/arch;work.mkdir(); exe=work/'CaptureWindow'
    if not zig:
        subprocess.run(['xcrun','--sdk','macosx','clang','-arch',apple,'-mmacosx-version-min=12.0',*FLAGS,*SOURCES,'-framework','AppKit','-framework','Foundation','-framework','Carbon','-framework','CoreGraphics','-framework','ImageIO','-lz','-Wl,-dead_strip','-Wl,-x','-o',exe],check=True)
        subprocess.run(['codesign','--force','--sign','-','--identifier','local.suishouji.managed-view','--timestamp=none',exe],check=True)
        subprocess.run(['codesign','--verify','--strict',exe],check=True)
    else:
        env=dict(os.environ,ZIG_GLOBAL_CACHE_DIR=str(temp/'global-cache'),ZIG_LOCAL_CACHE_DIR=str(temp/'local-cache'))
        ver=subprocess.check_output([zig,'version'],text=True,env=env).strip()
        if ver!='0.13.0': raise SystemExit('Use Zig 0.13.0 for the reviewed cross-link ABI (or use Xcode on macOS).')
        stubs(work); objects=[]
        for src in SOURCES:
            obj=work/(src.stem+'.o');objects.append(obj)
            subprocess.run([zig,'cc','-target',target,*FLAGS,'-Werror','-DSSJ_CROSS=1','-c',src,'-o',obj],env=env,check=True)
        # Supplying an EMPTY permission dictionary also requests an ad-hoc linker
        # signature on Intel (Zig otherwise signs only Apple Silicon). No entitlements
        # are granted. The linker stores a SHA-256 CodeDirectory, not a publisher ID.
        ent=work/'empty-entitlements.plist';ent.write_bytes(b'<?xml version="1.0"?><plist version="1.0"><dict/></plist>')
        cmd=[zig,'build-exe','-target',target,'-OReleaseSmall','-fstrip','--name','CaptureWindow','--entitlements',ent,*objects,'-lc','-L'+str(work),*['-l'+name for name in LIBRARIES],'-femit-bin='+str(exe)]
        subprocess.run(cmd,env=env,check=True)
    from verify import verify
    result=verify(exe,arch); dest=OUT/('darwin-'+arch)/'CaptureWindow'; dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(exe,dest);dest.chmod(0o755)
    print(f'{dest}: {result}')

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--arch',choices=['both',*ARCH],default='both');p.add_argument('--zig',help='Path to a portable Zig 0.13.0 executable (no SDK, no installation).');a=p.parse_args()
    if not a.zig and platform.system()!='Darwin':p.error('Supply --zig on non-macOS hosts; no tools are downloaded automatically.')
    with tempfile.TemporaryDirectory(prefix='ssj-build-') as tmp:
        for arch in ARCH if a.arch=='both' else [a.arch]:build(arch,a.zig,pathlib.Path(tmp))
if __name__=='__main__':main()
