'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const load=import('../integrated/lib/range-session.js');
test('whole local creation days, Monday boundary, leap day and explicit inclusive dates',async()=>{
  const {parseRange}=await load;const monday=new Date(2024,0,1,0,1);const check=(query,from,to)=>assert.deepEqual(parseRange(query,monday),{from,to});
  check('今天','2024-01-01','2024-01-01');check('昨天','2023-12-31','2023-12-31');check('上周','2023-12-25','2023-12-31');check('本周','2024-01-01','2024-01-01');check('最近7天','2023-12-26','2024-01-01');check('2024-02-29','2024-02-29','2024-02-29');
  for(const sep of [' ',' 至 ','到','..'])check('2024-02-29'+sep+'2024-03-01','2024-02-29','2024-03-01');
});
test('malformed or reverse ranges cannot silently become today',async()=>{
  const {parseRange,checkDates}=await load;for(const q of ['','2025-02-29','2024-02-30','0000-01-01','2024-01-02 2024-01-01','2024-07-01T00:00:00Z','明年以前','最近0天'])assert.throws(()=>parseRange(q));
  for(const v of [undefined,null,NaN,{},['2024-01-01']])assert.throws(()=>checkDates(v,'2024-01-01'));
});
