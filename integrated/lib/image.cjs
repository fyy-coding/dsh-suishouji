'use strict';

// Host/native wire format, NOT an arbitrary PNG file importer. Native capture re-encodes
// pixels, never attaches source files. Accept one non-interlaced, 8-bit static bitmap;
// reject palettes, extra zlib streams, profiles, arbitrary metadata, and animation.
const { crc32, inflateSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const MAX_PNG_BYTES = 8 * 1024 * 1024, MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_PNG_BYTES / 3);
const MAX_EDGE = 8192, MAX_PIXELS = 16777216, MAX_CHUNKS = 8192;
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS = new Map([[0, 1], [2, 3], [4, 2], [6, 4]]);
const bad = () => new Error('图片不是受支持的静态 PNG，或内容损坏、超过大小限制。');

function validateImagePng(imagePng) {
  if (typeof imagePng !== 'string' || !imagePng.length || imagePng.length > MAX_BASE64_LENGTH || imagePng.length % 4) throw bad();
  // Node's decoder alone accepts URLs, whitespace, nonzero pad bits and ignored suffixes.
  // Exact round-trip both enforces canonical base64 and avoids a huge backtracking regex.
  const bytes = Buffer.from(imagePng, 'base64');
  if (bytes.length > MAX_PNG_BYTES || !bytes.subarray(0, 8).equals(SIGNATURE) || bytes.toString('base64') !== imagePng) throw bad();
  let width, height, stride, count = 0, ended = false;
  const idats = [], seen = new Set();
  for (let at = 8; at < bytes.length;) {
    if (++count > MAX_CHUNKS || bytes.length - at < 12) throw bad();
    const size = bytes.readUInt32BE(at), start = at + 8, end = start + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end)) throw bad();
    const type = bytes.toString('latin1', at + 4, start);
    if (count === 1 && type !== 'IHDR') throw bad();
    if (type === 'IHDR') {
      if (count !== 1 || size !== 13) throw bad();
      width = bytes.readUInt32BE(start); height = bytes.readUInt32BE(start + 4);
      const channels = CHANNELS.get(bytes[start + 9]);
      if (!width || !height || width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS ||
          bytes[start + 8] !== 8 || !channels || bytes[start + 10] || bytes[start + 11] || bytes[start + 12]) throw bad();
      stride = 1 + channels * width;
    } else if (type === 'IDAT') {
      idats.push(bytes.subarray(start, end));
    } else if (type === 'IEND') {
      if (size || !idats.length || end + 4 !== bytes.length) throw bad();
      ended = true;
    } else {
      // Only these bounded, fixed-layout ancillary chunks, once each and before IDAT.
      // In particular never hand compressed text/ICC, APNG chunks or unknown critical
      // chunks to downstream image decoders. The native senders need no ancillary chunks.
      if (idats.length || seen.has(type)) throw bad();
      if (type === 'sRGB') { if (size !== 1 || bytes[start] > 3) throw bad(); }
      else if (type === 'pHYs') { if (size !== 9 || bytes[start + 8] > 1) throw bad(); }
      else if (type === 'gAMA') { if (size !== 4 || !bytes.readUInt32BE(start)) throw bad(); }
      else throw bad();
      seen.add(type);
    }
    at = end + 4;
  }
  if (!ended) throw bad();
  const compressed = idats.length === 1 ? idats[0] : Buffer.concat(idats);
  // maxOutputLength is enforced DURING inflate; allocating based on compressed size or
  // checking after an unconstrained inflate would admit a bomb. At most 64 MiB + 8192
  // filter bytes for RGBA8. Default finish=Z_FINISH checks zlib EOF and Adler-32.
  const expected = stride * height;
  let decoded;
  try { decoded = inflateSync(compressed, { info: true, maxOutputLength: expected }); } catch { throw bad(); }
  if (decoded.engine.bytesWritten !== compressed.length || decoded.buffer.length !== expected) throw bad();
  for (let row = 0; row < expected; row += stride) if (decoded.buffer[row] > 4) throw bad();
  return { bytes, width, height, digest: createHash('sha256').update(bytes).digest('hex') };
}
module.exports = { validateImagePng, MAX_PNG_BYTES, MAX_BASE64_LENGTH, MAX_EDGE, MAX_PIXELS };
