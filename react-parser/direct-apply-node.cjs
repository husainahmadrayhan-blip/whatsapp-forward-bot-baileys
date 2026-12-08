'use strict';
const http = require('http');
const path = require('path');
const fs = require('fs');
const { PlaywrightSessionManager } = require('./direct-apply-playwright-manager.cjs');
const { BdrisSession } = require('./direct-apply-api-client.cjs');
const { mapReactJsonToApiFields } = require('./direct-apply-json-mapper.cjs');
const { resolveDocumentTypeId, resolveUploadFieldName } = require('./direct-apply-document-mapping.cjs');

const PORT = Number(process.env.DIRECT_APPLY_NODE_PORT || 62533);
const HOST = '127.0.0.1';
const HEADLESS = String(process.env.PW_HEADLESS ?? 'true') === 'true';
const manager = new PlaywrightSessionManager({
  contentScript: path.join(__dirname, 'playwright', 'content.js'),
  headless: HEADLESS,
  maxSessions: Math.max(1, Number(process.env.PW_MAX_SESSIONS || 6))
});
const sessions = new Map();
const DIRECT_APPLY_TTL_MS = 2 * 60 * 60 * 1000;

async function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [id, rec] of sessions) {
    if (rec.state === 'submitting' || now - Date.parse(rec.createdAt) < DIRECT_APPLY_TTL_MS) continue;
    await manager.close(id).catch(() => {});
    sessions.delete(id);
  }
}
const cleanupTimer = setInterval(() => cleanupExpiredSessions().catch(() => {}), 30 * 60 * 1000);
cleanupTimer.unref();

function safeView(r) {
  const queue = Array.isArray(r.documentQueue) ? r.documentQueue : [];
  return {
    id: r.id,
    state: r.state,
    stage: r.stage,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    consent: r.consent,
    documentsUploaded: !!r.documentsUploaded,
    previewReady: !!r.previewReady,
    previewScreenshot: r.previewScreenshot || '',
    finalScreenshot: r.finalScreenshot || '',
    otpSent: !!r.otpSent,
    otpVerified: !!r.otpVerified,
    documentQueue: queue.map((d, idx) => ({
      index: idx + 1,
      kind: d.kind,
      filename: d.filename,
      status: d.status || 'queued',
      attachmentId: d.attachmentId || '',
      typeId: d.typeId || '',
      error: d.error || ''
    })),
    documents: Object.entries(r.documents || {}).map(([kind, d]) => ({
      kind,
      filename: d.filename,
      attachmentId: String(d.attachmentId || ''),
      typeId: String(d.typeId || '')
    })),
    applicationNumber: r.applicationNumber || '',
    serverMessage: r.serverMessage || '',
    submitIntent: !!r.submitIntent,
    error: r.error || '',
    geoResolved: r.geoResolved || 0,
    browser: r.browserView || null
  };
}

function requireSession(id) {
  const r = sessions.get(String(id));
  if (!r) throw Object.assign(new Error('Direct Apply session not found'), { statusCode: 404 });
  return r;
}

function local(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.host === req.headers.host && ['http:', 'https:'].includes(u.protocol);
  } catch {
    return false;
  }
}

function send(res, status, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': b.length,
    'Cache-Control': 'no-store'
  });
  res.end(b);
}

function readBody(req, max = 35 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error('Request too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function normalizePhone(raw) {
  let s = String(raw || '').replace(/\D/g, '');
  if (s.startsWith('00880')) s = s.slice(2);
  if (s.startsWith('01') && s.length === 11) s = '880' + s.slice(1);
  if (!/^8801[3-9]\d{8}$/.test(s)) {
    throw Object.assign(new Error('Valid Bangladesh mobile number required'), { statusCode: 400 });
  }
  return s;
}

function localPhone(raw) {
  const full = normalizePhone(raw);
  return '0' + full.slice(3);
}

function liveGeoFromSnapshot(snapshot) {
  const numeric = v => (/^\d+$/.test(String(v || '').trim()) ? String(v).trim() : '');
  const one = prefix => {
    const divisionId = numeric(snapshot[prefix + 'Div']);
    const districtId = numeric(snapshot[prefix + 'Dist']);
    const upazilaId = numeric(snapshot[prefix + 'CityCorpCantOrUpazila']);
    const unionId = numeric(snapshot[prefix + 'PaurasavaOrUnion']);
    const locationId = numeric(snapshot[prefix + 'LocationId']);
    const geolocationId = numeric(snapshot[prefix + 'GeolocationId']);
    return {
      apiResolved: !!locationId,
      divisionId,
      districtId,
      upazilaId,
      unionId,
      bdrisLocationId: locationId,
      locationId,
      geolocationId
    };
  };
  return {
    birthPlace: one('birthPlace'),
    permanentAddress: one('permAddr'),
    presentAddress: one('prsntAddr')
  };
}

function appParams(r, phone) {
  const p = r.data?.person || {};
  const f = r.data?.father || {};
  const m = r.data?.mother || {};
  const year = Number(String(p.birthDate || '').split(/[/-]/).pop());
  const isChild = year && year >= 2008;
  return {
    appType: 'BIRTH_REGISTRATION_APPLICATION',
    phone,
    relation: isChild ? 'OTHERS' : 'SELF',
    applicantName: isChild
      ? 'MST NIPA AKTER'
      : [p.firstNameEn, p.lastNameEn].map(x => String(x || '').trim()).filter(Boolean).join(' ') ||
        [p.firstNameBn, p.lastNameBn].map(x => String(x || '').trim()).filter(Boolean).join(' '),
    applicantBrn: isChild ? '19875919471036920' : '',
    applicantDob: isChild ? '10/08/1987' : '',
    officeAddressType: r.officeAddressType || 'BIRTHPLACE',
    personNameBn: [p.firstNameBn, p.lastNameBn].map(x => String(x || '').trim()).filter(Boolean).join(' '),
    personNameEn: [p.firstNameEn, p.lastNameEn].map(x => String(x || '').trim()).filter(Boolean).join(' '),
    fatherNameEn: String(f.nameEn || '').trim(),
    motherNameEn: String(m.nameEn || '').trim()
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntilDocumentPageReady(id, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const br = manager.require(id);
    if (br.lastError) throw new Error(br.lastError);
    if (br.documentReady) return true;
    const hasInput = await br.page
      .evaluate(() => !!document.querySelector("input[type='file'][name='files'],input[type='file']"))
      .catch(() => false);
    if (hasInput) {
      br.documentReady = true;
      return true;
    }
    await sleep(350);
  }
  throw new Error('BDRIS ডকুমেন্ট আপলোড পেজ ৪৫ সেকেন্ডেও প্রস্তুত হয়নি');
}

async function uploadSingleDomDocument(id, item, index) {
  const br = manager.require(id);
  const startRes = await manager.dispatch(id, {
    type: 'BDRIS_ACTION',
    action: 'UPLOAD_FILE',
    index: String(index),
    name: item.filename || `document-${index}.jpg`,
    mime: item.contentType || 'image/jpeg',
    base64: item.data.toString('base64')
  });
  if (!startRes?.ok) {
    throw new Error(startRes?.error || `Document ${index} upload start failed`);
  }
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    await sleep(400);
    const st = await manager.dispatch(id, {
      type: 'BDRIS_ACTION',
      action: 'CHECK_UPLOAD_STATUS',
      index: String(index)
    });
    if (st?.status === 'success') {
      return { ok: true, committedCount: st.committedCount || index };
    }
    if (st?.status === 'failed') {
      throw new Error(st.error || `Document ${index} BDRIS upload rejected`);
    }
  }
  throw new Error(`Document ${index} BDRIS upload timeout`);
}

async function advanceToPreviewPage(id, data) {
  const br = manager.require(id);
  const year = Number(String(data?.person?.birthDate || '').split(/[/-]/).pop());
  const relation = year && year <= 2007 ? 'SELF' : 'OTHERS';
  const fin = await manager.dispatch(id, {
    type: 'BDRIS_ACTION',
    action: 'FINALIZE_PREVIEW',
    relation
  });
  if (!fin?.ok) throw new Error(fin?.error || 'Preview button click failed');
  await sleep(1200);
  await manager.dispatch(id, {
    type: 'BDRIS_ACTION',
    action: 'CONFIRM_PREVIEW_DOCUMENTS'
  }).catch(() => {});
  const ready = await manager.dispatch(id, {
    type: 'BDRIS_ACTION',
    action: 'WAIT_PREVIEW_READY'
  });
  if (!ready?.ok) throw new Error(ready?.error || 'BDRIS Preview/OTP page ready হয়নি');
  let previewScreenshot = '';
  try {
    const shot = await br.page.screenshot({ fullPage: true, type: 'jpeg', quality: 75 });
    previewScreenshot = 'data:image/jpeg;base64,' + shot.toString('base64');
  } catch (_) {}
  return { previewReady: true, previewScreenshot };
}

// Step 1: Start Playwright, fill BDRIS form, upload 2 queued documents, open Preview/OTP page
async function startSession(b) {
  const id = String(b.sessionId || '');
  if (!id) throw Object.assign(new Error('sessionId required'), { statusCode: 400 });
  if (sessions.has(id)) throw Object.assign(new Error('Session already exists'), { statusCode: 409 });
  const data = b.data;
  if (!data || typeof data !== 'object' || !data.person) {
    throw Object.assign(new Error('Application JSON with person object required'), { statusCode: 400 });
  }
  if (b.consent !== true) {
    throw Object.assign(new Error('Review and consent required'), { statusCode: 403 });
  }
  const incomingDocs = Array.isArray(b.documents) ? b.documents : [];
  if (incomingDocs.length < 2) {
    throw Object.assign(new Error('আগে ২টি ডকুমেন্ট (Parent ও Medical/Certificate) Queue-তে দিন'), { statusCode: 400 });
  }

  const queue = incomingDocs.slice(0, 2).map((doc, idx) => {
    const buf = Buffer.from(String(doc.dataBase64 || ''), 'base64');
    if (!buf.length || buf.length > 2 * 1024 * 1024) {
      throw Object.assign(new Error(`Document ${idx + 1} খালি অথবা ২ MB-এর বেশি`), { statusCode: 413 });
    }
    return {
      kind: doc.kind || (idx === 0 ? 'parent' : 'medical'),
      filename: String(doc.filename || `document-${idx + 1}.jpg`),
      contentType: String(doc.contentType || 'image/jpeg'),
      data: buf,
      status: 'queued',
      attachmentId: '',
      typeId: resolveDocumentTypeId(idx + 1, data?.person?.birthDate, []),
      error: ''
    };
  });

  const payloadData = structuredClone(data);
  payloadData.__botSessionKey = id;
  const r = {
    id,
    data: payloadData,
    consent: true,
    officeAddressType: String(b.officeAddressType || 'BIRTHPLACE'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    state: 'starting',
    stage: 'playwright-fill-started',
    documentQueue: queue,
    documents: {},
    documentsUploaded: false,
    previewReady: false,
    previewScreenshot: '',
    finalScreenshot: '',
    otpSent: false,
    otpVerified: false,
    applicationNumber: '',
    serverMessage: '',
    error: ''
  };
  sessions.set(id, r);

  try {
    const view = await manager.create({
      applicationId: id,
      profileId: id,
      sessionId: id,
      data: payloadData,
      addressType: 'ALL',
      url: b.targetUrl || process.env.BDRIS_APPLICATION_URL || 'https://bdris.gov.bd/br/application'
    });
    const br = manager.require(id);

    // Wait for BDRIS form fill + navigation to Document Upload page
    r.stage = 'waiting-document-page';
    await waitUntilDocumentPageReady(id, Number(b.fillTimeoutMs || 45000));

    // Capture live Geo IDs resolved on the BDRIS page
    const snapshot = await br.page.evaluate(() => {
      const out = {};
      for (const name of [
        'birthPlaceDiv', 'birthPlaceDist', 'birthPlaceCityCorpCantOrUpazila', 'birthPlacePaurasavaOrUnion', 'birthPlaceLocationId', 'birthPlaceGeolocationId',
        'permAddrDiv', 'permAddrDist', 'permAddrCityCorpCantOrUpazila', 'permAddrPaurasavaOrUnion', 'permAddrLocationId', 'permAddrGeolocationId',
        'prsntAddrDiv', 'prsntAddrDist', 'prsntAddrCityCorpCantOrUpazila', 'prsntAddrPaurasavaOrUnion', 'prsntAddrLocationId', 'prsntAddrGeolocationId'
      ]) {
        const e = document.querySelector('[name="' + name + '"]') || document.getElementById(name);
        out[name] = e?.value || '';
      }
      return out;
    });
    const live = liveGeoFromSnapshot(snapshot);
    for (const k of ['birthPlace', 'permanentAddress', 'presentAddress']) {
      r.data[k] = { ...(r.data[k] || {}), geo: live[k] };
    }
    r.geoResolved = Object.values(live).filter(x => x.apiResolved).length;

    // Upload Document 1 & Document 2 sequentially from queue BEFORE OTP
    r.stage = 'uploading-documents';
    for (let i = 0; i < r.documentQueue.length; i++) {
      const item = r.documentQueue[i];
      item.status = 'uploading';
      await uploadSingleDomDocument(id, item, i + 1);
      item.status = 'uploaded';
      item.attachmentId = `dom-${i + 1}`;
      r.documents[item.kind] = {
        attachmentId: item.attachmentId,
        typeId: item.typeId,
        filename: item.filename,
        contentType: item.contentType,
        data: item.data
      };
    }
    r.documentsUploaded = true;
    r.stage = 'documents-uploaded';

    // Advance to BDRIS Preview / OTP page
    r.stage = 'opening-preview';
    const preview = await advanceToPreviewPage(id, r.data);
    r.previewReady = preview.previewReady;
    r.previewScreenshot = preview.previewScreenshot;

    const cookies = await br.context.cookies();
    const cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
    const csrf = await br.page.evaluate(() =>
      document.querySelector('meta[name="_csrf"]')?.content ||
      document.querySelector('meta[name="csrf-token"]')?.content ||
      document.querySelector('input[name="_csrf"]')?.value || ''
    ).catch(() => '');
    const api = new BdrisSession({
      applicationId: id,
      profileId: id,
      sessionId: id,
      baseUrl: new URL(br.page.url()).origin,
      cookieHeader,
      csrfToken: csrf
    });
    await api.initialize().catch(() => ({ cookies: cookies.length }));

    r.api = api;
    r.browserView = view;
    r.state = 'awaiting-phone';
    r.stage = 'awaiting-phone';
    r.updatedAt = new Date().toISOString();
    return safeView(r);
  } catch (e) {
    r.state = 'error';
    r.stage = 'start-failed';
    r.error = String(e.message || e).slice(0, 500);
    await manager.close(id).catch(() => {});
    sessions.delete(id);
    throw e;
  }
}

// Step 2: Send OTP after 2 documents are uploaded & Preview page is open
async function sendOtp(id, rawPhone) {
  const r = requireSession(id);
  if (!r.consent) throw Object.assign(new Error('Review/consent required'), { statusCode: 403 });
  if (!r.documentsUploaded || !r.previewReady) {
    throw Object.assign(new Error('আগে ২টি ডকুমেন্ট আপলোড ও Preview পেজ প্রস্তুত হতে হবে'), { statusCode: 409 });
  }
  if (!['awaiting-phone', 'awaiting-otp'].includes(r.state)) {
    throw Object.assign(new Error('OTP session ready নয়'), { statusCode: 409 });
  }
  const phoneIntl = normalizePhone(rawPhone);
  const phoneLocal = localPhone(rawPhone);
  const params = appParams(r, phoneIntl);
  const domOtp = await manager.dispatch(id, {
    type: 'BDRIS_ACTION',
    action: 'SEND_OTP',
    value: phoneLocal,
    otpContext: params
  });
  if (!domOtp?.ok) {
    throw Object.assign(new Error(domOtp?.error || 'BDRIS OTP পাঠানো ব্যর্থ হয়েছে'), { statusCode: 502 });
  }
  r.phone = phoneIntl;
  r.localPhone = phoneLocal;
  r.otpSent = true;
  r.state = 'awaiting-otp';
  r.stage = 'otp-requested';
  r.updatedAt = new Date().toISOString();
  return { ok: true, httpStatus: 200, stage: r.stage, state: r.state, serverMessage: domOtp.serverMessage || 'OTP পাঠানো হয়েছে' };
}

// Step 3: Fill OTP & Final Submit on BDRIS Preview page
async function submitWithOtp(id, rawOtp, confirmed) {
  const r = requireSession(id);
  if (r.submitIntent) {
    throw Object.assign(new Error('Submit already attempted; inspect official status before retry'), { statusCode: 409 });
  }
  if (confirmed !== true) {
    throw Object.assign(new Error('Explicit submit confirmation required'), { statusCode: 403 });
  }
  if (!r.consent || !r.documentsUploaded || !r.otpSent) {
    throw Object.assign(new Error('২টি ডকুমেন্ট আপলোড এবং OTP পাঠানোর পর Submit করা যাবে'), { statusCode: 403 });
  }
  const otp = String(rawOtp || '').replace(/\D/g, '').trim();
  if (!/^\d{4,8}$/.test(otp)) {
    throw Object.assign(new Error('সঠিক ৪-৮ ডিজিটের OTP দিন'), { statusCode: 400 });
  }
  if (r.state === 'submitting') {
    throw Object.assign(new Error('Submit already in progress'), { statusCode: 409 });
  }

  r.submitIntent = true;
  r.state = 'submitting';
  r.stage = 'final-submit-started';
  r.updatedAt = new Date().toISOString();

  try {
    const br = manager.require(id);
    const filled = await manager.dispatch(id, {
      type: 'BDRIS_ACTION',
      action: 'SUBMIT_OTP',
      value: otp,
      phone: r.localPhone || ''
    });
    if (!filled?.ok) {
      r.submitIntent = false;
      r.state = 'awaiting-otp';
      throw new Error(filled?.error || 'OTP বসানো যায়নি');
    }
    const clicked = await manager.dispatch(id, {
      type: 'BDRIS_ACTION',
      action: 'CLICK_OTP_SUBMIT'
    });
    if (!clicked?.ok) {
      r.submitIntent = false;
      r.state = 'awaiting-otp';
      throw new Error(clicked?.error || 'Submit বাটন ক্লিক হয়নি');
    }

    const deadline = Date.now() + 45000;
    let finalRes = null;
    while (Date.now() < deadline) {
      await sleep(500);
      const check = await manager.dispatch(id, {
        type: 'BDRIS_ACTION',
        action: 'READ_SUBMIT_RESULT'
      }).catch(() => null);
      if (check?.status === 'failed') {
        r.submitIntent = false;
        r.state = 'awaiting-otp';
        r.stage = 'otp-submit-rejected';
        r.error = check.error || 'BDRIS OTP/Submit গ্রহণ করেনি';
        throw Object.assign(new Error(r.error), { statusCode: 422 });
      }
      if (check?.status === 'success') {
        finalRes = check;
        break;
      }
    }
    if (!finalRes) {
      throw Object.assign(new Error('৪৫ সেকেন্ডে BDRIS থেকে চূড়ান্ত কনফার্মেশন পাওয়া যায়নি'), { statusCode: 504 });
    }

    let finalScreenshot = '';
    try {
      const shot = await br.page.screenshot({ fullPage: true, type: 'jpeg', quality: 80 });
      finalScreenshot = 'data:image/jpeg;base64,' + shot.toString('base64');
    } catch (_) {}

    r.otpVerified = true;
    r.applicationNumber = String(finalRes.applicationNumber || 'CONFIRMED');
    r.serverMessage = String(finalRes.serverMessage || 'BDRIS আবেদন সফলভাবে জমা হয়েছে');
    r.finalScreenshot = finalScreenshot;
    r.state = 'completed';
    r.stage = 'final-submit-completed';
    r.updatedAt = new Date().toISOString();
    for (const d of r.documentQueue) d.data = null;
    for (const d of Object.values(r.documents)) d.data = null;
    await manager.close(id).catch(() => {});
    r.browserClosed = true;
    return {
      ok: true,
      status: 'success',
      applicationNumber: r.applicationNumber,
      serverMessage: r.serverMessage,
      finalScreenshot: r.finalScreenshot,
      stage: r.stage,
      state: r.state
    };
  } catch (e) {
    if (r.state === 'submitting') {
      r.state = 'error';
      r.stage = 'final-submit-failed';
    }
    r.error = String(e.message || e).slice(0, 500);
    r.updatedAt = new Date().toISOString();
    throw e;
  }
}

async function getStatus(id) {
  const r = requireSession(id);
  let browser;
  if (r.browserClosed) {
    browser = { status: 'closed', applicationId: id };
  } else {
    try {
      browser = manager.view(manager.require(id));
    } catch (e) {
      browser = { ok: false, error: e.message };
    }
  }
  r.browserView = browser;
  return { session: safeView(r), playwright: browser, geoResolved: r.geoResolved || 0 };
}

async function close(id) {
  const r = sessions.get(id);
  if (!r) return { ok: false, missing: true };
  await manager.close(id).catch(() => {});
  r.browserClosed = true;
  r.browserView = { status: 'closed' };
  r.stage = 'playwright-closed';
  r.updatedAt = new Date().toISOString();
  return { ok: true, closed: true, session: safeView(r) };
}

const server = http.createServer(async (req, res) => {
  if (!local(req)) return send(res, 403, { error: 'Local access only' });
  if (!originOk(req)) return send(res, 403, { error: 'Origin rejected' });
  const u = new URL(req.url, 'http://127.0.0.1');
  try {
    if (req.method === 'GET' && u.pathname === '/health') {
      return send(res, 200, { ok: true, name: 'direct-apply-engine', version: '2-bdris-doc-first', activeSessions: manager.sessions.size, maxSessions: manager.maxSessions });
    }
    if (req.method === 'POST' && u.pathname === '/session/start') {
      return send(res, 201, await startSession(await readBody(req)));
    }
    if (req.method === 'POST' && u.pathname === '/otp/send') {
      const b = await readBody(req);
      return send(res, 200, await sendOtp(b.sessionId, b.phone));
    }
    if (req.method === 'POST' && u.pathname === '/application/submit') {
      const b = await readBody(req);
      return send(res, 200, await submitWithOtp(b.sessionId, b.otp, b.confirmSubmit));
    }
    if (req.method === 'GET' && u.pathname === '/session/status') {
      return send(res, 200, await getStatus(u.searchParams.get('id')));
    }
    if (req.method === 'POST' && u.pathname === '/session/close') {
      const b = await readBody(req);
      return send(res, 200, await close(String(b.sessionId || '')));
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    return send(res, e.statusCode || 502, { ok: false, error: String(e.message || e).slice(0, 500) });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log('[DirectApply engine v2] listening ' + HOST + ':' + PORT));
  process.on('SIGTERM', () => { server.close(); manager.shutdown().finally(() => process.exit(0)); });
  process.on('SIGINT', () => { server.close(); manager.shutdown().finally(() => process.exit(0)); });
}

module.exports = {
  server,
  sessions,
  manager,
  safeView,
  normalizePhone,
  localPhone,
  appParams,
  liveGeoFromSnapshot,
  startSession,
  sendOtp,
  submitWithOtp,
  getStatus,
  close
};
