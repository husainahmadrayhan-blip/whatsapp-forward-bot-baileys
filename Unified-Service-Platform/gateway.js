'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const HOST = process.env.PLATFORM_GATEWAY_HOST || '127.0.0.1';
const PORT = Number(process.env.PLATFORM_GATEWAY_PORT || 3401);
const PLATFORM_ORIGIN = process.env.PLATFORM_AUTH_ORIGIN || 'http://127.0.0.1:3400';
function readEnvValue(name) {
  if (process.env[name]) return process.env[name];
  try {
    const text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    const line = text.split(/\r?\n/).map(item => item.replace(/^\uFEFF/, '').trim()).find(item => item.startsWith(name + '='));
    return line ? line.slice(name.length + 1).trim().replace(/^['"]|['"]$/g, '') : '';
  } catch (_) { return ''; }
}
const PLATFORM_INTERNAL_KEY = readEnvValue('PLATFORM_INTERNAL_KEY');

const SERVICES = Object.freeze({
  '/platform/services/make': { target: 'http://127.0.0.1:3000', prefix: '/platform/services/make', aliases: ['/make'] },
  '/platform/services/react-parser': { target: 'http://127.0.0.1:62829', prefix: '/platform/services/react-parser', aliases: ['/react-parser'] }
});

const sessionCache = new Map();
const SESSION_CACHE_MS = 3000;
const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 16, timeout: 60000 });
const MAX_REWRITE_BYTES = 12 * 1024 * 1024;

function parseCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}

function matchService(pathname) {
  const candidates = Object.values(SERVICES).flatMap(service =>
    [service.prefix, ...(service.aliases || [])].map(routePrefix => ({ ...service, routePrefix, publicPrefix: service.prefix }))
  ).sort((a, b) => b.routePrefix.length - a.routePrefix.length);
  return candidates.find(service => pathname === service.routePrefix || pathname.startsWith(service.routePrefix + '/'));
}

function rewriteText(body, prefix) {
  const known = ['/api', '/assets', '/static', '/src', '/fonts', '/image-library',
    '/captcha-lab', '/admin.html', '/otp', '/application-mappings',
    '/health', '/healthz', '/queue', '/logs', '/favicon.ico', '/birth',
    '/images', '/img', '/uploads', '/pdf-images', '/templates'];
  for (const p of known) {
    for (const quote of ['"', "'", '(']) body = body.split(quote + p).join(quote + prefix + p);
  }
  const tick = String.fromCharCode(96);
  for (const p of known) body = body.split(tick + p).join(tick + prefix + p);
  for (const port of ['3000', '62829', '3400', '3401', '8080', '8791', '8792', '8787', '10059']) {
    body = body.split('http://127.0.0.1:' + port).join(prefix);
    body = body.split('http://localhost:' + port).join(prefix);
  }
  return body;
}

function rewriteLocation(value, service) {
  if (!value) return value;
  try {
    const target = new URL(service.target);
    const location = new URL(value, service.target);
    if (location.origin === target.origin) return (service.publicPrefix || service.prefix) + location.pathname + location.search + location.hash;
  } catch (_) {}
  return value;
}

function rewriteSetCookies(value, prefix) {
  if (!value) return value;
  const list = Array.isArray(value) ? value : [value];
  return list.map(cookie => {
    let out = String(cookie).replace(/;\s*Path=([^;]*)/i, (_, path) => {
      const clean = path.startsWith('/') ? path : '/' + path;
      return '; Path=' + (clean === '/' ? prefix + '/' : prefix + clean);
    });
    if (!/;\s*Path=/i.test(out)) out += '; Path=' + prefix + '/';
    return out;
  });
}

function sendError(res, status, message) {
  if (res.headersSent) return res.destroy();
  const body = Buffer.from(message, 'utf8');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(body.length),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

function verifySession(req) {
  const token = parseCookie(req.headers.cookie, 'platform_session');
  if (!token) return Promise.resolve(null);
  const key = crypto.createHash('sha256').update(token).digest('hex');
  const cached = sessionCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.user);

  return new Promise(resolve => {
    const auth = new URL('/api/me', PLATFORM_ORIGIN);
    const request = http.request({ hostname: auth.hostname, port: auth.port || 80, path: auth.pathname,
      method: 'GET', agent: upstreamAgent, headers: { 'Cookie': 'platform_session=' + encodeURIComponent(token),
        'Accept': 'application/json' }, timeout: 3000 }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size <= 16384) chunks.push(chunk); });
      response.on('end', () => {
        if (response.statusCode !== 200 || size > 16384) return resolve(null);
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!data.user || data.user.status !== 'active') return resolve(null);
          sessionCache.set(key, { user: data.user, expiresAt: Date.now() + SESSION_CACHE_MS });
          resolve(data.user);
        } catch (_) { resolve(null); }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
    request.end();
  });
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  try { return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); }
  catch (_) { return false; }
}


function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (_) { reject(Object.assign(new Error('Invalid JSON body'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function platformRequest(pathname, method = 'GET', payload = null, internal = false) {
  return new Promise((resolve, reject) => {
    const target = new URL(pathname, PLATFORM_ORIGIN);
    const body = payload == null ? null : Buffer.from(JSON.stringify(payload), 'utf8');
    const headers = { 'Accept': 'application/json' };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(body.length);
    }
    if (internal) {
      if (!PLATFORM_INTERNAL_KEY) return reject(new Error('Platform internal key is not configured'));
      headers['X-Platform-Key'] = PLATFORM_INTERNAL_KEY;
    }
    const request = http.request({ hostname: target.hostname, port: target.port || 80,
      path: target.pathname + target.search, method, headers, agent: upstreamAgent, timeout: 8000 }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size <= 65536) chunks.push(chunk); });
      response.on('end', () => {
        let data = {};
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
        resolve({ status: response.statusCode || 502, data });
      });
    });
    request.on('timeout', () => request.destroy(new Error('Platform request timed out')));
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

const servicePriceCache = new Map();
async function getServicePricePaisa(code) {
  const cached = servicePriceCache.get(code);
  if (cached && cached.expiresAt > Date.now()) return cached.amount;
  const response = await platformRequest('/api/services', 'GET');
  if (response.status !== 200) throw new Error('Service pricing is unavailable');
  const service = (response.data.services || []).find(item => item.code === code);
  if (!service || !service.enabled) throw new Error('এই সার্ভিসটি বর্তমানে বন্ধ আছে।');
  const amount = Number(service.pricePaisa);
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('সার্ভিসের মূল্য নির্ধারিত নেই।');
  servicePriceCache.set(code, { amount, expiresAt: Date.now() + 5000 });
  return amount;
}

function clearSessionCache(req) {
  const token = parseCookie(req.headers.cookie, 'platform_session');
  if (token) sessionCache.delete(crypto.createHash('sha256').update(token).digest('hex'));
}

async function freshSessionUser(req) {
  clearSessionCache(req);
  return verifySession(req);
}

async function handleMakeWalletApi(req, res, service, url, user) {
  const rest = url.pathname.slice(service.routePrefix.length) || '/';
  if (rest === '/api/balance' && req.method === 'GET') {
    const fresh = await freshSessionUser(req);
    if (!fresh) return sendError(res, 401, 'সেশন শেষ হয়েছে। আবার Login করুন।'), true;
    const paisa = Number(fresh.balancePaisa || 0);
    sendJson(res, 200, { ok: true, balance: paisa / 100, balancePaisa: paisa, central: true });
    return true;
  }

  if (rest === '/api/balance/charge' && req.method === 'POST') {
    sendJson(res, 410, { ok: false, error: 'নতুন Central Wallet Hold/Settle flow ব্যবহার করুন।' });
    return true;
  }

  if (rest === '/api/balance/hold' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (error) { sendJson(res, error.status || 400, { ok: false, error: error.message }); return true; }
    const jobId = String(body.jobId || '').trim().slice(0, 100);
    if (!jobId) { sendJson(res, 400, { ok: false, error: 'Job ID প্রয়োজন।' }); return true; }
    if (!user.id) { sendJson(res, 401, { ok: false, error: 'Platform account যাচাই করা যায়নি।' }); return true; }
    try {
      const amountPaisa = await getServicePricePaisa('make');
      const result = await platformRequest('/api/internal/bot/hold', 'POST', {
        userId: user.id, phone: user.phone, amountPaisa, serviceCode: 'make',
        idempotencyKey: 'web-make:' + user.id + ':' + jobId
      }, true);
      if (result.status !== 200 || !result.data.ok) {
        sendJson(res, result.status, { ok: false, error: result.data.error || 'Wallet Hold করা যায়নি।' });
        return true;
      }
      const fresh = await freshSessionUser(req);
      sendJson(res, 200, { ok: true, holdId: result.data.holdId, jobId,
        balancePaisa: Number(fresh?.balancePaisa ?? Math.max(0, Number(user.balancePaisa || 0) - amountPaisa)),
        balance: Number(fresh?.balancePaisa ?? Math.max(0, Number(user.balancePaisa || 0) - amountPaisa)) / 100 });
    } catch (error) {
      sendJson(res, error.status || 503, { ok: false, error: error.message || 'Central Wallet unavailable' });
    }
    return true;
  }

  if ((rest === '/api/balance/settle' || rest === '/api/balance/release') && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (error) { sendJson(res, error.status || 400, { ok: false, error: error.message }); return true; }
    const holdId = String(body.holdId || '').trim().slice(0, 100);
    const jobId = String(body.jobId || '').trim().slice(0, 100);
    if (!holdId || !user.id) { sendJson(res, 400, { ok: false, error: 'Wallet Hold তথ্য সঠিক নয়।' }); return true; }
    const success = rest.endsWith('/settle');
    try {
      const result = await platformRequest('/api/internal/bot/settle', 'POST', {
        holdId, success, jobId, userId: user.id
      }, true);
      if (result.status !== 200 || !result.data.ok) {
        sendJson(res, result.status, { ok: false, error: result.data.error || 'Wallet update করা যায়নি।' });
        return true;
      }
      const fresh = await freshSessionUser(req);
      const paisa = Number(fresh?.balancePaisa ?? user.balancePaisa ?? 0);
      sendJson(res, 200, { ok: true, status: result.data.status, balancePaisa: paisa, balance: paisa / 100 });
    } catch (error) {
      sendJson(res, error.status || 503, { ok: false, error: error.message || 'Central Wallet unavailable' });
    }
    return true;
  }
  return false;
}

function proxyHttp(req, res, service, url, user) {
  const target = new URL(service.target);
  const rest = url.pathname.slice(service.routePrefix.length) || '/';
  const publicPrefix = service.publicPrefix || service.prefix;
  let forwardedProto = req.headers['x-forwarded-proto'];
  if (!forwardedProto && req.headers.origin) {
    try { forwardedProto = new URL(req.headers.origin).protocol.replace(':', ''); } catch (_) {}
  }
  const headers = { ...req.headers, host: target.host, 'accept-encoding': 'identity',
    'x-forwarded-prefix': publicPrefix, 'x-forwarded-host': req.headers.host || '',
    'x-forwarded-proto': forwardedProto || 'http',
    'x-platform-user-id': String(user?.id || ''),
    'x-platform-user-role': String(user?.role || 'user'), 'x-platform-gateway-key': PLATFORM_INTERNAL_KEY };
  delete headers.connection; delete headers['proxy-connection'];

  const upstream = http.request({ hostname: target.hostname, port: target.port || 80,
    method: req.method, path: rest + url.search, headers, agent: upstreamAgent }, upstreamRes => {
    const responseHeaders = { ...upstreamRes.headers };
    delete responseHeaders['content-encoding'];
    if (responseHeaders.location) responseHeaders.location = rewriteLocation(responseHeaders.location, service);
    if (responseHeaders['set-cookie']) responseHeaders['set-cookie'] = rewriteSetCookies(responseHeaders['set-cookie'], publicPrefix);
    delete responseHeaders['x-frame-options'];

    const contentType = String(responseHeaders['content-type'] || '').toLowerCase();
    const isEventStream = contentType.includes('text/event-stream');
    const isRewriteType = contentType.includes('text/html') || contentType.includes('javascript') || contentType.includes('text/css');

    if (!isRewriteType || isEventStream || req.method === 'HEAD') {
      res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
      upstreamRes.pipe(res);
      return;
    }

    const chunks = []; let total = 0; let streaming = false;
    upstreamRes.on('data', chunk => {
      total += chunk.length;
      if (streaming) { res.write(chunk); return; }
      chunks.push(chunk);
      if (total > MAX_REWRITE_BYTES) {
        streaming = true; delete responseHeaders['content-length'];
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        for (const saved of chunks) res.write(saved);
        chunks.length = 0;
      }
    });
    upstreamRes.on('end', () => {
      if (streaming) return res.end();
      const output = Buffer.from(rewriteText(Buffer.concat(chunks).toString('utf8'), publicPrefix), 'utf8');
      responseHeaders['content-length'] = String(output.length);
      res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
      res.end(output);
    });
  });
  upstream.on('error', error => sendError(res, 502, 'সার্ভিসে সংযোগ করা যাচ্ছে না: ' + error.message));
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}


function isPublicReviewRequest(req,url) {
  if (!String(req.headers.host || '').toLowerCase().endsWith(':10000')) return false;
  const path=url.pathname;
  if (req.method==='GET' && /^\/m\/review\/[A-Za-z0-9_-]{1,64}\/?$/.test(path)) return true;
  if (req.method==='GET' && /^\/api\/m-review\/[A-Za-z0-9_-]{1,64}\/?$/.test(path)) return true;
  if (req.method==='POST' && /^\/api\/m-review\/[A-Za-z0-9_-]{1,64}\/(update|submit)$/.test(path)) return true;
  if (req.method==='GET' && /^\/api\/(make-district-index|make-address-index|pdf-images(?:\/[^/]+)?|pdf-images\/export(?:\.zip)?)$/.test(path)) return true;
  if (req.method==='POST' && path==='/api/brn-office-lookup') return true;
  if (req.method==='POST' && (path==='/api/m/build-real-html' || path==='/api/m/generate-pdf' || path==='/api/generate-pdf' || path==='/api/qr')) return true;
  if (req.method==='GET' && (
    /^\/fonts\/[A-Za-z0-9._-]+$/.test(path) ||
    path==='/govt-logo.png' || path==='/m/review/govt-logo.png' ||
    decodeURIComponent(path)==='/birth Background_page-0001-550K.jpg' ||
    /^\/original-office-images\/[A-Za-z0-9._-]+$/.test(path) ||
    /^\/pdf-images\/[A-Za-z0-9._-]+$/.test(path) ||
    /^\/images\/[A-Za-z0-9._-]+$/.test(path) ||
    path==='/pdf-address-splitter.js'
  )) return true;
  return false;
}

async function isActiveReviewReferer(req) {
  try {
    const referer = new URL(String(req.headers.referer || ''));
    if (referer.host.toLowerCase() !== String(req.headers.host || '').toLowerCase()) return false;
    const match = referer.pathname.match(/^\/m\/review\/([A-Za-z0-9_-]{1,64})\/?$/);
    if (!match) return false;
    const check = await new Promise((resolve) => {
      const request = http.get({ hostname:'127.0.0.1', port:3000,
        path:'/api/m-review/'+encodeURIComponent(match[1]), timeout:3000 }, response => {
        response.resume();
        response.on('end',()=>resolve(response.statusCode===200));
      });
      request.on('timeout',()=>request.destroy());
      request.on('error',()=>resolve(false));
    });
    return check;
  } catch (_) { return false; }
}


function proxyPublicReview(req,res,url) {
  const target=new URL('http://127.0.0.1:3000');
  let forwardedProto='https';
  if (req.headers.origin) {
    try { forwardedProto=new URL(req.headers.origin).protocol.replace(':',''); } catch (_) {}
  }
  const headers={...req.headers,host:target.host,'accept-encoding':'identity',
    'x-forwarded-host':req.headers.host||'','x-forwarded-proto':forwardedProto,'connection':'close'};
  delete headers.cookie;
  delete headers.authorization;
  delete headers['x-platform-user-id'];
  delete headers['x-platform-user-role'];
  delete headers['x-platform-gateway-key'];
  const upstreamPath = url.pathname==='/m/review/govt-logo.png' ? '/govt-logo.png' : url.pathname;
  const upstream=http.request({hostname:target.hostname,port:target.port||80,
    method:req.method,path:upstreamPath+url.search,headers},upstreamRes=>{
      const responseHeaders={...upstreamRes.headers,'cache-control':'no-store','x-content-type-options':'nosniff'};
      delete responseHeaders['set-cookie'];
      res.writeHead(upstreamRes.statusCode||502,responseHeaders);
      upstreamRes.pipe(res);
    });
  upstream.on('error',error=>sendError(res,502,'Review service unavailable: '+error.message));
  req.on('aborted',()=>upstream.destroy());
  req.pipe(upstream);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  if (url.pathname === '/healthz') {
    const body = Buffer.from(JSON.stringify({ ok: true, service: 'unified-service-gateway' }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(body.length), 'Cache-Control': 'no-store' });
    return res.end(body);
  }
  if (isPublicReviewRequest(req,url)) {
    if (!originAllowed(req)) return sendError(res,403,'অননুমোদিত Review Origin।');
    if ((req.method==='POST' && (url.pathname==='/api/m/build-real-html' || url.pathname==='/api/m/generate-pdf' || url.pathname==='/api/generate-pdf' || url.pathname==='/api/qr')) && !(await isActiveReviewReferer(req))) return sendError(res,403,'সক্রিয় Review link প্রয়োজন।');
    return proxyPublicReview(req,res,url);
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return sendError(res, 410, 'পুরোনো Direct API বন্ধ। Unified Platform ব্যবহার করুন।');
  }
  if (url.pathname === '/make' || url.pathname.startsWith('/make/')) {
    res.writeHead(308, { Location: '/#service=make', 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (url.pathname === '/react-parser' || url.pathname.startsWith('/react-parser/')) {
    res.writeHead(308, { Location: '/#service=react-parser', 'Cache-Control': 'no-store' });
    return res.end();
  }
  const service = matchService(url.pathname);
  if (!service) return sendError(res, 404, 'সার্ভিস রুট পাওয়া যায়নি।');
  if (!originAllowed(req)) return sendError(res, 403, 'অননুমোদিত Origin থেকে Request গ্রহণ করা হয়নি।');
  const user = await verifySession(req);
  if (!user) return sendError(res, 401, 'সার্ভিস ব্যবহার করতে Unified Platform-এ Login করুন।');
  if (service.prefix === '/platform/services/make') {
    const handled = await handleMakeWalletApi(req, res, service, url, user);
    if (handled) return;
  }
  proxyHttp(req, res, service, url, user);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(error => sendError(res, 502, 'Gateway error: ' + error.message));
});

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  if (/^\/(api|make|react-parser)(\/|$)/.test(url.pathname)) {
    socket.end('HTTP/1.1 410 Gone\r\nConnection: close\r\n\r\n');
    return;
  }
  const service = matchService(url.pathname);
  if (!service || !originAllowed(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  const user = await verifySession(req);
  if (!user) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
  const target = new URL(service.target);
  const rest = url.pathname.slice(service.routePrefix.length) || '/';
  const upstream = http.request({ hostname: target.hostname, port: target.port || 80,
    path: rest + url.search, method: 'GET', headers: { ...req.headers, host: target.host,
      'x-platform-user-id': String(user.id || ''), 'x-platform-user-role': String(user.role || 'user'),
      'x-platform-gateway-key': PLATFORM_INTERNAL_KEY } });
  upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
    let raw = 'HTTP/1.1 ' + response.statusCode + ' ' + response.statusMessage + '\r\n';
    for (const [key, value] of Object.entries(response.headers)) {
      if (Array.isArray(value)) for (const item of value) raw += key + ': ' + item + '\r\n';
      else raw += key + ': ' + value + '\r\n';
    }
    socket.write(raw + '\r\n');
    if (head && head.length) upstreamSocket.write(head);
    if (upstreamHead && upstreamHead.length) socket.write(upstreamHead);
    upstreamSocket.pipe(socket); socket.pipe(upstreamSocket);
    socket.on('error', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => socket.destroy());
    socket.on('close', () => upstreamSocket.destroy());
    upstreamSocket.on('close', () => socket.destroy());
  });
  upstream.on('response', response => socket.end('HTTP/1.1 ' + response.statusCode + ' ' + response.statusMessage + '\r\nConnection: close\r\n\r\n'));
  upstream.on('error', () => socket.destroy());
  upstream.end();
});

if (require.main === module) server.listen(PORT, HOST, () => console.log('[Unified Gateway] http://' + HOST + ':' + PORT));
module.exports = { SERVICES, matchService, rewriteText, rewriteLocation, rewriteSetCookies, originAllowed, verifySession, server };
