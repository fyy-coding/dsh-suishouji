'use strict';
// KeyStroke::parse and clipboard HTML source extraction adapted from FastCapture
// (c) 2026 Cocioaba Cornel, MIT. See LICENSE/NOTICE.md.
const modifiers = {ctrl:'Ctrl',control:'Ctrl',alt:'Alt',option:'Alt',shift:'Shift',cmd:'Command',command:'Command',win:'Super',windows:'Super',super:'Super'};
function defaultKey(platform=process.platform) { return platform === 'darwin' ? 'Command+Alt+N' : 'Ctrl+Alt+N'; }
function parseKey(text, platform=process.platform) {
  const parts = String(text).toLowerCase().split('+').map(x=>x.trim());
  const key=parts.pop(), seen=new Set();
  const error=()=>{throw Error('快捷键需为修饰键 + 字母、数字、Space 或 F1–F24，例如 '+defaultKey(platform));};
  if(!parts.length || !/^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4])|space)$/.test(key)) error();
  for(const x of parts){ if(!Object.hasOwn(modifiers,x)) error(); const m=modifiers[x]; if(!m||seen.has(m)||(m==='Command' && platform!=='darwin')||(m==='Super' && platform==='darwin')) error(); seen.add(m); }
  return [...['Ctrl','Alt','Shift','Super','Command'].filter(x=>seen.has(x)),key==='space'?'Space':key.toUpperCase()].join('+');
}
module.exports={parseKey,defaultKey};
