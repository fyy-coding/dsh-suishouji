'use strict';

// Keep the wall-clock fields the draft recorded. Converting its offset to the current
// machine's zone (or UTC) would change the leaf on retries after travel or a DST change.
const leaf = /^(\d{4}-\d\d-\d\d) (\d\d：\d\d：\d\d) 随手记-草稿(?:-([2-9]|[1-9]\d+))?\.md$/u;
function isDatedNoteName(name) {
  if (typeof name !== 'string' || name.length > 64) return false;
  const m = leaf.exec(name);
  return !!m && m[0] === name && Number.isSafeInteger(Number(m[3] || '1')) &&
    Number.isFinite(Date.parse(`${m[1]}T${m[2].replaceAll('：', ':')}Z`));
}
// `created` was validated by render before opening the vault. Never accept user titles as paths.
function datedNoteName(created, ordinal = 1) {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new RangeError('笔记文件名序号超出范围。');
  return `${created.slice(0, 10)} ${created.slice(11, 19).replaceAll(':', '：')} 随手记-草稿${ordinal === 1 ? '' : '-' + ordinal}.md`;
}
module.exports = { datedNoteName, isDatedNoteName };
