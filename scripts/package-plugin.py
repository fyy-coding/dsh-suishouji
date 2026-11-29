"""Create a normal npm tarball (incl. POSIX executable modes on Windows) + sources.
Usage: python scripts/package-plugin.py [--windows-test | --source-only]
The test bundle is deliberately NOT a release artifact. No install/build scripts.
"""
import argparse, gzip, hashlib, io, json, os, re, tarfile, tempfile, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PKG = ROOT / 'integrated'
DIST = ROOT / 'dist'
VERSION = json.loads((PKG/'package.json').read_bytes())['version']
assert re.fullmatch(r'\d+\.\d+\.\d+', VERSION)
NATIVE = ['bin/win32-x64/CaptureWindow.exe', 'bin/darwin-arm64/CaptureWindow', 'bin/darwin-x64/CaptureWindow']
OMIT = {'.git', '__pycache__', '.pytest_cache', '.DS_Store', 'node_modules', '.cache', 'cache', 'build', 'dist'}

def walk(base):
    if base.is_file():
        if base.is_symlink(): raise ValueError(f'linked file: {base}')
        yield base
        return
    if not base.is_dir(): raise ValueError(f'missing: {base}')
    for root, dirs, files in os.walk(base, followlinks=False):
        dirs[:] = sorted(n for n in dirs if n not in OMIT)
        if any((Path(root)/n).is_symlink() for n in dirs): raise ValueError(f'linked dir in {root}')
        for name in sorted(files):
            p = Path(root) / name
            if name in OMIT or p.suffix in {'.pyc','.pdb','.tmp'}: continue
            if p.is_symlink() or not p.is_file(): raise ValueError(f'not a plain file: {p}')
            yield p

def sha(b): return hashlib.sha256(b).hexdigest()

def install_bundle(test):
    native = NATIVE[:1] if test else NATIVE
    spec = json.loads((PKG/'package.json').read_bytes())
    assert not any(k in spec for k in ['scripts','optionalDependencies'])
    assert spec.get('dependencies') == {'@deepseek-ai/schemastery': '~3.19.0'}
    files = {'package.json': (PKG/'package.json').read_bytes()}
    for name in spec['files']:
        if name=='bin': continue
        for p in walk(PKG/name): files[p.relative_to(PKG).as_posix()] = p.read_bytes()
    for n in native:
        p = PKG/n
        if p.is_symlink() or p.stat().st_size<4096 or p.stat().st_size>4*1024*1024: raise ValueError(f'invalid helper: {p}')
        data = p.read_bytes()
        assert data[:2]==b'MZ' if n.endswith('.exe') else data[:4]==b'\xcf\xfa\xed\xfe'
        files[n]=data
    key='lib/native-hashes.json'; hashes=(json.dumps({n:sha(files[n]) for n in sorted(native)},indent=2)+'\n').encode()
    files[key]=hashes
    if not test: (PKG/key).write_bytes(hashes)
    out=(ROOT/'build'/'plugin-test'/'integrated-windows-test.tgz') if test else DIST/f'suishouji-dsh-integrated-{VERSION}.tgz'
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as stage:
        temp=Path(stage)/'bundle.tgz'
        with temp.open('wb') as raw, gzip.GzipFile(filename='',fileobj=raw,mode='wb',mtime=0) as gz, tarfile.open(fileobj=gz,mode='w',format=tarfile.USTAR_FORMAT) as tar:
            for n,data in sorted(files.items()):
                ti=tarfile.TarInfo('package/'+n);ti.mode=0o755 if n in native else 0o644;ti.size=len(data);tar.addfile(ti,io.BytesIO(data))
        with tarfile.open(temp,'r:gz') as tar:
            assert len(tar.getmembers())==len(files)
            for ti in tar:
                n=ti.name.removeprefix('package/'); assert ti.isfile() and tar.extractfile(ti).read()==files[n]
                assert ti.mode==(0o755 if n in native else 0o644)
        os.replace(temp,out)
    print(out.name,out.stat().st_size,sha(out.read_bytes()))
    return out

def source():
    entries=['integrated','integration-tests','scripts/package-plugin.py','vendor/fastcapture','docs/UPSTREAM-INTEGRATED.md','docs/DSH-INTEGRATED-VALIDATION.md','LICENSE','obsidian-merge']
    entries += [p.relative_to(ROOT).as_posix() for p in (ROOT/'.github/workflows').glob('integrated-*.yml')]
    files={p.relative_to(ROOT).as_posix():p for entry in entries for p in walk(ROOT/entry)}
    # This workspace also retains the independent v1 product. Ship only the
    # integrated-project landing page; a released checkout uses its root README.
    landing=ROOT/'docs/REPOSITORY.md'
    files['README.md']=landing if landing.is_file() else ROOT/'README.md'
    files['.gitignore']=ROOT/'integrated/repository.gitignore'
    files['.gitattributes']=ROOT/'integrated/repository.gitattributes'
    out=DIST/f'suishouji-dsh-integrated-{VERSION}-source.zip';DIST.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DIST) as stage:
        tmp=Path(stage)/'source.zip'
        with zipfile.ZipFile(tmp,'w',compression=zipfile.ZIP_DEFLATED) as z:
            for rel,p in sorted(files.items()):
                info=zipfile.ZipInfo('Suishouji/'+rel,(1980,1,1,0,0,0)); info.create_system=3
                info.external_attr=(0o100755 if rel.startswith('integrated/bin/') else 0o100644)<<16;info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,p.read_bytes())
        with zipfile.ZipFile(tmp) as z:
            assert len(z.infolist())==len(files)
            for rel,p in files.items(): assert z.read('Suishouji/'+rel)==p.read_bytes()
        os.replace(tmp,out)
    print(out.name,out.stat().st_size,sha(out.read_bytes()))
    return out

if __name__=='__main__':
    p=argparse.ArgumentParser();g=p.add_mutually_exclusive_group();g.add_argument('--windows-test',action='store_true');g.add_argument('--source-only',action='store_true');g.add_argument('--bundle-only',action='store_true');args=p.parse_args()
    if not args.source_only: install_bundle(args.windows_test)
    if not args.windows_test and not args.bundle_only: source()
