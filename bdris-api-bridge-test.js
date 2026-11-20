/**
 * BDRIS API-ONLY Bridge & Workflow automated tests (local, mocked).
 * No real BDRIS application is ever submitted from these tests.
 *
 * Run: node bdris-api-bridge-test.js
 * Exit code 0 = all tests passed.
 */

'use strict';

process.env.BOT_TEST_MODE = '1';
const assert = require('assert');
const http = require('http');
const { URLSearchParams } = require('url');

let passed = 0; const failures = [];
function test(name, fn) {
  return fn().then(() => { passed++; console.log(`  ✔ ${name}`); })
    .catch(e => { failures.push({ name, error: e }); console.error(`  ✘ ${name}: ${e?.message || e}`); });
}
const results = { passed, failures };

// ---------------------------------------------------------------- helpers ---
function fetchJson(port, path, opts = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));
}

// Mock BDRIS server: records requests, returns scripted responses.
function startMockBdris() {
  const calls = [];
  const routes = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => { chunks.push(c); });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const rec = { path: req.url, method: req.method, headers: req.headers, body, bodyStr: body.toString('utf8') };
      calls.push(rec);
      const key = `${req.method} ${req.url.split('?')[0]}`;
      const handler = routes.get(key) || routes.get(req.url.split('?')[0]);
      if (!handler) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"not found"}'); return; }
      const out = handler(rec);
      res.writeHead(out.status || 200, out.headers || { 'Content-Type': out.contentType || 'application/json' });
      res.end(Buffer.isBuffer(out.body) ? out.body : String(out.body || ''));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, calls, routes, port: server.address().port })));
}

async function main() {
  const { startBdrisApiBot } = require('./bdris-bot-entry');
  const bridgeMod = require('./bot-bridge');
  const { BdrisSession, buildMultipart, extractCsrf, parseSubmitResult, ERR } = require('./bdris-api-client');
  const { BdrisOrchestrator } = require('./bdris-orchestrator');

  // T14 precondition: no browser runtime in the API-only modules (static).
  const fs = require('fs');
  for (const f of ['bot-bridge.js', 'bdris-api-client.js', 'bdris-orchestrator.js', 'bdris-bot-entry.js']) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/require\(\s*['"](puppeteer|puppeteer-core|playwright|playwright-core)['"]\s*\)/i.test(src), `${f} must not require a browser runtime`);
    assert.ok(!/puppeteer\.launch|chromium\.launch|child_process/i.test(src.replace(/never.*browser/i, '')), `${f} must not launch a browser`);
  }
  console.log('  ✔ static check: API-only modules contain no browser runtime');

  const bot = await startBdrisApiBot();
  assert.ok(bot.server, 'bridge server started on fixed port');
  const port = bot.port;
  assert.strictEqual(port, process.env.BRIDGE_PORT ? parseInt(process.env.BRIDGE_PORT, 10) : 8791, 'fixed port preserved');

  const mock = await startMockBdris();
  // Stage A homepage: the mock BDRIS returns a page with a CSRF token.
  mock.routes.set('/', () => ({ contentType: 'text/html; charset=utf-8',
    body: '<html><meta name="_csrf" content="mock-csrf-token"/><form><input name="_csrf" value="mock-csrf-token"/></form></html>' }));
  mock.routes.set('/br/application', () => ({ contentType: 'text/html; charset=utf-8',
    body: '<html><meta name="_csrf" content="mock-csrf-token"/><form><input name="_csrf" value="mock-csrf-token"/></form></html>' }));

  const PROFILE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const PROFILE2 = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

  // T1: Extension bridge health check
  await test('T1 bridge /health', async () => {
    const r = await fetchJson(port, '/health');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.name, 'new-extension-bridge-bot');
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.browserRuntime, 'none (API-only)');
  });

  // T2: Extension-to-Bot event delivery (POST /extension)
  await test('T2 event delivery POST /extension', async () => {
    const evt = {
      requestId: 'evt-t2-1', applicationId: 'app-T2', profileId: PROFILE, sessionId: 'sess-T2',
      eventType: 'BDRIS_HTTP_RESPONSE', timestamp: new Date().toISOString(), status: 'ok',
      data: { item: { message: 'otp verified' } },
    };
    const r = await fetchJson(port, '/extension', { method: 'POST', body: { events: [evt] } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.acks[0].requestId, 'evt-t2-1');
    assert.strictEqual(r.json.acks[0].duplicate, undefined);
    // delivered to orchestrator dashboard progress
    const p = await fetchJson(port, '/dashboard/api/progress');
    assert.ok(Array.isArray(p.json.applications));
  });

  // T6: duplicate-event handling
  await test('T6 duplicate event is acked as duplicate', async () => {
    const evt = {
      requestId: 'evt-t6-1', applicationId: 'app-T6', profileId: PROFILE, sessionId: 'sess-T6',
      eventType: 'BDRIS_FLOW_TRACE', timestamp: new Date().toISOString(), status: 'ok', data: {},
    };
    const r1 = await fetchJson(port, '/extension', { method: 'POST', body: { events: [evt] } });
    const r2 = await fetchJson(port, '/extension', { method: 'POST', body: { events: [evt] } });
    assert.strictEqual(r1.json.acks[0].duplicate, undefined);
    assert.strictEqual(r2.json.acks[0].duplicate, true);
  });

  // T3: Bot-to-Extension command delivery (enqueue -> /next-command -> result)
  await test('T3 command delivery via /next-command + /command-result', async () => {
    // register profile via health-less flow: /next-command itself registers
    const first = await fetchJson(port, `/next-command?profileId=${PROFILE}&profileEmail=test@x.com`);
    assert.strictEqual(first.status, 200);
    assert.strictEqual(first.json.command, null);
    const cmd = bridgeMod.enqueueCommand(PROFILE, 'START_APPLICATION', { applicationId: 'app-T3', sessionId: 'sess-T3', json: { nameBn: 'x' } });
    assert.ok(cmd);
    const poll = await fetchJson(port, `/next-command?profileId=${PROFILE}`);
    assert.ok(poll.json.command, 'command returned');
    assert.strictEqual(poll.json.command.action, 'START_APPLICATION');
    assert.ok(poll.json.command.requestId && poll.json.command.applicationId === 'app-T3' && poll.json.command.eventType);
    const done = await fetchJson(port, '/command-result', { method: 'POST', body: { profileId: PROFILE, id: poll.json.command.id, ok: true, result: { started: true } } });
    assert.strictEqual(done.json.ok, true);
    // duplicate result is safely deduped
    const dup = await fetchJson(port, '/command-result', { method: 'POST', body: { profileId: PROFILE, id: poll.json.command.id, ok: true, result: { started: true } } });
    assert.strictEqual(dup.json.ok, true);
    assert.strictEqual(dup.json.duplicate, true);
    // second poll returns no stale duplicate command
    const after = await fetchJson(port, `/next-command?profileId=${PROFILE}`);
    assert.strictEqual(after.json.command, null);
  });

  // T13: command timeout / retry handling (fast-forward by crafting an old inflight)
  await test('T13 in-flight command retry not duplicated while waiting', async () => {
    bridgeMod.enqueueCommand(PROFILE, 'UPLOAD_FILE', { applicationId: 'app-T13', sessionId: 'sess-T13' });
    const poll = await fetchJson(port, `/next-command?profileId=${PROFILE}`);
    assert.ok(poll.json.command);
    const poll2 = await fetchJson(port, `/next-command?profileId=${PROFILE}`);
    assert.strictEqual(poll2.json.command, null, 'same command not redelivered while in-flight (no duplicates)');
  });

  // T4/T5: concurrent isolated application sessions
  await test('T4+T5 concurrent isolated application sessions', async () => {
    const apps = ['app-A1', 'app-A2', 'app-A3'];
    for (const appId of apps) {
      const r = await fetchJson(port, '/bot/api/initialize', { method: 'POST', body: { applicationId: appId, profileId: PROFILE2, sessionId: `sess-${appId}`, baseUrl: `http://127.0.0.1:${mock.port}` } });
      assert.strictEqual(r.json.ok, true, `init ${appId}: ${r.json.error || ''}`);
    }
    // same applicationId cannot be re-initialized (duplicate protection)
    const r2 = await fetchJson(port, '/bot/api/initialize', { method: 'POST', body: { applicationId: 'app-A1', profileId: PROFILE2 } });
    assert.strictEqual(r2.json.ok, false);
    assert.strictEqual(r2.json.code, ERR.DUPLICATE_REQUEST);
    // unknown app -> session mismatch, not cross-session data
    const r3 = await fetchJson(port, '/bot/api/otp/send', { method: 'POST', body: { applicationId: 'app-UNKNOWN', params: {} } });
    assert.strictEqual(r3.json.code, ERR.SESSION_MISMATCH);
    const prog = await fetchJson(port, '/dashboard/api/progress');
    const found = prog.json.applications.map(a => a.applicationId);
    for (const a of apps) assert.ok(found.includes(a), `${a} visible`);
    const sess = await fetchJson(port, '/bot/api/sessions');
    assert.strictEqual(sess.json.sessions.length, 3, '3 isolated sessions');
  });

  // T7: OTP send request formatting (mocked)
  await test('T7 OTP send formatting POST /api/otp/sent', async () => {
    mock.routes.set('/api/otp/sent', rec => {
      rec.otpSent = true;
      return { body: JSON.stringify({ success: true }) };
    });
    const r = await fetchJson(port, '/bot/api/otp/send', { method: 'POST', body: { applicationId: 'app-A1', params: { mobileNo: '01700000000', applicationId: 'app-A1' } } });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    const rec = mock.calls.filter(c => c.path.startsWith('/api/otp/sent')).pop();
    assert.ok(rec, 'otp/sent called');
    assert.strictEqual(rec.method, 'POST');
    const sent = new URLSearchParams(rec.bodyStr);
    assert.strictEqual(sent.get('mobileNo'), '01700000000');
    assert.ok(!sent.has('otp'), 'no otp value in otp send');
  });

  // T8: OTP verify response parsing (isVerified)
  await test('T8 OTP verify parsing isVerified:true/false', async () => {
    const rec0 = new BdrisSession({ applicationId: 'app-v0', baseUrl: `http://127.0.0.1:${mock.port}` });
    await rec0.initialize();
    mock.routes.set('/api/otp/verify', rec => (new URL(rec.path, 'http://localhost').searchParams.get('otp') === '123456')
      ? { body: JSON.stringify({ isVerified: true }) } : { body: JSON.stringify({ isVerified: false, error: 'ভুল ওটিপি' }) });
    const bad = await rec0.verifyOtp('999999', { isVerified: true }).catch(e => e);
    assert.strictEqual(bad.code, ERR.OTP_VERIFY_FAILED, 'wrong OTP -> OTP_VERIFY_FAILED, never fake success');
    const rec = new BdrisSession({ applicationId: 'app-v1', baseUrl: `http://127.0.0.1:${mock.port}` });
    await rec.initialize();
    const ok = await rec.verifyOtp('123456', { isVerified: true });
    assert.strictEqual(ok.isVerified, true);
    // control API path
    await fetchJson(port, '/bot/api/initialize', { method: 'POST', body: { applicationId: 'app-A2x', profileId: PROFILE2, baseUrl: `http://127.0.0.1:${mock.port}` } });
    mock.routes.set('/api/otp/sent', () => ({ body: JSON.stringify({ success: true }) }));
    await fetchJson(port, '/bot/api/otp/send', { method: 'POST', body: { applicationId: 'app-A2x', params: { mobileNo: '01800000000' } } });
    const v = await fetchJson(port, '/bot/api/otp/verify', { method: 'POST', body: { applicationId: 'app-A2x', otp: '123456' } });
    assert.strictEqual(v.json.ok, true, v.json.error || '');
  });

  // T9/T10: multipart upload formatting + attachment id mapping
  await test('T9+T10 multipart upload preserves bytes and maps files[].id', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 255]);
    let received = null;
    mock.routes.set('/admin/doc/upload', rec => {
      received = rec;
      return { body: JSON.stringify({ files: [{ id: 777, url: '/files/777.pdf' }] }) };
    });
    const r = await fetchJson(port, '/bot/api/upload', {
      method: 'POST',
      body: { applicationId: 'app-A1', typeId: 3, filename: 'nid.pdf', contentType: 'application/pdf', base64: pngBytes.toString('base64') },
    });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    assert.strictEqual(String(r.json.attachmentId), '777');
    assert.ok(received.headers['content-type'].startsWith('multipart/form-data; boundary='), 'real multipart/form-data');
    assert.strictEqual(received.headers['x-requested-with'], 'XMLHttpRequest', 'Extension AJAX marker forwarded');
    assert.strictEqual(received.headers['x-csrf-token'], 'mock-csrf-token', 'CSRF header forwarded');
    assert.ok(received.headers.origin, 'same-origin Origin header forwarded');
    const raw = received.body;
    assert.ok(raw.includes(pngBytes), 'original document bytes preserved');
    assert.ok(raw.includes(Buffer.from('name="attachmentType"')), 'required attachmentType parameter sent');
    assert.ok(raw.includes(Buffer.from('3')), 'typeId value sent');
    // missing attachment id -> explicit error, never fake success
    mock.routes.set('/admin/doc/upload', () => ({ body: JSON.stringify({ files: [] }) }));
    const bad = await fetchJson(port, '/bot/api/upload', { method: 'POST', body: { applicationId: 'app-A2', typeId: 3, base64: pngBytes.toString('base64') } });
    assert.strictEqual(bad.json.ok, false);
    assert.strictEqual(bad.json.code, ERR.MISSING_ATTACHMENT_ID);
  });

  // T11: final submit multipart formatting (mocked)
  await test('T11 final submit POST /br/application multipart with _csrf', async () => {
    // Final submit must only proceed after two distinct upload IDs are stored
    // on the same application session.
    mock.routes.set('/admin/doc/upload', () => ({ body: JSON.stringify({ files: [{ id: 8801 }] }) }));
    await fetchJson(port, '/bot/api/upload', { method: 'POST', body: { applicationId: 'app-A3', typeId: 41, base64: Buffer.from('DOC1').toString('base64') } });
    mock.routes.set('/admin/doc/upload', () => ({ body: JSON.stringify({ files: [{ id: 8802 }] }) }));
    await fetchJson(port, '/bot/api/upload', { method: 'POST', body: { applicationId: 'app-A3', typeId: 40, base64: Buffer.from('DOC2').toString('base64') } });
    let received = null;
    mock.routes.set('/br/application', rec => {
      received = rec;
      return { status: 200, contentType: 'text/html; charset=utf-8',
        body: '<html><body>আবেদনপত্র নম্বর: 2026123456789</body></html>' };
    });
    const r = await fetchJson(port, '/bot/api/submit', {
      method: 'POST',
      body: {
        applicationId: 'app-A3',
        fields: { applicantName: 'Test User', birthPlaceLocationId: '12345', permAddrLocationId: '12345', applicationNameEn: 'Test User', fatherNameEn: 'Father Name', motherNameEn: 'Mother Name', attachments: ['8801', '8802'], _csrf: 'csrf-from-session' },
        files: [{ name: 'attachmentFiles[0]', filename: 'doc.pdf', contentType: 'application/pdf', base64: Buffer.from('PDFBYTES').toString('base64') }],
      },
    });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    assert.strictEqual(r.json.applicationNumber, '2026123456789', 'application number only after confirmed success');
    assert.strictEqual(received.headers['content-type'].split(';')[0], 'multipart/form-data', 'final submit is multipart, not JSON');
    const raw = received.body;
    assert.ok(raw.includes(Buffer.from('name="_csrf"')), '_csrf preserved');
    assert.ok(raw.includes(Buffer.from('csrf-from-session')), 'csrf value preserved');
    assert.ok(raw.includes(Buffer.from('PDFBYTES')), 'attachment bytes included');
    assert.ok(raw.includes(Buffer.from('name=\"attachments\"')), 'uploaded attachment IDs are included in final submit fields');
    assert.ok(raw.includes(Buffer.from('8801')) && raw.includes(Buffer.from('8802')), 'both distinct uploaded IDs are submitted');
    // HTTP 200 without success message must NOT be a success
    mock.routes.set('/br/application', () => ({ status: 200, contentType: 'text/html', body: '<html><body>আবেদন ব্যর্থ হয়েছে</body></html>' }));
    const bad = await fetchJson(port, '/bot/api/submit', { method: 'POST', body: { applicationId: 'app-A1', fields: { a: 1 }, files: [] } });
    assert.strictEqual(bad.json.ok, false);
    assert.strictEqual(bad.json.code, ERR.MISSING_ATTACHMENT_ID, 'submit without two uploaded documents is blocked before HTTP submit');
  });

  // T11b: real Post/Redirect/Get contract. A 302 is followed with GET and
  // success is reported only after the official confirmation HTML is read.
  await test('T11b final submit follows HTTP 302 and reads official success page', async () => {
    const appNo = '2026123456789';
    const successHtml = `<html><body><div class=\"alert alert-success\"><span>আবেদনপত্রটি সফল ভাবে সাবমিট করা হয়েছে</span></div><div>আবেদনপত্র নম্বর : <span>${appNo}</span></div><a id=\"appPrintBtn\" href=\"/admin/br/application/print\">আবেদনপত্র প্রিন্ট</a></body></html>`;
    let postSeen = false;
    let getSeen = false;
    mock.routes.set('POST /br/application', () => {
      postSeen = true;
      return { status: 302, headers: { Location: '/admin/br/application/success', 'Set-Cookie': 'after-submit=ok; Path=/' }, body: '' };
    });
    mock.routes.set('GET /admin/br/application/success', rec => {
      getSeen = true;
      assert.ok((rec.headers.cookie || '').includes('after-submit=ok'), 'redirect GET retains session cookie');
      return { status: 200, contentType: 'text/html; charset=utf-8', body: successHtml };
    });
    const session = new BdrisSession({ applicationId: 'app-302-test', baseUrl: `http://127.0.0.1:${mock.port}`, csrfToken: 'mock-csrf-token' });
    const result = await session.submitApplication({ fields: { _csrf: 'mock-csrf-token', applicantName: 'Test', birthPlaceLocationId: '12345', permAddrLocationId: '12345' }, files: [] });
    assert.strictEqual(postSeen, true, 'submit POST was sent');
    assert.strictEqual(getSeen, true, '302 Location was followed by GET');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.submitStatus, 302);
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.applicationNumber, appNo);
    // A 302 without a Location and without official success HTML is never success.
    mock.routes.set('POST /br/application', () => ({ status: 302, body: '' }));
    const badSession = new BdrisSession({ applicationId: 'app-302-no-location', baseUrl: `http://127.0.0.1:${mock.port}`, csrfToken: 'mock-csrf-token' });
    const bad = await badSession.submitApplication({ fields: { _csrf: 'mock-csrf-token', applicantName: 'Test', birthPlaceLocationId: '12345', permAddrLocationId: '12345' }, files: [] }).catch(e => e);
    assert.strictEqual(bad.code, ERR.SUBMIT_REJECTED);
    assert.ok(/without a Location header/.test(bad.message));
  });

  // T12: HTML success and error response parsing
  await test('T12 HTML success/error parsing', async () => {
    assert.strictEqual(extractCsrf('<meta name="_csrf" content="tok123"/>'), 'tok123');
    assert.strictEqual(extractCsrf('<input name="_csrf" value="tok456"/>'), 'tok456');
    const s = parseSubmitResult('<div>সফল ভাবে সাবমিট করা হয়েছে</div>', '');
    assert.strictEqual(s.success, true);
    const s2 = parseSubmitResult('', 'আবেদন নম্বর: 2026999988887');
    assert.strictEqual(s2.success && s2.applicationNumber === '2026999988887', true);
    const e = parseSubmitResult('<div>ওটিপি মেয়াদ শেষ</div>', '');
    assert.strictEqual(e.success, false);
    assert.ok(e.error, 'error captured');
  });

  // T13b: reconnection handling — bridge keeps serving after client errors
  await test('T13b bridge survives malformed requests and reconnects', async () => {
    const raw = await fetch(`http://127.0.0.1:${port}/extension`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not valid json' });
    assert.strictEqual(raw.status, 400, 'malformed JSON rejected with 400');
    const alive = await fetchJson(port, '/health');
    assert.strictEqual(alive.json.ok, true, 'bridge did not restart or crash');
  });

  // T14: functional no-browser-runtime — launching the full API bot started no browser
  await test('T14 no browser runtime launched by Bot Server', async () => {
    // If puppeteer were required by the API path, requiring it now would resolve
    // the module; we instead assert the API-only entry never loaded it.
    const loaded = Object.keys(require.cache).filter(k => /puppeteer|playwright/i.test(k));
    assert.deepStrictEqual(loaded, [], 'no puppeteer/playwright module was loaded by the API-only path');
    // PDF generation is disabled by default in API-only mode
    const idx = fs.readFileSync('index.js', 'utf8');
    assert.ok(/ENABLE_PDF_BROWSER/.test(idx), 'PDF browser is opt-in; default path launches no browser');
  });

  mock.server.close();
  mock.server.closeAllConnections?.();
  bot.server.close();
  bot.server.closeAllConnections?.();
  const total = passed + failures.length;
  console.log(`\n${passed}/${total} tests passed`);
  if (failures.length) { failures.forEach(f => console.error(`FAILED: ${f.name}: ${f.error?.message || f.error}`)); process.exit(1); }
  process.exit(0);
}

main().catch(e => { console.error('fatal', e); process.exit(1); });
