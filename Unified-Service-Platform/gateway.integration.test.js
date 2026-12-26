'use strict';
const http = require('http');
const assert = require('node:assert/strict');

process.env.PLATFORM_AUTH_ORIGIN = 'http://127.0.0.1:3404';
process.env.PLATFORM_INTERNAL_KEY = 'gateway-test-key';
const gateway = require('./gateway');

let balancePaisa = 1000;
let nextHold = 1;
const holds = new Map();
const idempotency = new Map();

function json(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const auth = http.createServer(async (req, res) => {
  try {
    if (req.url === '/api/services' && req.method === 'GET') {
      return json(res, 200, { services: [{ code: 'make', enabled: true, pricePaisa: 400 }] });
    }
    if (req.url === '/api/me' && req.method === 'GET') {
      const valid = String(req.headers.cookie || '').includes('platform_session=unit-test-session');
      if (!valid) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { ok: true, user: { id: 900001, phone: '01700000001', status: 'active', role: 'user', balancePaisa } });
    }
    if (req.url === '/api/internal/bot/hold' && req.method === 'POST') {
      if (req.headers['x-platform-key'] !== 'gateway-test-key') return json(res, 403, { ok: false, error: 'bad key' });
      const body = await readBody(req);
      if (idempotency.has(body.idempotencyKey)) return json(res, 200, { ok: true, ...holds.get(idempotency.get(body.idempotencyKey)) });
      if (balancePaisa < body.amountPaisa) return json(res, 402, { ok: false, error: 'Insufficient balance' });
      balancePaisa -= body.amountPaisa;
      const holdId = 'test-hold-' + nextHold++;
      const hold = { holdId, status: 'held', amountPaisa: body.amountPaisa, userId: body.userId };
      holds.set(holdId, hold);
      idempotency.set(body.idempotencyKey, holdId);
      return json(res, 200, { ok: true, ...hold });
    }
    if (req.url === '/api/internal/bot/settle' && req.method === 'POST') {
      if (req.headers['x-platform-key'] !== 'gateway-test-key') return json(res, 403, { ok: false, error: 'bad key' });
      const body = await readBody(req);
      const hold = holds.get(body.holdId);
      if (!hold) return json(res, 404, { ok: false, error: 'Hold not found' });
      if (body.userId !== hold.userId) return json(res, 403, { ok: false, error: 'Wallet owner mismatch' });
      if (hold.status === 'held') {
        if (body.success) hold.status = 'settled';
        else { hold.status = 'released'; balancePaisa += hold.amountPaisa; }
      }
      return json(res, 200, { ok: true, status: hold.status });
    }
    return json(res, 404, { error: 'not found' });
  } catch (error) { return json(res, 500, { error: error.message }); }
});

function listen(server, port) {
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
}
function close(server) { return new Promise(resolve => server.close(() => resolve())); }
function request(method, path, cookie, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const headers = { Origin: 'http://127.0.0.1:3403' };
    if (cookie) headers.Cookie = cookie;
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(data.length); }
    const req = http.request({ hostname: '127.0.0.1', port: 3403, path, method, headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
        resolve({ status: response.statusCode, headers: response.headers, data: parsed, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  await listen(auth, 3404);
  await listen(gateway.server, 3403);
  const cookie = 'platform_session=unit-test-session';
  try {
    assert.equal((await request('GET', '/platform/services/make/')).status, 401, 'no session must be rejected');
    assert.equal((await request('GET', '/platform/services/make/', cookie)).status, 200, 'Make Server should proxy with session');
    assert.equal((await request('GET', '/platform/services/react-parser/', cookie)).status, 200, 'React Parser should proxy with session');
    const legacyMake = await request('GET', '/make/', cookie);
    assert.equal(legacyMake.status, 308, 'legacy Make URL must redirect to Unified shell');
    assert.equal(legacyMake.headers.location, '/#service=make');
    const legacyParser = await request('GET', '/react-parser/', cookie);
    assert.equal(legacyParser.status, 308, 'legacy Parser URL must redirect to Unified shell');
    assert.equal(legacyParser.headers.location, '/#service=react-parser');
    assert.equal((await request('GET', '/api/balance', cookie)).status, 410, 'legacy direct API must be blocked');
    assert.equal((await request('GET', '/platform/services/data-store/', cookie)).status, 404, 'Data Store must not be routed');

    let result = await request('GET', '/platform/services/make/api/balance', cookie);
    assert.equal(result.status, 200);
    assert.equal(result.data.balance, 10);

    const hold1 = await request('POST', '/platform/services/make/api/balance/hold', cookie, { jobId: 'job-1' });
    assert.equal(hold1.status, 200);
    assert.equal(hold1.data.balance, 6);
    const duplicate = await request('POST', '/platform/services/make/api/balance/hold', cookie, { jobId: 'job-1' });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.holdId, hold1.data.holdId);
    assert.equal(duplicate.data.balance, 6, 'duplicate job must not debit twice');

    const settled = await request('POST', '/platform/services/make/api/balance/settle', cookie, { holdId: hold1.data.holdId, jobId: 'job-1' });
    assert.equal(settled.status, 200);
    assert.equal(settled.data.status, 'settled');
    assert.equal(settled.data.balance, 6);

    const hold2 = await request('POST', '/platform/services/make/api/balance/hold', cookie, { jobId: 'job-2' });
    assert.equal(hold2.status, 200);
    const released = await request('POST', '/platform/services/make/api/balance/release', cookie, { holdId: hold2.data.holdId, jobId: 'job-2' });
    assert.equal(released.status, 200);
    assert.equal(released.data.status, 'released');
    assert.equal(released.data.balance, 6);

    const hold3 = await request('POST', '/platform/services/make/api/balance/hold', cookie, { jobId: 'job-3' });
    assert.equal(hold3.status, 200);
    const insufficient = await request('POST', '/platform/services/make/api/balance/hold', cookie, { jobId: 'job-4' });
    assert.equal(insufficient.status, 402);

    console.log('PASS: gateway auth, both service proxies, Data Store exclusion, central balance, Hold/Settle/Release, idempotency, insufficient-balance gate');
  } finally {
    await close(gateway.server);
    await close(auth);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
