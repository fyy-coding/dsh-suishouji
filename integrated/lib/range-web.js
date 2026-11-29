// Short-lived Desktop transport, not a DSH Web/dev server. Only this process and the
// browser get the fragment secret. Never hand the URL (or child_process errors) to a tool.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debuglog } from 'node:util';
import childProcess from 'node:child_process';

const LIMIT = 2 * 1024 * 1024; // untrusted request / individual static asset
const RESULT_LIMIT = 48 * 1024 * 1024; // authenticated, host-produced full state may exceed the input budget
const IDLE_MS = 30 * 60 * 1000, MAX_MS = 2 * 60 * 60 * 1000;
const DEFAULT_DIR = fileURLToPath(new URL('./review-ui/', import.meta.url));
const FILES = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/review.js', 'review.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
];
const ACTIONS = new Map(['state', 'generate', 'cancel', 'apply'].map(action => ['/api/' + action, action]));
const HEADERS = {
  'Cache-Control': 'no-store, private, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()',
  'Connection': 'close',
};
const messages = {
  400: '请求正文须为有效的 UTF-8 JSON 对象。', 403: '无权访问此审阅窗口。',
  404: '此审阅接口不存在。', 405: '请求方法不受支持。', 413: '审阅请求超过 2 MiB。',
  415: '请使用未压缩的 application/json。', 417: '不支持此请求方式。',
  500: '审阅操作未能完成。', 507: '审阅结果过大，请缩小范围后重试。',
};
const errors = {
  REVIEW_ASSETS_UNAVAILABLE: '无法读取审阅页面资源。', REVIEW_LISTEN_FAILED: '无法启动本机审阅服务。',
  REVIEW_BROWSER_OPEN_FAILED: '未能打开系统默认浏览器。', REVIEW_CLOSED: '本次审阅已关闭。',
};
const fault = code => Object.assign(new Error(errors[code]), { code });

// Snapshot only the shipped assets before listening. No request path reaches fs, no
// directory listing, template substitution or vault reads. Reject links and special files.
async function loadAssets(dir) {
  const assets = new Map();
  try {
    if (!(await fs.lstat(dir)).isDirectory()) throw Error();
    for (const [route, name, type] of FILES) {
      const file = path.join(dir, name), before = await fs.lstat(file, { bigint: true });
      if (!before.isFile() || before.size > BigInt(LIMIT)) throw Error();
      const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      try {
        const st = await fd.stat({ bigint: true });
        if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size !== before.size) throw Error();
        const bytes = Buffer.alloc(Number(st.size));
        for (let pos = 0; pos < bytes.length;) {
          const { bytesRead } = await fd.read(bytes, pos, bytes.length - pos, pos);
          if (!bytesRead) throw Error();
          pos += bytesRead;
        }
        const end = await fd.stat({ bigint: true });
        if (st.size !== end.size || st.mtimeNs !== end.mtimeNs) throw Error();
        assets.set(route, { bytes, type });
      } finally { await fd.close(); }
    }
  } catch { throw fault('REVIEW_ASSETS_UNAVAILABLE'); }
  return assets;
}

// The only argument that varies is our own loopback URL. No PATH lookup, shell,
// user-supplied command/URL, or child stdout/stderr. An exit status cannot prove that
// the user actually saw a window; it is just acknowledgement from the OS handler.
function launch(url, signal) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(fault('REVIEW_BROWSER_OPEN_FAILED'));
    if (debuglog('child_process').enabled) { failed(); return; } // Node itself would print the secret argv.
    let exe, args, cwd;
    if (process.platform === 'darwin') {
      exe = '/usr/bin/open'; args = [url]; cwd = '/';
    } else if (process.platform === 'win32' && /^[a-z]:[\\/]/i.test(process.env.SystemRoot || '')) {
      cwd = path.join(process.env.SystemRoot, 'System32'); exe = path.join(cwd, 'rundll32.exe');
      args = ['url.dll,FileProtocolHandler', url];
    } else { failed(); return; }
    const keys = ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)',
      'ProgramData','TEMP','TMP','HOME','TMPDIR','LANG','LC_ALL','__CF_USER_TEXT_ENCODING','AppleLocale'];
    const env = Object.fromEntries(keys.filter(k => typeof process.env[k] === 'string').map(k => [k, process.env[k]]));
    let child;
    try { child = childProcess.spawn(exe, args, { cwd, env, shell: false, windowsHide: true, stdio: 'ignore', signal }); }
    catch { failed(); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} failed(); }, 10000);
    timer.unref();
    child.once('error', () => { clearTimeout(timer); failed(); });
    child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(); else failed(); });
  });
}

function send(res, status, type, bytes) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(bytes) });
  res.end(bytes);
}
const json = 'application/json; charset=utf-8';
const fail = (res, status) => send(res, status, json, JSON.stringify({ error: messages[status] }));
// Reject ambiguous repeated security headers even when Node normally keeps only one.
const single = (req, key) => req.headersDistinct[key]?.length === 1 ? req.headersDistinct[key][0] : undefined;
function authorized(req, expected) {
  const raw = single(req, 'authorization');
  if (!raw || raw.length !== expected.length) return false;
  const bytes = Buffer.from(raw, 'latin1');
  return timingSafeEqual(bytes, expected);
}
async function readBody(req) {
  if (Number(req.headers['content-length']) > LIMIT) throw 413;
  const chunks = []; let length = 0;
  // Preserve the response socket on early return so a chunked oversized request gets 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length; if (length > LIMIT) throw 413;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch { throw 400; }
}

/**
 * dispatch(action, body): JSON value | Promise<JSON value>; undefined is returned as null.
 * onClose(reason): notification AFTER revocation; may abort business work, never awaited.
 * close(): same Promise<void> on every call; disconnects even in-flight HTTP responses;
 * cannot roll back a dispatch already entered. open(): Promise<void>, repeatable while live.
 * ttlMs shortens the hard 2-hour lifetime. Authenticated activity renews the 30-minute idle timer.
 * activity(): boolean, trusted Host-only progress notification before the browser opens.
 */
export async function serveReview({ dispatch, onClose, openBrowser = true, ttlMs = MAX_MS, assetsDir = DEFAULT_DIR } = {}) {
  if (typeof dispatch !== 'function' || (onClose !== undefined && typeof onClose !== 'function') ||
      typeof openBrowser !== 'boolean' || typeof assetsDir !== 'string' || !assetsDir ||
      !Number.isSafeInteger(ttlMs) || ttlMs < 1) throw new TypeError('审阅服务参数无效。');
  const assets = await loadAssets(path.resolve(assetsDir));
  const secret = Buffer.from('Bearer ' + randomBytes(32).toString('base64url'), 'ascii');
  const launcher = new AbortController();
  let host, origin, idle, hard, idleUntil, hardUntil, closing, opening;
  // Check wall time too: the machine/Host may have slept before its timer callbacks run.
  function live() {
    if (!closing) {
      const now = Date.now();
      if (now >= hardUntil) stop('expired');
      else if (now >= idleUntil) stop('idle');
    }
    return !closing;
  }
  const url = () => live() ? origin + '/#' + secret.toString('ascii', 7) : '';
  function touch() {
    idleUntil = Date.now() + IDLE_MS;
    clearTimeout(idle); idle = setTimeout(() => stop('idle'), IDLE_MS); idle.unref();
  }
  async function handle(req, res) {
    if (!live() || single(req, 'host') !== host ||
        (req.headers.origin !== undefined && single(req, 'origin') !== origin) ||
        (req.headers['sec-fetch-site'] !== undefined && !['same-origin','none'].includes(single(req,'sec-fetch-site')))) return fail(res, 403);
    const asset = assets.get(req.url), action = ACTIONS.get(req.url);
    if (!asset && !action) return fail(res, 404);
    if (req.method !== (asset ? 'GET' : 'POST')) return fail(res, 405);
    if (asset) {
      if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) return fail(res, 400);
      return send(res, 200, asset.type, asset.bytes);
    }
    if (single(req, 'origin') !== origin || !authorized(req, secret)) return fail(res, 403);
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(single(req,'content-type') || '') ||
        (req.headers['content-encoding'] !== undefined && single(req,'content-encoding') !== 'identity')) return fail(res, 415);
    let body;
    try { body = await readBody(req); } catch (e) { return fail(res, e === 413 ? 413 : 400); }
    if (!live() || res.destroyed) return;
    touch();
    const result = await dispatch(action, body);
    if (!live() || res.destroyed) return;
    touch();
    const text = JSON.stringify(result === undefined ? null : result);
    if (Buffer.byteLength(text) > RESULT_LIMIT) return fail(res, 507);
    send(res, 200, json, text);
  }
  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 30000, connectionsCheckingInterval: 1000 }, (req, res) => {
    handle(req, res).catch(() => fail(res, 500)); // no exception text, raw packets, URLs or user content in logs
  });
  server.maxConnections = 16;
  server.on('clientError', (_err, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('connect', (_req, socket) => socket.destroy());
  for (const event of ['checkContinue', 'checkExpectation']) server.on(event, (_req, res) => fail(res, 417));
  function stop(reason) {
    if (closing) return closing;
    let done;
    closing = new Promise(resolve => { done = resolve; });
    clearTimeout(idle); clearTimeout(hard); secret.fill(0); assets.clear(); launcher.abort();
    server.close(() => done()); server.closeAllConnections();
    // A failed or reentrant user callback must not delay socket cleanup or cause an unhandled rejection.
    try { Promise.resolve(onClose?.(reason)).catch(() => {}); } catch {}
    return closing;
  }
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => { server.off('error', reject); resolve(); });
    });
  } catch { secret.fill(0); assets.clear(); throw fault('REVIEW_LISTEN_FAILED'); }
  host = '127.0.0.1:' + server.address().port; origin = 'http://' + host;
  server.on('error', () => stop('server-error'));
  const lifetime = Math.min(MAX_MS, ttlMs); hardUntil = Date.now() + lifetime;
  touch(); hard = setTimeout(() => stop('expired'), lifetime); hard.unref(); server.unref();
  async function open() {
    const target = url();
    if (!target) throw fault('REVIEW_CLOSED');
    touch();
    if (!opening) opening = launch(target, launcher.signal).finally(() => { opening = undefined; });
    try { await opening; } catch { throw fault(live() ? 'REVIEW_BROWSER_OPEN_FAILED' : 'REVIEW_CLOSED'); }
    if (!live()) throw fault('REVIEW_CLOSED');
  }
  // Non-enumerable URL avoids accidental exposure via JSON/inspection of a handle. Still private!
  function activity() { if (!live()) return false; touch(); return true; }
  const handleResult = Object.defineProperty({ open, activity, close: () => stop('manual') }, 'url', { get: url });
  if (openBrowser) {
    try { await open(); } catch (e) { await stop('open-failed'); throw e; }
  }
  return handleResult;
}
