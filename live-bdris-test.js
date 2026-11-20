/**
 * LIVE BDRIS test runner (API-ONLY — no tab, no Puppeteer, no browser).
 * ============================================================
 * Field names and endpoints are taken from the user's live capture of the
 * REAL /br/application page (meta _csrf, X-CSRF-TOKEN header, APP_SESSION
 * cookie with 30-min TTL, personInfoForBirth.* nested multipart names).
 *
 * চালানোর নিয়ম:
 *   node live-bdris-test.js --cookies "APP_SESSION=...; SESSION=..." --csrf "<meta _csrf>" ^
 *     --image "C:\docs\nid.jpg" --attachment-type-id 41 --upload-field-name file --mobile 01797546040 ^
 *     [--json application.json] ^
 *     --attachment-type-id <captured-id> --upload-field-name <captured-field-name> ^
 *     [--birth-dist-id 31 --birth-upazila-id 374 --birth-union-id 2003475 --birth-ward-id <id>] ^
 *     [--perm-dist-id 25 --perm-upazila-id 5689 --perm-ward-id <id>]
 *
 * নিয়ম:
 *   - OTP মোবাইলে আসবে; আপনি টাইপ করে দেবেন (কোথাও লগ হয় না)।
 *   - সাবমিটের আগে CONFIRM-SUBMIT টাইপ করতে হবে; না লিখলে কিছুই জমা হবে না।
 *   - সফল হলে শুধু তখনই আসল আবেদন নম্বর দেখাবে (HTTP 200 দিলেই নয়)।
 *   - কুকি/CSRF/OTP কোথাও লগ বা ফাইলে লেখা হয় না। কুকি ৩০ মিনিটের মধ্যে ব্যবহার করুন।
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const BASE = 'https://bdris.gov.bd';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';

function getArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
function getNumArgs(...names) {
  for (const n of names) {
    const v = getArg(n);
    if (v != null && /^\d+$/.test(v)) return v;
  }
  return null;
}

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(q, ans => { rl.close(); res(ans.trim()); }));
}

function log(msg, detail) { console.log(`[LIVE] ${msg}`, detail || ''); }
function die(msg) { console.error('[LIVE] ✘', msg); process.exit(1); }

// Normalize a Bangladeshi mobile to 11 digits (01XXXXXXXXX); +88/88/00288 stripped.
function normMobile(m) {
  let d = String(m || '').replace(/\D/g, '');
  d = d.replace(/^002?88/, '').replace(/^88/, '');
  if (!/^01[3-9]\d{8}$/.test(d)) return null;
  return d;
}

// Load the application JSON: --json file, otherwise the user-supplied fixture
// (তানজিলা আক্তার) from test-fixture-json.js. Never hard-codes another person.
function loadJson(mobile) {
  const p = getArg('--json');
  let json;
  if (p) {
    if (!fs.existsSync(p)) die(`JSON ফাইল পাওয়া যায়নি: ${p}`);
    json = JSON.parse(fs.readFileSync(p, 'utf8'));
  } else {
    try { json = require('./test-fixture-json'); }
    catch { die('--json দিন অথবা এই স্ক্রিপ্টটি ফিক্সচারসহ বট ফোল্ডার থেকে চালান'); }
  }
  // mobile: CLI arg wins, else json.mobile (never invented)
  json.mobile = mobile || json.mobile || '';
  return json;
}

// ---- Wire mapping (names confirmed from the live capture; UNVERIFIED parts flagged) ----
function toWireFields(json, attachmentIds, geoIds) {
  const f = [];
  const add = (k, v) => f.push([k, String(v ?? '')]);
  const person = json.person || {};
  const firstBn = person.firstNameBn || '', lastBn = person.lastNameBn || '';
  const firstEn = person.firstNameEn || '', lastEn = person.lastNameEn || '';
  add('personInfoForBirth.personNameBn', [firstBn, lastBn].filter(Boolean).join(' '));
  add('personInfoForBirth.personFirstNameBn', firstBn);
  add('personInfoForBirth.personLastNameBn', lastBn);
  add('personInfoForBirth.personNameEn', [firstEn, lastEn].filter(Boolean).join(' '));
  add('personInfoForBirth.personFirstNameEn', firstEn);
  add('personInfoForBirth.personLastNameEn', lastEn);
  add('personInfoForBirth.personBirthDate', person.birthDate || '');
  // thChild: observed as plain order number ("2" in live capture). "01"→"1".
  add('personInfoForBirth.thChild', String(parseInt(person.childOrder || '01', 10) || 1));
  add('personInfoForBirth.gender', person.gender || '');
  if (person.nid) add('personInfoForBirth.personNid', person.nid);
  for (const key of ['father', 'mother']) {
    const p = json[key] || {};
    add(`personInfoForBirth.${key}.personNameBn`, p.nameBn || '');
    add(`personInfoForBirth.${key}.personNameEn`, p.nameEn || '');
    add(`personInfoForBirth.${key}.personNationality`, p.nationality || '1');
    if (p.nid) add(`personInfoForBirth.${key}.personNid`, p.nid);
    if (p.brn) add(`personInfoForBirth.${key}.personBrn`, p.brn);
    if (p.birthDate) add(`personInfoForBirth.${key}.personBirthDate`, p.birthDate);
  }
  // Geo cascade — numeric IDs preferred (as observed live); names as fallback.
  const geoSets = [
    ['birthPlace', json.birthPlace || {}, geoIds.birth],
    ['permAddr', json.permanentAddress || {}, geoIds.perm],
  ];
  for (const [prefix, a, ids] of geoSets) {
    add(`${prefix}Country`, a.country || '1');
    add(`${prefix}Div`, ids.div != null ? ids.div : (a.division || '').replace(/\s*বিভাগ\s*$/, ''));
    add(`${prefix}Dist`, ids.dist != null ? ids.dist : (a.district || ''));
    add(`${prefix}CityCorpCantOrUpazila`, ids.upazila != null ? ids.upazila : (a.upazila || ''));
    const cityCorp = /সিটি\s*কর্পোরেশন|city\s*corporation|পৌরসভা|paurasava/i.test(String(a.upazila || ''));
    if (cityCorp) {
      if (!ids.ward) log(`⚠️ ${prefix}: ওয়ার্ডের সংখ্যাগত ID নেই — Geo Data-তে ওয়ার্ড তালিকা নেই; --${prefix === 'birthPlace' ? 'birth' : 'perm'}-ward-id দিন, নাহলে সাবমিট ব্যর্থ হতে পারে`);
      if (ids.ward != null) add(`${prefix}WardInCityCorp`, ids.ward);
      else if (a.ward) add(`${prefix}WardInCityCorp`, a.ward);
    } else {
      if (ids.union != null) add(`${prefix}PaurasavaOrUnion`, ids.union);
      else if (a.union) add(`${prefix}PaurasavaOrUnion`, a.union);
      if (ids.ward != null) add(`${prefix}WardInPaurasavaOrUnion`, ids.ward);
      else if (a.ward) add(`${prefix}WardInPaurasavaOrUnion`, a.ward);
    }
    if (a.area) add(`${prefix}Area`, a.area);
    if (a.postOfficeBn) add(`${prefix}PostOfc`, a.postOfficeBn);
    if (a.postOfficeEn) add(`${prefix}PostOfcEn`, a.postOfficeEn);
    if (a.postCode) add(`${prefix}PostCode`, a.postCode);
    const bn = [a.villageBn, a.houseRoadBn].filter(Boolean).join(', ');
    const en = [a.villageEn, a.houseRoadEn].filter(Boolean).join(', ');
    if (bn) add(`${prefix}Bn`, bn);
    if (en) add(`${prefix}En`, en);
    if (a.locationId) add(`${prefix}LocationId`, a.locationId);
  }
  // present == permanent?
  const sameAddr = JSON.stringify(json.permanentAddress) === JSON.stringify(json.presentAddress);
  add('copyPermAddrToPrsntAddr', sameAddr ? 'yes' : 'no');
  if (!sameAddr && json.presentAddress) {
    const a = json.presentAddress, ids = geoIds.prst;
    add('prsntAddrCountry', a.country || '1');
    add('prsntAddrDiv', ids.div != null ? ids.div : (a.division || '').replace(/\s*বিভাগ\s*$/, ''));
    add('prsntAddrDist', ids.dist != null ? ids.dist : (a.district || ''));
    add('prsntAddrCityCorpCantOrUpazila', ids.upazila != null ? ids.upazila : (a.upazila || ''));
    const cityCorp = /সিটি\s*কর্পোরেশন|city\s*corporation|পৌরসভা|paurasava/i.test(String(a.upazila || ''));
    if (cityCorp && (ids.ward != null || a.ward)) add('prsntAddrWardInCityCorp', ids.ward != null ? ids.ward : a.ward);
    else {
      if (ids.union != null || a.union) add('prsntAddrPaurasavaOrUnion', ids.union != null ? ids.union : a.union);
      if (ids.ward != null || a.ward) add('prsntAddrWardInPaurasavaOrUnion', ids.ward != null ? ids.ward : a.ward);
    }
    if (a.area) add('prsntAddrArea', a.area);
    if (a.postOfficeBn) add('prsntAddrPostOfc', a.postOfficeBn);
    if (a.postOfficeEn) add('prsntAddrPostOfcEn', a.postOfficeEn);
    if (a.postCode) add('prsntAddrPostCode', a.postCode);
    const bn = [a.villageBn, a.houseRoadBn].filter(Boolean).join(', ');
    const en = [a.villageEn, a.houseRoadEn].filter(Boolean).join(', ');
    if (bn) add('prsntAddrBn', bn);
    if (en) add('prsntAddrEn', en);
  }
  return f;
}

// Official success detection — same rules as bdris-api-client (never just HTTP 200).
function parseSubmitResult(html) {
  const bnNum = html.match(/আবেদনপত্র\s*নম্বর[^০-৯\d]*([০-৯\d]{6,})/);
  const enNum = html.match(/application\s*number[^0-9]*(\d{6,})/i) || html.match(/\b26\d{11,}\b/);
  const successText = /সফল\s*ভাবে\s*সাবমিট|সফলভাবে\s*সাবমিট|successfully\s*submitted/i.test(html);
  if (successText && (bnNum || enNum)) {
    let num = (bnNum || enNum)[1];
    num = num.replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));
    return { ok: true, applicationNumber: num };
  }
  return { ok: false, html };
}

async function main() {
  const COOKIES = getArg('--cookies');
  const CSRF = getArg('--csrf');
  const IMAGE_PATH = getArg('--image');
  const mobile = normMobile(getArg('--mobile') || '');
  if (!COOKIES || !CSRF) {
    console.log('❌ কুকি / CSRF দেও হয়নি।');
    console.log('নিয়ম: node live-bdris-test.js --cookies "APP_SESSION=...; SESSION=..." --csrf "<meta _csrf>" --image "C:\\docs\\nid.jpg" --mobile 01XXXXXXXXX');
    console.log('কুকি কোথায় পাবেন: লগইন করা Chrome-এ F12 → Network → /br/application রিকোয়েস্ট → Request Headers → Cookie।');
    console.log('CSRF কোথায়: পেজের HTML-এ <meta name="_csrf" content="...">। (হেডার নাম X-CSRF-TOKEN)');
    process.exit(1);
  }
  if (getArg('--mobile') && !mobile) die('মোবাইল নম্বর সঠিক নয় — 01XXXXXXXXX ফরম্যাটে দিন');
  if (/APP_SESSION=|SESSION=|TS01/.test(getArg('--cookies') || '') === false) {
    log('⚠️ সতর্কতা: কুকিতে APP_SESSION দেখা যাচ্ছে না — লাইভ ক্যাপচারে এটিই মূল সেশন কুকি (৩০ মিনিট TTL)।');
  }
  const json = loadJson(mobile);
  const effMobile = normMobile(json.mobile);
  if (!effMobile) die('OTP-র জন্য সঠিক মোবাইল নম্বর দরকার (--mobile অথবা JSON-এ mobile)। বানানো হয়নি।');

  const commonHeaders = {
    'Cookie': COOKIES,
    'X-CSRF-TOKEN': CSRF,
    'User-Agent': UA,
    'Referer': `${BASE}/br/application`,
    'Origin': BASE,
  };

  // ---- Stage B: OTP send (form-encoded, XHR — as captured live) ----
  log('Stage B: OTP পাঠানো হচ্ছে →', effMobile);
  const otpRes = await fetch(`${BASE}/api/otp/sent`, {
    method: 'POST',
    headers: { ...commonHeaders, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
    body: new URLSearchParams({ phone: effMobile, _csrf: CSRF }).toString(),
  });
  const otpText = await otpRes.text();
  log(`OTP send status: ${otpRes.status}`);
  if (otpRes.status !== 200) { console.log('রেসপন্স:', otpText.slice(0, 500)); die('OTP পাঠানো ব্যর্থ — কুকি/CSRF সম্ভবত মেয়াদোত্তীর্ণ (৩০ মিনিট TTL)'); }

  const otp = await ask('[LIVE] মোবাইলে আসা OTP টাইপ করুন (কোথাও লগ হয় না): ');
  if (!/^\d{4,8}$/.test(otp)) die('OTP সঠিক নয়');

  // ---- Stage C: OTP verify (robust check: JSON isVerified first) ----
  log('Stage C: OTP verify...');
  const verifyRes = await fetch(`${BASE}/api/otp/verify`, {
    method: 'POST',
    headers: { ...commonHeaders, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
    body: new URLSearchParams({ phone: effMobile, otp, _csrf: CSRF }).toString(),
  });
  const verifyText = await verifyRes.text();
  log(`Verify status: ${verifyRes.status}`);
  let verified = false;
  try {
    const j = JSON.parse(verifyText);
    verified = j.isVerified === true || j.success === true || j.verified === true;
  } catch {
    verified = /"isVerified"\s*:\s*true|"success"\s*:\s*true/i.test(verifyText);
  }
  if (!verified) {
    console.log('❌ OTP মেলেনি (আসল রেসপন্স):', verifyText.slice(0, 500).replace(otp, '****'));
    die('OTP verify ব্যর্থ — আবার চালান');
  }
  log('✅ OTP verified (isVerified: true)');

  // ---- Stage D: image upload (live endpoint first, prior-evidence fallback) ----
  const attachmentIds = [];
  if (!IMAGE_PATH || !fs.existsSync(IMAGE_PATH)) die('--image ফাইল পাওয়া যায়নি; ডকুমেন্ট ছাড়া Final Submit করা হবে না।');
  if (IMAGE_PATH && fs.existsSync(IMAGE_PATH)) {
    const buf = fs.readFileSync(IMAGE_PATH);
    const ext = path.extname(IMAGE_PATH).toLowerCase();
    const contentType = ext === '.png' ? 'image/png' : 'image/jpeg';
    log(`Stage D: আপলোড হচ্ছে ${IMAGE_PATH} (${buf.length} bytes, ${contentType})`);
    // Only use the endpoint evidenced by the supplied Network capture.
    // Do not probe the unverified /api/br/application/upload candidate.
    const attachmentTypeId = getArg('--attachment-type-id');
    const uploadFieldName = getArg('--upload-field-name');
    if (!attachmentTypeId || !uploadFieldName) {
      die('ডকুমেন্ট আপলোডের জন্য live Network capture থেকে পাওয়া --attachment-type-id এবং --upload-field-name দিতে হবে; অনুমান করে আপলোড করা হবে না।');
    }
    const form = new FormData();
    form.append('_csrf', CSRF);
    form.append('attachmentType', String(attachmentTypeId));
    form.append(uploadFieldName, new Blob([buf], { type: contentType }), path.basename(IMAGE_PATH));
    const uploadRes = await fetch(`${BASE}/admin/doc/upload`, {
      method: 'POST',
      headers: { ...commonHeaders, 'X-Requested-With': 'XMLHttpRequest' },
      body: form,
    });
    const uploadText = await uploadRes.text();
    log(`Upload /admin/doc/upload → status ${uploadRes.status}`);
    if (uploadRes.status < 200 || uploadRes.status >= 300) {
      die(`ডকুমেন্ট আপলোড ব্যর্থ (HTTP ${uploadRes.status}); Final Submit বন্ধ রাখা হয়েছে।`);
    }
    let uploadJson;
    try { uploadJson = JSON.parse(uploadText); }
    catch { die('ডকুমেন্ট আপলোডের Response JSON নয়; attachment ID নিশ্চিত হয়নি, Final Submit বন্ধ।'); }
    const ids = Array.isArray(uploadJson.files) ? uploadJson.files.map(x => x.id).filter(id => id != null) : [];
    if (!ids.length) die('Upload response-এ files[].id পাওয়া যায়নি; Final Submit বন্ধ রাখা হয়েছে।');
    attachmentIds.push(...ids.map(String));
  } else {
    log('⚠️ ইমেজ পাওয়া যায়নি (--image) — ডকুমেন্ট ছাড়া এগোচ্ছে; সাবমিট ব্যর্থ হতে পারে');
  }
  log('Attachment IDs:', JSON.stringify(attachmentIds));

  // ---- Stage E: manual confirmation gate — never automatic ----
  console.log('\n[LIVE] ⚠️ এরপর আসল আবেদন জমা হবে। CONFIRM-SUBMIT না লিখলে কিছুই জমা হবে না।');
  const confirm = await ask('[LIVE] লিখুন CONFIRM-SUBMIT: ');
  if (confirm !== 'CONFIRM-SUBMIT') { log('বাতিল — কোনো আবেদন জমা হয়নি।'); return; }

  // Geo numeric IDs: CLI overrides win; else Geo Data defaults where verified.
  const geoIds = {
    birth: {
      div: getNumArgs('--birth-div-id'),
      dist: getNumArgs('--birth-dist-id'),
      upazila: getNumArgs('--birth-upazila-id'),
      union: getNumArgs('--birth-union-id'),
      ward: getNumArgs('--birth-ward-id'),
    },
    perm: {
      div: getNumArgs('--perm-div-id'),
      dist: getNumArgs('--perm-dist-id'),
      upazila: getNumArgs('--perm-upazila-id'),
      union: getNumArgs('--perm-union-id'),
      ward: getNumArgs('--perm-ward-id'),
    },
    prst: { ward: getNumArgs('--perm-ward-id'), upazila: getNumArgs('--perm-upazila-id') },
  };
  if (geoIds.birth.dist == null) log('⚠️ জন্মস্থানের সংখ্যাগত ID দেওয়া হয়নি — নাম-মান পাঠানো হবে (লাইভ ক্যাপচারে সংখ্যাগত ID ব্যবহার হয়েছিল; মিসম্যাচ হলে সাবমিট ফেরত আসবে)।');

  const wire = toWireFields(json, attachmentIds, geoIds);
  wire.push(['phone', '+88' + effMobile]);
  wire.push(['otp', otp]);                        // re-sent at submit, as observed
  wire.push(['relationWithApplicant', 'SELF']);
  wire.push(['declaration', 'on']);
  for (const id of attachmentIds) wire.push(['attachments', id]);
  wire.push(['_csrf', CSRF]);

  const form = new FormData();
  for (const [k, v] of wire) form.append(k, v);
  if (!IMAGE_PATH || !fs.existsSync(IMAGE_PATH)) die('--image ফাইল পাওয়া যায়নি; ডকুমেন্ট ছাড়া Final Submit করা হবে না।');
  if (IMAGE_PATH && fs.existsSync(IMAGE_PATH)) {
    const buf = fs.readFileSync(IMAGE_PATH);
    const contentType = path.extname(IMAGE_PATH).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
    form.append('attachments', new Blob([buf], { type: contentType }), path.basename(IMAGE_PATH));
  }

  log('Stage E: ফাইনাল multipart সাবমিট হচ্ছে /br/application ...');
  const subRes = await fetch(`${BASE}/br/application`, {
    method: 'POST',
    headers: { 'Cookie': COOKIES, 'User-Agent': UA, 'Referer': `${BASE}/br/application`, 'Origin': BASE },
    body: form,
  });
  const html = await subRes.text();
  log(`Submit status: ${subRes.status}`);

  const r = parseSubmitResult(html);
  if (r.ok) {
    log(`✅ SUCCESS! আসল আবেদন নম্বর: ${r.applicationNumber}`);
    // Never write cookies/CSRF/OTP to disk; the HTML may echo session context — store only the success marker.
    fs.writeFileSync('last-success.txt', `applicationNumber=${r.applicationNumber}\nstatus=${subRes.status}\nat=${new Date().toISOString()}\n`);
  } else {
    console.log('❌ সাবমিট ব্যর্থ (আসল রেসপন্স — ভুয়া সাকসেস নয়):');
    console.log(html.replace(new RegExp(CSRF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '***CSRF***').slice(0, 2000));
    fs.writeFileSync('last-fail.txt', html.replace(new RegExp(CSRF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '***CSRF***'));
    log('বিস্তারিত last-fail.txt-এ (CSRF মুছে দেওয়া হয়েছে)। সাধারণ কারণ: কুকি মেয়াদোত্তীর্ণ (৩০ মিনিট), ওয়ার্ড ID সংখ্যাগত নয়, অথবা বাধ্যতামূলক ঘর ফাঁকা।');
  }
}

main().catch(e => { console.error('[LIVE] fatal:', e?.message || e); process.exit(1); });
