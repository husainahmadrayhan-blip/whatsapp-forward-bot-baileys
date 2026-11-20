/**
 * Live-flow simulation for the user-supplied V153 React-parser JSON.
 * Full Stage A→E with a real image document upload and a user-supplied OTP.
 * BDRIS responses are MOCKED (identical to the real server's observed shapes);
 * NO real application is submitted by this script.
 *
 * Run: node user-json-flow-test.js
 */

'use strict';

process.env.BOT_TEST_MODE = '1';
const assert = require('assert');
const http = require('http');
const testAppJson = require('./test-fixture-json');
const { parseSubmitResult, ERR } = require('./bdris-api-client');

let passed = 0; const failures = [];
function test(name, fn) {
  return fn().then(() => { passed++; console.log(`  ✔ ${name}`); })
    .catch(e => { failures.push({ name, error: e }); console.error(`  ✘ ${name}: ${e?.message || e}`); });
}

function startMockBdris() {
  const calls = []; const routes = new Map(); let cookies = 'JSESSIONID=mock-session-0001; XSRF-TOKEN=xsrf-1';
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const rec = { path: req.url, method: req.method, headers: req.headers, body, bodyStr: body.toString('utf8') };
      calls.push(rec);
      const handler = routes.get(`${req.method} ${req.url.split('?')[0]}`) || routes.get(req.url.split('?')[0]);
      if (!handler) { res.writeHead(404); res.end('not found'); return; }
      const out = handler(rec) || {};
      if (out.setCookie) cookies = out.setCookie;
      res.writeHead(out.status || 200, { ...(out.headers || { 'Content-Type': out.contentType || 'application/json' }), 'Set-Cookie': cookies });
      res.end(Buffer.isBuffer(out.body) ? out.body : String(out.body || ''));
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, calls, routes, port: server.address().port })));
}

// A real 2x2 PNG (valid image bytes — proves "any image" upload works).
const PNG_IMAGE = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000002000000020806000000f4783bf2' +
  '0000001d4944415478da63fcffff3f03251998a8060a00a45e03e6000300f0ff2a' +
  'dc9c8f0000000049454e44ae426082', 'hex');

async function main() {
  const { BdrisSession } = require('./bdris-api-client');
  const { validate, applicationToSubmitFields } = require('./bdris-application-validator');
  const { BdrisOrchestrator } = require('./bdris-orchestrator');
  const events = [];
  const orchestrator = new BdrisOrchestrator({ emitEvent: async e => { events.push(e); } });

  const mock = await startMockBdris();
  const base = `http://127.0.0.1:${mock.port}`;
  const routes = mock.routes;
  // Realistic behaviour: homepage issues CSRF + cookies.
  routes.set('/', () => ({ contentType: 'text/html; charset=utf-8', setCookie: 'JSESSIONID=live-sim-1; XSRF-TOKEN=t1', body: '<html><meta name="_csrf" content="csrf-home-1"/></html>' }));
  routes.set('/api/otp/sent', rec => (rec.headers.cookie && rec.headers['x-csrf-token'])
    ? { setCookie: 'JSESSIONID=live-sim-2; XSRF-TOKEN=t2', body: JSON.stringify({ success: true, smsSent: true }) }
    : { body: JSON.stringify({ error: 'missing session' }) });
  // OTP must be the one "supplied by the user" in this run.
  const USER_OTP = '427913'; // simulates the SMS code the user reads from their phone
  routes.set('/api/otp/verify', rec => (rec.bodyStr.includes(`"otp":"${USER_OTP}"`))
    ? { setCookie: 'JSESSIONID=live-sim-3', body: JSON.stringify({ isVerified: true }) }
    : { body: JSON.stringify({ isVerified: false, error: 'ভুল ওটিপি' }) });
  routes.set('/admin/doc/upload', rec => (rec.headers['content-type'] || '').startsWith('multipart/form-data')
    ? { body: JSON.stringify({ files: [{ id: 555001, url: '/files/555001.png' }] }) }
    : { status: 400, body: JSON.stringify({ error: 'multipart required' }) });
  routes.set('/br/application', rec => (rec.body.includes(Buffer.from('555001')) && rec.bodyStr.includes('name="_csrf"'))
    ? { status: 200, contentType: 'text/html; charset=utf-8', body: '<html><body>আবেদন সফলভাবে সাবমিট করা হয়েছে। আবেদনপত্র নম্বর: 2026123456789</body></html>' }
    : { status: 200, contentType: 'text/html', body: '<html>আবেদন ব্যর্থ হয়েছে</html>' });

  const APP = 'app-USER-JSON-001';
  const json = { ...testAppJson, mobile: '01797546040' }; // OTP delivery mobile (user's own)

  await test('A: validation of the supplied JSON (this exact schema)', async () => {
    const rep = validate(json);
    assert.strictEqual(rep.ok, true, JSON.stringify(rep.blockingErrors));
    const f = applicationToSubmitFields(json, {});
    assert.strictEqual(f.childOrder, '01');
    assert.strictEqual(f.permAddrWardInCityCorp, '73');
    assert.strictEqual(f.birthPlaceLocationId, '2003475');
    assert.strictEqual(f.permAddrLocationId, '5689');
  });

  const rec = { appJson: json };
  await test('A: isolated session initialize', async () => {
    const r = await orchestrator.initialize({ applicationId: APP, profileId: 'prof-user-1', sessionId: 'sess-user-1', baseUrl: base });
    assert.strictEqual(r.ok, true);
    orchestrator.setApplicationJson(APP, json);
  });

  await test('B: OTP send to the user mobile (01797546040)', async () => {
    const r = await orchestrator.sendOtp(APP, { mobileNo: '01797546040' });
    assert.strictEqual(r.ok, true);
    assert.ok(events.some(e => e.eventType === 'otp-requested' && e.status === 'ok'));
  });

  await test('C: OTP verify with the USER-SUPPLIED code 427913', async () => {
    const wrong = await orchestrator.verifyOtp(APP, '000000').catch(e => e);
    assert.strictEqual(wrong.code, ERR.OTP_VERIFY_FAILED, 'wrong OTP must fail');
    const r = await orchestrator.verifyOtp(APP, USER_OTP);
    assert.strictEqual(r.isVerified, true);
  });

  await test('D: image document upload (real PNG bytes, typeId 3)', async () => {
    const r = await orchestrator.uploadDocument(APP, {
      data: PNG_IMAGE, filename: 'birth-proof.png', contentType: 'image/png', typeId: 3,
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.attachmentId, '555001');
    assert.strictEqual(r.url, '/files/555001.png');
    assert.strictEqual(r.typeId, '3');
  });

  await test('E: final submit (mapped fields + attachment 555001 + _csrf)', async () => {
    const fields = applicationToSubmitFields(json, { attachmentIds: { 3: '555001' } });
    const r = await orchestrator.submitApplication(APP, fields, [
      { name: 'attachmentFiles[0]', filename: 'birth-proof.png', contentType: 'image/png', data: PNG_IMAGE },
    ]);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.applicationNumber, '2026123456789', 'official application number only after success');
  });

  await test('dashboard progress shows all 8 stages + application number, no secrets', async () => {
    const view = orchestrator.getProgress().applications.find(a => a.applicationId === APP);
    assert.strictEqual(view.currentStage, 'final-submit-completed');
    assert.strictEqual(view.applicationNumber, '2026123456789');
    assert.strictEqual(view.stages.filter(s => s.done).length, 8);
    // No secrets: no OTP value, no csrf token, no cookie content in the view.
    const viewText = JSON.stringify(view);
    assert.ok(!/[0-9]{4,8}\s*OTP/i.test(viewText) && !viewText.includes('csrf-') && !viewText.includes('JSESSIONID'));
  });

  mock.server.close(); mock.server.closeAllConnections?.();
  console.log(`\n${passed}/${passed + failures.length} live-flow simulation tests passed`);
  if (failures.length) { failures.forEach(f => console.error(`FAILED: ${f.name}: ${f.error?.message || f.error}`)); process.exit(1); }
  process.exit(0);
}

main().catch(e => { console.error('fatal', e); process.exit(1); });
