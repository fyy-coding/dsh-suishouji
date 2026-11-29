'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {normalizeBatchOptions,validateCandidateLimit}=require('../integrated/lib/batch-options.cjs');

test('DSH options preserve existing defaults and strictly accept boolean + bounded integer',()=>{
  assert.deepEqual(normalizeBatchOptions(),{batchAiEnabled:true,batchCandidateLimit:200});
  for(const n of [1,6,199,200]) assert.deepEqual(normalizeBatchOptions({batchCandidateLimit:n,batchAiEnabled:false}),{batchAiEnabled:false,batchCandidateLimit:n});
  for(const n of [null,false,'1',0,201,1.5,Infinity,NaN]) assert.throws(()=>validateCandidateLimit(n),RangeError);
  for(const v of [null,0,1,'false',{}]) assert.throws(()=>normalizeBatchOptions({batchAiEnabled:v}),TypeError);
});
