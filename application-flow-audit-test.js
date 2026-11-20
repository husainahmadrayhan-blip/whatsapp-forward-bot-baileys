/**
 * Complete application-flow audit test (React Parser → JSON → validation →
 * Bridge → Orchestrator → BDRIS API stages, all BDRIS responses mocked).
 * Fixture: the supplied birth registration information (verbatim).
 * No real BDRIS application is submitted.
 *
 * Run: node application-flow-audit-test.js
 */

'use strict';

process.env.BOT_TEST_MODE = '1';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const { FIXTURE_TEXT } = require('./test-fixture-text');

let passed = 0; const failures = [];
function test(name, fn) {
  return fn().then(() => { passed++; console.log(`  ✔ ${name}`); })
    .catch(e => { failures.push({ name, error: e }); console.error(`  ✘ ${name}: ${e?.message || e}`); });
}

function startMockBdris() {
  const calls = []; const routes = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const rec = { path: req.url, method: req.method, headers: req.headers, body, bodyStr: body.toString('utf8') };
      calls.push(rec);
      const handler = routes.get(`${req.method} ${req.url.split('?')[0]}`) || routes.get(req.url.split('?')[0]);
      if (!handler) { res.writeHead(404); res.end('{"error":"not found"}'); return; }
      const out = handler(rec);
      res.writeHead(out.status || 200, out.headers || { 'Content-Type': out.contentType || 'application/json' });
      res.end(Buffer.isBuffer(out.body) ? out.body : String(out.body || ''));
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, calls, routes, port: server.address().port })));
}

function post(port, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(r => r.json().then(json => ({ status: r.status, json })));
}

async function main() {
  const { convert, resolveGeoAddress, isEmptyValue, normalizeDigits } = require('./text_to_json');
  const { validate, applicationToSubmitFields, isBlank } = require('./bdris-application-validator');
  const { startBdrisApiBot } = require('./bdris-bot-entry');
  const { BdrisSession, parseSubmitResult, ERR } = require('./bdris-api-client');
  const { BdrisOrchestrator } = require('./bdris-orchestrator');

  const bot = await startBdrisApiBot();
  const port = bot.port;
  const mock = await startMockBdris();
  mock.routes.set('/', () => ({ contentType: 'text/html; charset=utf-8', body: '<html><meta name="_csrf" content="mock-csrf-token"/></html>' }));
  const baseUrl = `http://127.0.0.1:${mock.port}`;
  const APP = 'app-TANJILA-001';
  const PROFILE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

  // 1. Formatted text parsing
  let parsed;
  await test('1 formatted text parsing end-to-end', async () => {
    const r = convert(FIXTURE_TEXT);
    assert.ok(r.json && !r.error, r.error || '');
    parsed = r.json;
    // No "Not provided" may leak into any schema field
    const flat = JSON.stringify(parsed.person) + JSON.stringify(parsed.father) + JSON.stringify(parsed.mother) + JSON.stringify(parsed.permanentAddress);
    assert.ok(!flat.includes('Not provided'), 'blank markers must not enter schema fields');
  });

  // 2. Bangla/English names
  await test('2 Bangla+English names preserved (child, father, mother)', async () => {
    assert.strictEqual(parsed.person.firstNameBn, 'তানজিলা আক্তার');
    assert.strictEqual(parsed.person.firstNameEn, 'TANJILA AKTER');
    assert.strictEqual(parsed.father.nameBn, 'মো: ইব্রাহীম সিপাই');
    assert.strictEqual(parsed.father.nameEn, 'MD EBRAHIM SAPHI');
    assert.strictEqual(parsed.mother.nameBn, 'রেশমা বেগম');
    assert.strictEqual(parsed.mother.nameEn, 'RESMA BEGUM');
  });

  // 3. Dates
  await test('3 date extraction dd/mm/yyyy', async () => {
    assert.strictEqual(parsed.person.birthDate, '29/07/2008');
    assert.strictEqual(parsed.father.birthDate, '');
    assert.strictEqual(parsed.mother.birthDate, '');
  });

  // 4. Parent separation + identifiers
  await test('4 father/mother separation, NID vs BRN vs ID Number', async () => {
    assert.strictEqual(parsed.father.nid, '5536081127');
    assert.strictEqual(parsed.mother.nid, '2386101105');
    assert.strictEqual(parsed.father.brn, '');
    assert.strictEqual(parsed.mother.brn, '');
    assert.strictEqual(parsed.father.nationality, '1');
    assert.strictEqual(parsed.mother.nationality, '1');
  });

  // 5. Address extraction + child order + gender
  await test('5 address extraction, child order, gender', async () => {
    assert.strictEqual(parsed.person.childOrder, '01');
    assert.strictEqual(parsed.person.gender, 'FEMALE');
    for (const g of ['birthPlace', 'permanentAddress', 'presentAddress']) {
      const a = parsed[g];
      assert.strictEqual(a.division, 'ঢাকা');
      assert.strictEqual(a.district, 'মাদারীপুর');
      assert.strictEqual(a.upazila, 'শিবচর');
      assert.strictEqual(a.union, 'শিরুয়াইল');
      assert.strictEqual(a.ward, '06');
      assert.strictEqual(a.postOfficeBn, 'হাট শিরুয়াইল');
      assert.strictEqual(a.postOfficeEn, 'HAT SHIRUAIL');
      assert.strictEqual(a.villageBn, 'পশ্চিম কাকৈর');
      assert.strictEqual(a.villageEn, 'Paschim Kakoir');
      assert.strictEqual(a.houseRoadBn, '');
    }
  });

  // 7. Geo data validation (IDs from Geo Data, never guessed)
  await test('7 geo IDs resolved from Geo Data (district/upazila/union)', async () => {
    assert.strictEqual(parsed.birthPlace.geo.resolved, true);
    assert.strictEqual(parsed.birthPlace.geo.districtId, 31);
    assert.strictEqual(parsed.birthPlace.geo.upazilaId, 374);
    assert.strictEqual(parsed.birthPlace.geo.unionId, 2003475);
    // wrong union name must NOT be guessed
    const bad = resolveGeoAddress({ country: '1', district: 'মাদারীপুর', upazila: 'শিবচর', union: 'শিরুয়াইল-ভুল' });
    assert.strictEqual(bad.geo.resolved, false);
    assert.ok(bad.geo.unmatched.includes('union'));
  });

  // 6. JSON schema validation + missing-field report
  let report, submitFields;
  await test('6 JSON validation report with missing-field detection', async () => {
    report = validate(parsed);
    assert.strictEqual(report.ok, true, JSON.stringify(report.blockingErrors));
    const byStatus = {};
    for (const f of report.fields) byStatus[f.status] = (byStatus[f.status] || 0) + 1;
    assert.ok(byStatus.missingFromData > 0, 'blank optional fields must be reported');
    const blankFields = report.fields.filter(f => f.status === 'missingFromData').map(f => `${f.group}.${f.field}`);
    for (const expected of ['root.person.nid', 'father.brn', 'father.birthDate', 'mother.brn', 'mother.birthDate', 'birthPlace.houseRoadBn']) {
      assert.ok(blankFields.some(f => f === expected), `expected blank report for ${expected}`);
    }
    // mandatory-missing behaviour: child name blank must block with exact field
    const bad = validate({ ...parsed, person: { ...parsed.person, firstNameBn: '' } });
    assert.strictEqual(bad.ok, false);
    assert.ok(bad.blockingErrors.some(e => e.includes('person.firstNameBn')));
    // optional blank must NOT block
    const opt = validate({ ...parsed, birthPlace: { ...parsed.birthPlace, postCode: '' } });
    assert.strictEqual(opt.ok, true);
    assert.ok(report.warnings.some(w => w.includes('NID')), 'child NID kept in extra and warned');
  });

  // submit payload generation (multipart field names from verified DOM ids)
  await test('11 submit payload generation from validated JSON', async () => {
    submitFields = applicationToSubmitFields(parsed, { attachmentIds: { 3: 777 } });
    assert.strictEqual(submitFields.firstNameBn, 'তানজিলা আক্তার');
    assert.strictEqual(submitFields.fatherNameBn, 'মো: ইব্রাহীম সিপাই');
    assert.strictEqual(submitFields.fatherGender, 'MALE');
    assert.strictEqual(submitFields.motherGender, 'FEMALE');
    assert.strictEqual(submitFields.birthPlaceLocationId, '2003475');
    assert.strictEqual(submitFields.permAddrDist, 'মাদারীপুর');
    assert.strictEqual(submitFields.attachment_3, '777');
    assert.strictEqual(submitFields._csrf, undefined, 'csrf injected by session, not by JSON');
  });

  // 8. React → Bot Bridge: POST /bot/api/application with the fixture text
  await test('8 formatted text → Bridge control API (isolation preserved)', async () => {
    const r = await post(port, '/bot/api/application', { applicationId: APP, profileId: PROFILE, sessionId: 'sess-1', text: FIXTURE_TEXT, baseUrl });
    assert.strictEqual(r.json.ok, true, r.json.error || JSON.stringify(r.json.report?.blockingErrors || []));
    assert.strictEqual(r.json.source, 'text');
    assert.ok(r.json.report.ok);
    // missing mandatory text → clear error, nothing invented
    const bad = await post(port, '/bot/api/application', { applicationId: 'app-bad-1', profileId: PROFILE, text: 'বাংলা নাম: শুধু নাম\n' });
    assert.strictEqual(bad.json.ok, false);
    assert.ok(bad.json.error.includes('person.firstNameEn') || bad.json.error.includes('person.birthDate'));
  });

  // 9. Session isolation across concurrent parser requests
  await test('9 concurrent parser requests keep isolated sessions', async () => {
    const jobs = [1, 2, 3, 4].map(i => post(port, '/bot/api/application', {
      applicationId: `app-conc-${i}`, profileId: PROFILE, sessionId: `sess-${i}`, text: FIXTURE_TEXT, baseUrl,
    }));
    const results = await Promise.all(jobs);
    results.forEach((r, i) => assert.strictEqual(r.json.ok, true, `app-conc-${i + 1}: ${r.json.error}`));
    const s = await fetch(`http://127.0.0.1:${port}/bot/api/sessions`).then(r => r.json());
    for (const i of [1, 2, 3, 4]) assert.ok(s.sessions.some(x => x.applicationId === `app-conc-${i}`));
    // each session only sees its own appJson
    assert.notStrictEqual(bot.orchestrator.getApplicationJson('app-conc-1'), bot.orchestrator.getApplicationJson('app-conc-2'));
  });

  // 10. OTP send formatting with the application's mobile
  await test('10 OTP send uses the application mobile (mocked)', async () => {
    let otpReq = null;
    mock.routes.set('/api/otp/sent', rec => { otpReq = rec; return { body: JSON.stringify({ success: true }) }; });
    const r = await post(port, '/bot/api/otp/send', { applicationId: APP, params: { mobileNo: normalizeDigits('01797546040') } });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    assert.ok(otpReq, 'otp/sent called');
    assert.ok(otpReq.bodyStr.includes('01797546040'));
  });

  // 11. OTP verify parsing
  await test('11 OTP verify isVerified parsing (mocked)', async () => {
    mock.routes.set('/api/otp/verify', rec => rec.bodyStr.includes('"otp":"123456"')
      ? { body: JSON.stringify({ isVerified: true }) } : { body: JSON.stringify({ isVerified: false, error: 'ভুল ওটিপি' }) });
    const r = await post(port, '/bot/api/otp/verify', { applicationId: APP, otp: '123456' });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    const bad = await post(port, '/bot/api/otp/verify', { applicationId: APP, otp: '000000' });
    assert.strictEqual(bad.json.ok, false);
    assert.strictEqual(bad.json.code, ERR.OTP_VERIFY_FAILED);
  });

  // 12. Multipart document upload (mocked)
  await test('12 multipart upload + attachment mapping (mocked)', async () => {
    let up = null;
    mock.routes.set('/admin/doc/upload', rec => { up = rec; return { body: JSON.stringify({ files: [{ id: 9001, url: '/files/9001.pdf' }] }) }; });
    const bytes = Buffer.from('DOCUMENT-BYTES-ছবি', 'utf8');
    const r = await post(port, '/bot/api/upload', { applicationId: APP, typeId: 3, filename: 'doc.pdf', contentType: 'application/pdf', base64: bytes.toString('base64') });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    assert.strictEqual(r.json.attachmentId, '9001');
    assert.ok(up.body.includes(Buffer.from('DOCUMENT-BYTES', 'utf8')));
    // attachment id available to the submit mapping of THIS app only
    const f = await post(port, '/bot/api/application/submit-fields', { applicationId: APP });
    assert.strictEqual(f.json.fields.attachment_3, '9001');
  });

  // 13. Final Submit payload generation (mocked) with mapped fields
  await test('13 final submit multipart with mapped fields + _csrf (mocked)', async () => {
    let req = null;
    mock.routes.set('/br/application', rec => { req = rec; return { status: 200, contentType: 'text/html; charset=utf-8', body: '<html><body>আবেদনপত্র নম্বর: 2026555566667</body></html>' }; });
    const r = await post(port, '/bot/api/submit', { applicationId: APP, files: [] });
    assert.strictEqual(r.json.ok, true, r.json.error || '');
    assert.strictEqual(r.json.applicationNumber, '2026555566667');
    assert.strictEqual(req.headers['content-type'].split(';')[0], 'multipart/form-data');
    const raw = req.body.toString('utf8');
    assert.ok(raw.includes('name="_csrf"') && raw.includes('mock-csrf-token'), '_csrf included');
    assert.ok(raw.includes('তানজিলা আক্তার'), 'child Bangla name in payload');
    assert.ok(raw.includes('name="fatherNameBn"'), 'parent fields in payload');
    assert.ok(raw.includes('9001'), 'attachment id included');
    assert.ok(!raw.includes('OTP'), 'no otp in submit payload');
  });

  // 14. Official success / error HTML parsing
  await test('14 official HTML success + error parsing', async () => {
    const ok = parseSubmitResult('<div>সফল ভাবে সাবমিট করা হয়েছে</div>', '');
    assert.strictEqual(ok.success, true);
    const okNum = parseSubmitResult('', 'আবেদন নম্বর: 2026123412345');
    assert.strictEqual(okNum.applicationNumber, '2026123412345');
    const err = parseSubmitResult('<div>ওটিপি মেয়াদ শেষ হয়েছে</div>', '');
    assert.strictEqual(err.success, false);
    assert.ok(err.error);
    const silent200 = parseSubmitResult('<html>random page</html>', '');
    assert.strictEqual(silent200.success, false, 'HTTP 200 alone is never success');
  });

  bot.server.close(); bot.server.closeAllConnections?.();
  mock.server.close(); mock.server.closeAllConnections?.();
  console.log(`\n${passed}/${passed + failures.length} audit tests passed`);
  if (failures.length) { failures.forEach(f => console.error(`FAILED: ${f.name}: ${f.error?.message || f.error}`)); process.exit(1); }
  process.exit(0);
}

main().catch(e => { console.error('fatal', e); process.exit(1); });
