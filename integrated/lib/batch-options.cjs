'use strict';

// DSH-owned preferences only. Never merge them into the native window's settings.json.
const MAX_BATCH_CANDIDATES = 200;
const DEFAULT_BATCH_OPTIONS = Object.freeze({ batchAiEnabled: true, batchCandidateLimit: MAX_BATCH_CANDIDATES });
const AI_DISABLED = 'DSH 插件配置已关闭批量 AI 整理；不会发送摘录。仍可正常记录和保存。';

function validateCandidateLimit(value = MAX_BATCH_CANDIDATES) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_BATCH_CANDIDATES) {
    throw new RangeError(`batchCandidateLimit must be an integer from 1 to ${MAX_BATCH_CANDIDATES}`);
  }
  return value;
}
function normalizeBatchOptions({ batchAiEnabled = DEFAULT_BATCH_OPTIONS.batchAiEnabled, batchCandidateLimit } = {}) {
  if (typeof batchAiEnabled !== 'boolean') throw new TypeError('batchAiEnabled must be a boolean');
  return { batchAiEnabled, batchCandidateLimit: validateCandidateLimit(batchCandidateLimit) };
}
module.exports = { MAX_BATCH_CANDIDATES, DEFAULT_BATCH_OPTIONS, AI_DISABLED, normalizeBatchOptions, validateCandidateLimit };
