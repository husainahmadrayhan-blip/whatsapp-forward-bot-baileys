/**
 * bdris-local-site/server.js — V153-স্টাইল API-ONLY সাইট
 * ============================================================
 * V153 React-parser ফাইলগুলো অনুসরণ করে তৈরি:
 *   • OTP পাঠানো:  bdris-api-client.js (V153) এর মতো — JSON body আগে,
 *                  415/404 হলে x-www-form-urlencoded এ একবার রিট্রাই।
 *                  Header: X-CSRF-TOKEN। OTP মোবাইলে যায়, সার্ভারে কোথাও লগ নয়।
 *   • Extension কীভাবে আবেদন করে (API-FLOW-REPORT.md): আসল ব্রাউজার সেশনের
 *                  কুকি/CSRF bridge দিয়ে সার্ভারে যায় → প্রতি আবেদনে আলাদা
 *                  BdrisSession (নিজের cookie jar + CSRF) → Stage A–E।
 *   • এখানে পার্থক্য: কোনো Chrome/Extension নেই — সব সরাসরি API দিয়ে।
 *                  ইউজার একবার নিজের লগইন করা ব্রাউজারের কুকি+CSRF দেবে
 *                  (৩০ মিনিট TTL), বাকি পুরো ফ্লো V153 এর API-ONLY পথেই।
 *
 * Stage A–E (bdris-api-client.js):
 *   A initialize()  — GET / , _csrf extract, নিজের cookie jar
 *   B sendOtp()     — POST /api/otp/sent   (JSON → form fallback)
 *   C verifyOtp()   — POST /api/otp/verify (isVerified:true কঠোর চেক)
 *   D uploadDocument() — POST /admin/doc/upload (multipart, attachmentTypeId)
 *   E submitApplication() — POST /br/application (multipart, V153 field map)
 *
 * Geo: geo_data.js থেকে নাম→সংখ্যাগত ID exact-match resolve (কখনো বানানো নয়)।
 * সাবমিট ফিল্ড: live capture নিশ্চিত নাম personInfoForBirth.* + V153 appToSubmitFields।
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { BdrisSession, extractCsrf, BdrisApiError, ERR } = require('./bdris-api-client');
const GEO = require('./geo_data');

const PORT = parseInt(process.env.PORT || '7860', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

// ------------------------------------------------------------- geo resolve --
// geo_data.js: divisions{id:[bn,en]}, districts[{id,bn,en,divisionBn,upazilas:[{id,bn,en,unions:[{id,bn,en,wards:[{id,bn,number}]}]}]}]
// Exact-match only — না পেলে নাম-মান fallback; কখনো বানানো নয়।
function normName(s) { return String(s || '').replace(/\s*বিভাগ\s*$/, '').replace(/\s*জেলা\s*$/, '').replace(/\s*উপজেলা\s*$/, '').replace(/\s*ইউনিয়ন\s*$/, '').trim(); }

function resolveGeoIds(addr) {
  const out = { div: null, dist: null, upazila: null, union: null, ward: null, matched: [] };
  if (!addr) return out;
  const divName = normName(addr.division);
  const distName = normName(addr.district);
  const upaName = normName(addr.upazila);
  const uniName = normName(addr.union);
  const wardNum = String(addr.ward || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).match(/\d+/)?.[0];

  for (const [id, [bn]] of Object.entries(GEO.divisions)) {
    if (bn === divName) { out.div = id; out.matched.push(`division=${bn}→${id}`); break; }
  }
  for (const d of GEO.districts) {
    if (d.bn !== distName && d.en !== distName.toUpperCase()) continue;
    out.dist = d.id; out.matched.push(`district=${d.bn}→${d.id}`);
    for (const u of d.upazilas || []) {
      if (u.bn !== upaName && u.en !== upaName.toUpperCase()) continue;
      out.upazila = u.id; out.matched.push(`upazila=${u.bn}→${u.id}`);
      for (const un of u.unions || []) {
        if (un.bn === uniName || un.en === uniName.toUpperCase()) { out.union = un.id; out.matched.push(`union=${un.bn}→${un.id}`); }
        for (const w of un.wards || []) {
          if (wardNum && String(w.number) === wardNum) { out.ward = w.id; out.matched.push(`ward=${w.number}→${w.id}`); }
        }
        if (out.union != null) break;
      }
      break;
    }
    break;
  }
  return out;
}

// ------------------------------------------------------------- validation ---
// bdris-application-validator.js এর মূল mandatory নিয়ম (blocking হলে সাবমিট আটকায়)।
const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
function validateApp(json) {
  const errs = [];
  const p = json?.person || {};
  if (!p.firstNameBn?.trim()) errs.push('person.firstNameBn (বাংলা নাম) বাধ্যতামূলক');
  if (!p.firstNameEn?.trim()) errs.push('person.firstNameEn বাধ্যতামূলক');
  if (!DATE_RE.test(p.birthDate || '')) errs.push('person.birthDate dd/mm/yyyy ফরম্যাটে দিন');
  if (!['MALE', 'FEMALE', 'OTHER'].includes(p.gender)) errs.push('person.gender MALE/FEMALE/OTHER');
  for (const k of ['father', 'mother']) {
    const q = json?.[k] || {};
    if (!q.nameBn?.trim()) errs.push(`${k}.nameBn বাধ্যতামূলক`);
    if (!q.nameEn?.trim()) errs.push(`${k}.nameEn বাধ্যতামূলক`);
  }
  const m = String(json?.mobile || '').replace(/\D/g, '').replace(/^88/, '');
  if (!/^01[3-9]\d{8}$/.test(m)) errs.push('mobile 01XXXXXXXXX ফরম্যাটে দিন (OTP-র জন্য)');
  else json.mobile = m;
  return errs;
}

// ------------------------------------------------------------- wire fields --
// লাইভ ক্যাপচারে নিশ্চিত নাম + V153 applicationToSubmitFields এর বাবা/মা এক্সট্রা।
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
  add('personInfoForBirth.thChild', String(parseInt(String(person.childOrder || '01').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)), 10) || 1));
  add('personInfoForBirth.gender', person.gender || '');
  if (person.nid) add('personInfoForBirth.personNid', person.nid);
  if (person.passport) add('personInfoForBirth.personPassport', person.passport);
  for (const key of ['father', 'mother']) {
    const p = json[key] || {};
    add(`personInfoForBirth.${key}.personNameBn`, p.nameBn || '');
    add(`personInfoForBirth.${key}.personNameEn`, p.nameEn || '');
    add(`personInfoForBirth.${key}.personNationality`, p.nationality || '1');
    if (p.nid) add(`personInfoForBirth.${key}.personNid`, p.nid);
    if (p.brn) add(`personInfoForBirth.${key}.personBrn`, p.brn);
    if (p.birthDate) add(`personInfoForBirth.${key}.personBirthDate`, p.birthDate);
    if (p.passport) add(`personInfoForBirth.${key}PassportNumber`, p.passport);
  }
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
      if (ids.ward != null) add(`${prefix}WardInCityCorp`, ids.ward);
      else if (a.ward) add(`${prefix}WardInCityCorp`, a.ward);
      if (ids.upazila != null) add(`${prefix}LocationId`, ids.upazila); // city-corp geo ID (V153 নিয়ম)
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

// --------------------------------------------------------------- app store --
// প্রতি আবেদনে আলাদা BdrisSession (নিজের cookie jar + CSRF) — V153 সেশন আইসোলেশন।
let nextAppNo = 1;
const apps = new Map(); // appId → { id, json, geoIds, session, attachmentIds, image, stage, logs, lastResult }

function appLog(app, msg) {
  const line = { at: new Date().toISOString(), msg };
  app.logs.push(line);
  if (app.logs.length > 200) app.logs.shift();
  console.log(`[APP ${app.id}] ${msg}`);
}

function safeLog(app, e) {
  const code = e?.code || ERR.NETWORK;
  appLog(app, `✘ ${code}: ${e?.message || e}`);
  return { code, message: e?.message || String(e), detail: e?.detail };
}

async function createApp(body) {
  // body হয় {json, cookieHeader, csrfToken}, নয়তো সরাসরি আবেদন JSON
  const raw = body.json !== undefined ? body.json : body;
  let json;
  try { json = typeof raw === 'string' ? JSON.parse(raw) : { ...(raw || {}) }; }
  catch (e) { throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'JSON ভাঙা: ' + e.message); }
  if (typeof json !== 'object' || Array.isArray(json)) throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'আবেদন JSON অবজেক্ট হতে হবে');
  json = { ...json, _meta: undefined };

  // V153 react-parser schema-এর সাথে মিলিয়ে mobile normal রাখা
  const errors = validateApp(json);
  if (errors.length) throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, errors.join(' | '));

  const app = {
    id: String(Date.now().toString(36)) + '-' + (nextAppNo++),
    json, geoIds: null, session: null,
    attachmentIds: [], image: null,
    stage: 'created', logs: [], lastResult: null,
    createdAt: new Date().toISOString(),
  };
  // Geo numeric IDs auto-resolve (exact match only)
  app.geoIds = {
    birth: resolveGeoIds(json.birthPlace),
    perm: resolveGeoIds(json.permanentAddress),
    prst: resolveGeoIds(json.presentAddress),
  };
  apps.set(app.id, app);
  return app;
}

async function stageA(app, { cookieHeader, csrfToken } = {}) {
  app.stage = 'initializing';
  appLog(app, 'Stage A: সেশন initialize (GET / → _csrf)');
  const s = new BdrisSession({ applicationId: app.id });
  app.session = s;
  if (cookieHeader) {
    s.setCookieHeader(cookieHeader); // ইউজারের লগইন করা ব্রাউজার সেশন রিলে (৩০ মিনিট TTL)
    appLog(app, 'কুকি রিলে সেট হয়েছে (শুধু মেমোরিতে)');
  }
  const init = await s.initialize();
  if (csrfToken) s.csrf = csrfToken;
  app.stage = 'initialized';
  appLog(app, `✅ Stage A সম্পন্ন (hasCsrf=${init.hasCsrf}, cookies=${init.cookies})`);
  return init;
}

async function stageB(app) {
  const mobile = app.json.mobile;
  app.stage = 'otp-sending';
  appLog(app, `Stage B: OTP পাঠানো হচ্ছে → ${mobile} (JSON আগে, 415/404 হলে form fallback — V153 নিয়ম)`);
  await app.session.sendOtp({ phone: mobile });
  app.stage = 'otp-sent';
  appLog(app, '✅ OTP পাঠানো হয়েছে (মোবাইলে যাবে; সার্ভারে কোথাও লগ নয়)');
}

async function stageC(app, otp) {
  app.stage = 'otp-verifying';
  appLog(app, 'Stage C: OTP verify...');
  await app.session.verifyOtp(otp, { phone: app.json.mobile });
  app.stage = 'otp-verified';
  appLog(app, '✅ OTP verified (isVerified: true)');
}

async function stageD(app, image) {
  if (!image?.dataBase64) { appLog(app, '⚠️ Stage D: ইমেজ নেই — ডকুমেন্ট ছাড়া এগোচ্ছে (সাবমিট ব্যর্থ হতে পারে)'); return; }
  app.stage = 'uploading';
  const buf = Buffer.from(image.dataBase64, 'base64');
  const filename = String(image.filename || 'document.jpg').replace(/[^\w.\-() ]/g, '_');
  const contentType = /\.png$/i.test(filename) ? 'image/png' : 'image/jpeg';
  appLog(app, `Stage D: ডকুমেন্ট আপলোড ${filename} (${buf.length} bytes)`);
  const up = await app.session.uploadDocument({
    data: buf, filename, contentType, fieldName: 'files',
    typeId: image.attachmentTypeId || 1, // ইউজার সাপ্লাইড না হলে ডিফল্ট ১; ভুল হলে BDRIS explicit error দেবে
  });
  app.attachmentIds.push(String(up.attachmentId));
  app.image = { filename, contentType, buf };
  app.stage = 'uploaded';
  appLog(app, `✅ আপলোড সম্পন্ন — attachmentId=${up.attachmentId}`);
}

async function stageE(app, otp, confirm) {
  // ম্যানুয়াল কনফার্মেশন গেট — কখনো অটোমেটিক নয়
  if (String(confirm || '').trim() !== 'CONFIRM-SUBMIT') {
    appLog(app, '⛔ বাতিল — CONFIRM-SUBMIT লেখা হয়নি; কোনো আবেদন জমা হয়নি।');
    throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'CONFIRM-SUBMIT না লিখলে কিছুই জমা হবে না');
  }
  const effOtp = String(otp || '').trim();
  if (!/^\d{4,8}$/.test(effOtp)) throw new BdrisApiError(ERR.OTP_VERIFY_FAILED, 'সাবমিটের সময় OTP আবার দিতে হবে (লাইভ ক্যাপচারে সাবমিটেও otp ফিল্ড যায়)');

  app.stage = 'submitting';
  const wire = toWireFields(app.json, app.attachmentIds, app.geoIds);
  wire.push(['phone', '+88' + app.json.mobile]);
  wire.push(['otp', effOtp]);
  wire.push(['relationWithApplicant', 'SELF']);
  wire.push(['declaration', 'on']);
  for (const id of app.attachmentIds) wire.push(['attachments', id]);

  const fields = Object.fromEntries(wire);
  const files = app.image ? [{ name: 'attachments', filename: app.image.filename, contentType: app.image.contentType, data: app.image.buf }] : [];
  appLog(app, `Stage E: ফাইনাল multipart সাবমিট /br/application (fields=${wire.length} files=${files.length})`);
  const r = await app.session.submitApplication({ fields, files });
  app.stage = 'submitted';
  app.lastResult = { ok: true, applicationNumber: r.applicationNumber, at: new Date().toISOString() };
  appLog(app, `✅ SUCCESS! আসল আবেদন নম্বর: ${r.applicationNumber}`);
  return r;
}

function appView(app) {
  return {
    id: app.id, stage: app.stage, createdAt: app.createdAt,
    name: app.json?.person?.firstNameBn || app.json?.person?.firstNameEn || '',
    mobile: app.json?.mobile || '',
    geo: {
      birth: app.geoIds?.birth?.matched || [],
      perm: app.geoIds?.perm?.matched || [],
      prst: app.geoIds?.prst?.matched || [],
    },
    attachmentIds: app.attachmentIds,
    hasSession: !!app.session,
    lastResult: app.lastResult,
    logs: app.logs,
  };
}

// ---------------------------------------------------------------- HTTP ------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };

  let body = {};
  if (req.method === 'POST') {
    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 25 * 1024 * 1024) { res.writeHead(413); return res.end('too large'); }
      chunks.push(c);
    }
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '') || '{}'); }
    catch { return send(400, { ok: false, error: 'JSON ভাঙা' }); }
  }

  try {
    // API নয় → static handler সামলাবে
    if (!url.pathname.startsWith('/api/')) return;

    // ---- নতুন আবেদন + Stage A ----
    if (url.pathname === '/api/app' && req.method === 'POST') {
      const app = await createApp(body);
      await stageA(app, { cookieHeader: body.cookieHeader, csrfToken: body.csrfToken });
      return send(200, { ok: true, app: appView(app) });
    }

    const m = url.pathname.match(/^\/api\/app\/([\w-]+)(\/[\w-]+)?$/);
    if (m) {
      const app = apps.get(m[1]);
      if (!app) return send(404, { ok: false, error: 'এমন আবেদন নেই (SESSION_MISMATCH)' });
      const sub = m[2];

      if (sub === '/otp-send' && req.method === 'POST') { await stageB(app); return send(200, { ok: true, app: appView(app) }); }
      if (sub === '/otp-verify' && req.method === 'POST') { await stageC(app, body.otp); return send(200, { ok: true, app: appView(app) }); }
      if (sub === '/upload' && req.method === 'POST') { await stageD(app, body); return send(200, { ok: true, app: appView(app) }); }
      if (sub === '/submit' && req.method === 'POST') {
        try {
          const r = await stageE(app, body.otp, body.confirm);
          return send(200, { ok: true, applicationNumber: r.applicationNumber, app: appView(app) });
        } catch (e) {
          app.lastResult = { ok: false, error: safeLog(app, e), at: new Date().toISOString() };
          if (e instanceof BdrisApiError) return send(502, { ok: false, code: e.code, error: e.message, detail: e.detail, app: appView(app) });
          throw e;
        }
      }
      if (!sub && req.method === 'GET') return send(200, { ok: true, app: appView(app) });
    }

    if (url.pathname === '/api/apps' && req.method === 'GET') {
      return send(200, { ok: true, apps: [...apps.values()].map(appView) });
    }

    if (url.pathname === '/api/geo/resolve' && req.method === 'POST') {
      return send(200, { ok: true, ids: resolveGeoIds(body) });
    }

    return send(404, { ok: false, error: 'নেই এমন রুট' });
  } catch (e) {
    console.error('[SITE] error:', e?.code || '', e?.message || e);
    if (e instanceof BdrisApiError) return send(502, { ok: false, code: e.code, error: e.message, detail: e.detail });
    return send(500, { ok: false, error: e?.message || String(e) });
  }
});

// static
{
  const serve = (req, res, url) => {
    const file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404); return res.end('404'); }
      const ext = path.extname(full).toLowerCase();
      const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      res.end(data);
    });
  };
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) serve(req, res, url);
  });
}

server.listen(PORT, () => {
  console.log(`\n[BDRIS Local Site — V153 API-ONLY] http://localhost:${PORT}`);
  console.log('কোনো Chrome/Extension নেই — Stage A–E সব সরাসরি API দিয়ে।');
  console.log('নিয়ম: কুকি/CSRF/OTP শুধু মেমোরিতে; সাবমিটের আগে CONFIRM-SUBMIT লিখতে হবে।\n');
});
