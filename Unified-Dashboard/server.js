'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const billing = require('./billing_store');

const PORT = Number(process.env.UNIFIED_DASHBOARD_PORT || 8080);
const HOST = process.env.UNIFIED_DASHBOARD_HOST || '0.0.0.0';
const HOME = fs.readFileSync(path.join(__dirname, 'index.html'));

const SERVICES = {
  '/digitaldokaan': { target: 'http://127.0.0.1:3001', prefix: '/digitaldokaan', rewrite: true, adminOnly: false },
  '/make': { target: 'http://127.0.0.1:3000', prefix: '/make', rewrite: true, adminOnly: false },
  '/parser': { target: 'http://127.0.0.1:62829', prefix: '/parser', rewrite: true, adminOnly: false },
  '/v153': { target: 'http://127.0.0.1:8791', prefix: '/v153', rewrite: true, adminOnly: true },
  '/bot-admin': { target: 'http://127.0.0.1:8787', prefix: '/bot-admin', rewrite: true, adminOnly: true },
  '/review': { target: 'http://127.0.0.1:10059', prefix: '/review', rewrite: true, adminOnly: false }
};

function sendError(res, code, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(message);
}

function sendJson(res, code, obj) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function matchService(pathname) {
  return Object.entries(SERVICES)
    .sort((a, b) => b[0].length - a[0].length)
    .find(([prefix]) => pathname === prefix || pathname.startsWith(prefix + '/'));
}

function rewriteText(text, prefix) {
  const known = ['/api','/assets','/fonts','/image-library','/captcha-lab','/admin.html','/otp','/application-mappings','/health','/queue','/logs','/favicon.ico'];
  for (const p of known) {
    for (const quote of ['"', "'", '(']) text = text.split(quote + p).join(quote + prefix + p);
  }
  for (const port of ['3000','62829','8791','8792','8787','10059']) {
    text = text.split('http://127.0.0.1:' + port).join('');
    text = text.split('http://localhost:' + port).join('');
  }
  const tick = String.fromCharCode(96);
  for (const p of known) text = text.split(tick + p).join(tick + prefix + p);
  return text;
}

function proxy(req, res, service, pathname, search) {
  const target = new URL(service.target);
  let rest = pathname.slice(service.prefix.length) || '/';
  if (service.prefix === '/dashboard' && rest === '/') rest = '/logs';
  const options = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    method: req.method,
    path: rest + search,
    headers: { ...req.headers, host: target.host, 'accept-encoding': 'identity' }
  };
  delete options.headers['content-length'];
  const transport = target.protocol === 'https:' ? https : http;
  const upstream = transport.request(options, upstreamRes => {
    const headers = { ...upstreamRes.headers };
    delete headers['content-length'];
    delete headers['content-encoding'];
    if (headers.location) {
      try {
        const loc = new URL(headers.location, service.target);
        if (loc.origin === target.origin) headers.location = service.prefix + loc.pathname + loc.search + loc.hash;
      } catch (_) {}
    }
    const type = String(headers['content-type'] || '');
    const textType = type.includes('text/html') || type.includes('javascript') || type.includes('text/css') || type.includes('application/json');
    if (service.rewrite && textType) {
      const chunks = [];
      upstreamRes.on('data', c => chunks.push(c));
      upstreamRes.on('end', () => {
        let body = Buffer.concat(chunks).toString('utf8');
        if (!type.includes('application/json')) body = rewriteText(body, service.prefix);
        const out = Buffer.from(body);
        headers['content-length'] = String(out.length);
        res.writeHead(upstreamRes.statusCode || 502, headers);
        res.end(out);
      });
    } else {
      res.writeHead(upstreamRes.statusCode || 502, headers);
      upstreamRes.pipe(res);
    }
  });
  upstream.on('error', e => sendError(res, 502, 'Service unavailable: ' + e.message));
  req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + req.headers.host);
  const isAdmin = billing.isAdminRequest(req);

  if (url.pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, service: 'unified-dashboard', pricing: billing.PRICING, isAdmin });
  }

  if (url.pathname === '/api/billing/status' && req.method === 'GET') {
    const userId = url.searchParams.get('userId') || 'default';
    const summary = billing.getSummary(userId);
    return sendJson(res, 200, {
      ok: true,
      isAdmin,
      pricing: summary.pricing,
      wallet: summary.wallet,
      recentEvents: isAdmin ? summary.recentEvents : summary.recentEvents.filter(e => e.userId === summary.wallet.userId).slice(0, 10),
      allWallets: isAdmin ? summary.allWallets : undefined
    });
  }

  if (url.pathname === '/api/billing/admin-login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const expected = String(process.env.BILLING_ADMIN_TOKEN || process.env.ADMIN_PANEL_TOKEN || 'ADMIN-CHANGE-ME').trim();
    if (!token || token !== expected) return sendJson(res, 401, { ok: false, error: 'INVALID_ADMIN_TOKEN' });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'billing_admin=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400'
    });
    return res.end(JSON.stringify({ ok: true, isAdmin: true }));
  }

  if (url.pathname === '/api/billing/topup' && req.method === 'POST') {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: 'ADMIN_REQUIRED' });
    const body = await readJsonBody(req);
    const out = billing.topupUser(body.userId || 'default', body.amount, body.note, 'admin');
    return sendJson(out.ok ? 200 : 400, out);
  }

  if (url.pathname === '/api/billing/charge' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const kind = body.kind === 'submit_success' ? 'submit_success' : 'print_success';
    const out = billing.chargeAction(body.userId || 'default', kind, {
      refKey: body.refKey || '',
      service: body.service || 'ui',
      detail: body.detail || ''
    });
    return sendJson(out.ok ? 200 : 402, out);
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(HOME);
  }

  const found = matchService(url.pathname);
  if (!found) return sendError(res, 404, 'Not found');
  const [prefix, service] = found;
  if (service.adminOnly && !isAdmin) {
    return sendError(res, 403, 'Forbidden: Bot Control / Admin access is restricted to Admin only.');
  }
  proxy(req, res, service, url.pathname, url.search);
});

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://' + req.headers.host);
  const found = matchService(url.pathname);
  if (!found) return socket.destroy();
  const [, service] = found;
  if (service.adminOnly && !billing.isAdminRequest(req)) return socket.destroy();
  const target = new URL(service.target);
  let rest = url.pathname.slice(service.prefix.length) || '/';
  const upstream = http.request({
    hostname: target.hostname,
    port: target.port,
    path: rest + url.search,
    method: 'GET',
    headers: { ...req.headers, host: target.host }
  });
  upstream.on('upgrade', (res, upstreamSocket, upstreamHead) => {
    let response = 'HTTP/1.1 ' + res.statusCode + ' ' + res.statusMessage + '\r\n';
    for (const [k, v] of Object.entries(res.headers)) response += k + ': ' + v + '\r\n';
    socket.write(response + '\r\n');
    if (upstreamHead && upstreamHead.length) socket.write(upstreamHead);
    upstreamSocket.pipe(socket).pipe(upstreamSocket);
  });
  upstream.on('error', () => socket.destroy());
  upstream.end();
});

server.listen(PORT, HOST, () => console.log('[UNIFIED DASHBOARD] http://' + HOST + ':' + PORT));
process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
