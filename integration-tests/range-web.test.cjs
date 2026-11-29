'use strict';
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const { serveReview } = require('../integrated/lib/range-web.js');
const MiB = 1024 * 1024;
// Fail closed even if a regression tries to launch during an expiry/retry test.
let spawnGuard;
before(() => { spawnGuard = mock.method(childProcess, 'spawn', () => { throw Error('Real child launches are disabled.'); }); });
after(() => spawnGuard.mock.restore());

// All fixtures are invented static bytes and stub dispatches; never open a real browser,
// read a real vault/clipboard, or put a secret URL/token in TAP diagnostics.
function assets(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssj-range-web-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, value] of Object.entries({ 'index.html': '<title>fixture</title>', 'review.js': '// fixture', 'style.css': 'body{}', 'extra.txt': 'not an asset' })) fs.writeFileSync(path.join(dir, name), value);
  return dir;
}
async function start(t, opts = {}) {
  const h = await serveReview({ assetsDir: assets(t), dispatch: () => ({}), openBrowser: false, ...opts });
  const u = new URL(h.url);
  t.after(() => h.close());
  return { h, u };
}
function request(u, route, method = 'GET', headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: route, method, headers, agent: false }, res => {
      const chunks = [];
      res.on('data', x => chunks.push(x)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (Array.isArray(body)) { for (const chunk of body) req.write(chunk); req.end(); } else req.end(body);
  });
}
const auth = u => ({ Origin: u.origin, Authorization: 'Bearer ' + u.hash.slice(1), 'Content-Type': 'application/json' });
const api = (u, action, body = {}, override) => request(u, '/api/' + action, 'POST', { ...auth(u), ...override }, JSON.stringify(body));
function privateResponse(r) {
  assert.match(r.headers['cache-control'], /no-store/); assert.match(r.headers['cache-control'], /private/);
  assert.equal(r.headers['referrer-policy'], 'no-referrer'); assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-security-policy'], /default-src 'none'/); assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-|\*/);
  assert.equal(r.headers['access-control-allow-origin'], undefined); assert.equal(r.headers['set-cookie'], undefined);
}

test('random IPv4 loopback origin; only three static snapshots, never the fragment or dispatch data', async t => {
  let calls = 0;
  const dir = assets(t), { u, h } = await start(t, { assetsDir: dir, dispatch() { calls++; return { private: 'not-static' }; } });
  assert.equal(u.protocol, 'http:'); assert.equal(u.hostname, '127.0.0.1'); assert.ok(Number(u.port) > 0);
  assert.equal(u.pathname, '/'); assert.equal(u.search, ''); assert.ok(/^[A-Za-z0-9_-]{43}$/.test(u.hash.slice(1)));
  assert.equal(Buffer.from(u.hash.slice(1), 'base64url').length, 32);
  assert.ok(!JSON.stringify(h).includes(u.hash.slice(1))); assert.ok(!Object.keys(h).includes('url'));
  // No file reads or substitutions after startup.
  fs.writeFileSync(path.join(dir, 'index.html'), 'changed');
  for (const [route, type, content] of [['/', 'text/html', '<title>fixture</title>'], ['/review.js', 'text/javascript', '// fixture'], ['/style.css', 'text/css', 'body{}']]) {
    const r = await request(u, route); privateResponse(r); assert.equal(r.status, 200);
    assert.ok(r.headers['content-type'].startsWith(type)); assert.ok(r.text === content);
    assert.ok(!r.text.includes(u.hash.slice(1)) && !r.text.includes('not-static'));
  }
  for (const route of ['/index.html', '/extra.txt', '/?filter=notes', '/api/unknown', '/review.js?x=1']) {
    const r = await request(u, route); privateResponse(r); assert.equal(r.status, 404);
  }
  assert.equal(calls, 0);
});

test('only the exact host/origin/bearer/POST+JSON combination reaches each dispatch', async t => {
  const seen = [];
  const { u } = await start(t, { dispatch: async (action, body) => { await Promise.resolve(); seen.push(action); return { action, body }; } });
  const good = auth(u);
  for (const [route, method, headers, status] of [
    ['/', 'GET', { Host: 'localhost:' + u.port }, 403], ['/', 'GET', { Origin: 'null' }, 403],
    ['/', 'GET', { 'Sec-Fetch-Site': 'cross-site' }, 403], ['/', 'POST', good, 405],
    ['/api/state', 'GET', good, 405], ['/api/state', 'OPTIONS', good, 405],
    ['/api/state', 'POST', { Authorization: good.Authorization, 'Content-Type': 'application/json' }, 403],
    ['/api/state', 'POST', { ...good, Origin: [u.origin, u.origin] }, 403],
    ['/api/state', 'POST', { ...good, Origin: 'http://localhost:' + u.port }, 403],
    ['/api/apply', 'POST', { ...good, Host: u.hostname }, 403],
    ['/api/generate', 'POST', { Origin: u.origin, 'Content-Type': 'application/json' }, 403],
    ['/api/generate', 'POST', { ...good, Authorization: 'Bearer ' + 'A'.repeat(43) }, 403],
    ['/api/state', 'POST', { ...good, Authorization: [good.Authorization, good.Authorization] }, 403],
    ['/api/state', 'POST', { ...good, 'Content-Type': 'text/plain' }, 415],
    ['/api/state', 'POST', { ...good, 'Content-Encoding': 'gzip' }, 415],
    ['/api/state', 'POST', { ...good, Expect: '100-continue' }, 417],
  ]) {
    const r = await request(u, route, method, headers, method === 'POST' ? '{}' : '');
    privateResponse(r); assert.equal(r.status, status); assert.ok(!r.text.includes(u.hash.slice(1)));
  }
  assert.equal(seen.length, 0);
  for (const action of ['state', 'generate', 'cancel', 'apply', 'state']) {
    const body = { example: '范围甲' }; const r = await api(u, action, body, { 'Content-Type': 'application/json; charset=UTF-8' });
    privateResponse(r); assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.text), { action, body });
  }
  assert.deepEqual(seen, ['state', 'generate', 'cancel', 'apply', 'state']);
  const { u: other } = await start(t);
  assert.ok(other.hash !== u.hash && other.port !== u.port);
  assert.equal((await api(other, 'state', {}, { Authorization: good.Authorization })).status, 403);
});

test('UTF-8 JSON objects and bounded requests including chunked bodies; larger authenticated responses allowed', async t => {
  let calls = 0;
  const { u } = await start(t, { dispatch: (_, b) => { calls++; return { n: b.text?.length || 0, ...(b.larger ? { data: 'x'.repeat(3 * MiB) } : {}) }; } });
  const go = (body, headers = {}) => request(u, '/api/state', 'POST', { ...auth(u), ...headers }, body);
  for (const b of ['{} extra', 'null', '[]', 'true', '', Buffer.from([123,34,0xff,34,58,48,125])]) assert.equal((await go(b)).status, 400);
  assert.equal(calls, 0);
  const s = 'x'.repeat(2 * MiB - Buffer.byteLength('{"text":""}'));
  const r = await go(JSON.stringify({ text: s })); assert.equal(r.status, 200); assert.equal(JSON.parse(r.text).n, s.length);
  assert.equal((await go('', { 'Content-Length': 2 * MiB + 1 })).status, 413);
  assert.equal((await go([Buffer.alloc(MiB), Buffer.alloc(MiB), Buffer.alloc(1)], { 'Transfer-Encoding': 'chunked' })).status, 413);
  assert.equal(calls, 1);
  const large = await api(u, 'state', { larger: true }); assert.equal(large.status, 200); assert.equal(JSON.parse(large.text).data.length, 3 * MiB);
});

test('business failure cannot echo exception details; undefined is JSON null and a too-large reply is explicit', async t => {
  const { u } = await start(t, { dispatch(action) {
    if (action === 'state') throw Error('sensitive fixture details');
    if (action === 'generate') return { data: 'c'.repeat(48 * MiB) };
    if (action === 'cancel') return { error: '受控业务提示' };
  } });
  const r = await api(u, 'state'); assert.equal(r.status, 500); privateResponse(r); assert.ok(!r.text.includes('sensitive'));
  const big = await api(u, 'generate'); assert.equal(big.status, 507); assert.match(JSON.parse(big.text).error, /缩小范围/);
  assert.equal(JSON.parse((await api(u, 'cancel')).text).error, '受控业务提示');
  assert.equal((await api(u, 'apply')).text, 'null');
});

test('explicit close is idempotent and promptly disconnects active work; onClose can re-enter', async t => {
  let entered, finish, h; const started = new Promise(ok => { entered = ok; }); const reasons = [];
  const session = await start(t, { dispatch: () => { entered(); return new Promise(ok => { finish = ok; }); }, onClose(reason) { reasons.push(reason); return h.close(); } });
  h = session.h;
  const disconnected = assert.rejects(api(session.u, 'generate'), e => e.code === 'ECONNRESET' || e.code === 'EPIPE');
  await started;
  const c = h.close(); assert.equal(h.close(), c); assert.equal(h.url, ''); assert.equal(await c, undefined); await disconnected;
  assert.deepEqual(reasons, ['manual']); await assert.rejects(h.open(), { code: 'REVIEW_CLOSED' });
  await assert.rejects(request(session.u, '/'), { code: 'ECONNREFUSED' });
  finish({ late: true });
});

test('only authenticated activity renews idle time; no activity can prolong the maximum lifetime', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });
  const minute = 60000, closures = [];
  const { u, h } = await start(t, { onClose: reason => closures.push(reason) });
  t.mock.timers.tick(20 * minute); assert.equal((await api(u, 'state')).status, 200);
  t.mock.timers.tick(20 * minute); assert.ok(h.activity());
  t.mock.timers.tick(20 * minute); assert.equal((await request(u, '/')).status, 200);
  assert.equal((await api(u, 'activity')).status, 404);
  assert.equal((await api(u, 'state', {}, { Authorization: 'invalid' })).status, 403);
  t.mock.timers.tick(10 * minute); await h.close(); assert.deepEqual(closures, ['idle']);
  const short = await start(t, { ttlMs: 90, onClose: reason => closures.push(reason) });
  t.mock.timers.tick(89); assert.ok(short.h.activity()); assert.equal((await api(short.u, 'state')).status, 200);
  t.mock.timers.tick(1); assert.equal(short.h.activity(), false); await short.h.close(); assert.deepEqual(closures, ['idle', 'expired']);
  const suspended = await start(t, { ttlMs: 300, onClose: reason => closures.push(reason) });
  t.mock.timers.setTime(Date.now() + 301); // wall clock moved; timer queue did not run
  await assert.rejects(suspended.h.open(), { code: 'REVIEW_CLOSED' });
  assert.equal(suspended.h.url, ''); await suspended.h.close(); assert.deepEqual(closures, ['idle', 'expired', 'expired']);
});

test('bad options and missing/nonregular/oversized static assets fail before listening or calling user code', async t => {
  let calls = 0;
  const options = { assetsDir: assets(t), dispatch() { calls++; }, onClose() { calls++; }, openBrowser: false };
  for (const bad of [{ dispatch: null }, { onClose: 0 }, { ttlMs: NaN }, { ttlMs: 0 }, { openBrowser: 1 }]) await assert.rejects(serveReview({ ...options, ...bad }), TypeError);
  await assert.rejects(serveReview({ ...options, assetsDir: path.join(options.assetsDir, 'missing') }), { code: 'REVIEW_ASSETS_UNAVAILABLE' });
  const file = path.join(options.assetsDir, 'review.js'); fs.writeFileSync(file, Buffer.alloc(2 * MiB + 1));
  await assert.rejects(serveReview(options), { code: 'REVIEW_ASSETS_UNAVAILABLE' });
  fs.unlinkSync(file); fs.mkdirSync(file); await assert.rejects(serveReview(options), { code: 'REVIEW_ASSETS_UNAVAILABLE' });
  assert.equal(calls, 0);
});

test('mocked fixed OS handler only: retry manual opens, clean up failed auto-open, never surface launch arguments', { skip: !['win32','darwin'].includes(process.platform) }, async t => {
  let succeed = false, count = 0, lastOrigin;
  const flags = [];
  t.mock.method(childProcess, 'spawn', (exe, args, opts) => {
    const u = new URL(args.at(-1)); lastOrigin = u.origin; count++;
    // Store booleans, not the URL or argv, for diagnostic safety.
    flags.push(u.hostname === '127.0.0.1' && u.pathname === '/' && !u.search && /^#[A-Za-z0-9_-]{43}$/.test(u.hash) &&
      opts.shell === false && opts.stdio === 'ignore' && (process.platform === 'darwin' ? exe === '/usr/bin/open' && args.length === 1 :
        path.isAbsolute(exe) && path.basename(exe) === 'rundll32.exe' && path.basename(opts.cwd) === 'System32' && args.length === 2 && args[0] === 'url.dll,FileProtocolHandler'));
    const child = new EventEmitter(); child.kill = () => {};
    queueMicrotask(() => { if (!succeed) child.emit('error', Error('sensitive fixture arguments')); child.emit('close', succeed ? 0 : 1); });
    return child;
  });
  const { h, u } = await start(t); assert.equal(count, 0);
  await assert.rejects(h.open(), { code: 'REVIEW_BROWSER_OPEN_FAILED', message: '未能打开系统默认浏览器。' });
  assert.equal((await api(u, 'state')).status, 200);
  succeed = true; await Promise.all([h.open('ignored'), h.open()]); assert.equal(count, 2); assert.ok(lastOrigin === u.origin);
  succeed = false; const reasons = [];
  await assert.rejects(serveReview({ dispatch() {}, assetsDir: assets(t), onClose: r => reasons.push(r) }), { code: 'REVIEW_BROWSER_OPEN_FAILED', message: '未能打开系统默认浏览器。' });
  await assert.rejects(request(new URL(lastOrigin), '/'), { code: 'ECONNREFUSED' });
  assert.deepEqual(reasons, ['open-failed']); assert.equal(count, 3); assert.ok(flags.every(Boolean));
});
