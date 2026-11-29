// Only called when the user asks to use the registered vault; never at Host startup,
// capture time or during batch processing. No vault crawling or Obsidian application launch.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const manual='请用 /suishouji settings 手动选择仓库。';
export function registryFile(platform=process.platform,env=process.env,home=os.homedir()) {
  if(platform==='win32' && env.APPDATA && path.win32.isAbsolute(env.APPDATA))return path.win32.join(env.APPDATA,'obsidian','obsidian.json');
  if(platform==='darwin' && path.posix.isAbsolute(home))return path.posix.join(home,'Library','Application Support','obsidian','obsidian.json');
  throw new Error('找不到本机 Obsidian 配置目录。'+manual);
}
export function registeredVault(file=registryFile()) {
  // Read bounded bytes through one verified descriptor: a FIFO, link or huge file is not a registry.
  let data,fd;
  try {
    const a=fs.lstatSync(file,{bigint:true});if(!a.isFile()||a.size>1048576n)throw Error();
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
    const b=fs.fstatSync(fd,{bigint:true});if(b.dev!==a.dev||b.ino!==a.ino||b.size!==a.size)throw Error();
    const bytes=Buffer.alloc(Number(b.size));for(let pos=0;pos<bytes.length;){const n=fs.readSync(fd,bytes,pos,bytes.length-pos,pos);if(!n)throw Error();pos+=n;}
    const end=fs.fstatSync(fd,{bigint:true});if(end.size!==b.size||end.mtimeNs!==b.mtimeNs)throw Error();
    data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!data?.vaults||typeof data.vaults!=='object'||Array.isArray(data.vaults))throw Error();
  } catch {throw new Error('无法读取 Obsidian 的仓库登记。'+manual);} finally {if(fd!==undefined)fs.closeSync(fd);}
  const entries=Object.values(data.vaults), open=entries.filter(v=>v?.open===true);
  const selected=open.length===1?open[0]:(open.length===0&&entries.length===1?entries[0]:null);
  if(!selected)throw new Error('Obsidian 没有唯一可确定的仓库。'+manual);
  try {
    const p=selected.path;
    if(typeof p!=='string'||!path.isAbsolute(p)||/^[/\\]{2}/.test(p)||/[\x00-\x1f]/.test(p)||p.split(/[\\/]/).includes('..')||p===path.parse(p).root)throw Error();
    if(!fs.lstatSync(p).isDirectory()||!fs.lstatSync(path.join(p,'.obsidian')).isDirectory())throw Error();
    const resolved=fs.realpathSync.native(p);if(/^[/\\]{2}/.test(resolved))throw Error();
    return resolved;
  } catch {throw new Error('登记的仓库不是可用的本地 Obsidian 目录。'+manual);}
}
