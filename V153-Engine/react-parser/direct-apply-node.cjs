const http = require('http');
const { PlaywrightBrowserManager } = require('../src/playwright-browser-manager.js');
const { BdrisSession } = require('./direct-apply-api-client.cjs');
const { resolveDocumentTypeId } = require('./direct-apply-document-mapping.cjs');

const PORT = Number(process.env.DIRECT_APPLY_NODE_PORT || 62533);
const HOST = '127.0.0.1';
const sessions = new Map();
const DIRECT_APPLY_TTL_MS = 2 * 60 * 60 * 1000;

function logStep(id, step, detail = '') {
  const shortId = String(id || '').slice(0, 8) || 'system';
  const suffix = detail ? ` â€” ${detail}` : '';
  console.log(`[DIRECT-APPLY][${shortId}] ${step}${suffix}`);
}

const manager = new PlaywrightBrowserManager({
  onEvent: async (event) => {
    const key = String(event?.sessionKey || '');
    const r = sessions.get(key);
    if (!r) return;
    r.updatedAt = new Date().toISOString();
    if (event.type === 'BDRIS_DOCUMENT_READY') {
      r.documentReady = true;
      r.stage = 'document-ready';
      logStep(key, 'DOCUMENT_READY', 'BDRIS à¦¡à¦•à§à¦®à§‡à¦¨à§à¦Ÿ à¦ªà§‡à¦œ à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤');
    } else if (event.type === 'BDRIS_STAGE_ERROR') {
      r.lastBridgeError = String(event.message || 'BDRIS stage error').slice(0, 700);
      r.error = r.lastBridgeError;
      logStep(key, 'STAGE_ERROR', r.lastBridgeError);
    }
  }
});async function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [id, rec] of sessions) {
    if (rec.state === 'submitting' || now - Date.parse(rec.createdAt) < DIRECT_APPLY_TTL_MS) continue;
    await manager.closeSession(id).catch(() => {});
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
    stepLogs: Array.isArray(r.stepLogs) ? r.stepLogs.slice(-40) : [],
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

function recordStep(r, step, detail = '') {
  if (!r) return;
  const line = `[${new Date().toLocaleTimeString('en-GB', { hour12: false })}] ${step}${detail ? ' â€” ' + detail : ''}`;
  r.stepLogs = Array.isArray(r.stepLogs) ? [...r.stepLogs.slice(-39), line] : [line];
  r.updatedAt = new Date().toISOString();
  logStep(r.id, step, detail);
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

function jsonBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('880') && digits.length === 13) return '+' + digits;
  if (digits.startsWith('01') && digits.length === 11) return '+88' + digits;
  throw Object.assign(new Error('à¦¸à¦ à¦¿à¦• à§§à§§ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° à¦¬à¦¾à¦‚à¦²à¦¾à¦¦à§‡à¦¶à¦¿ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° (01XXXXXXXXX) à¦¦à¦¿à¦¨'), { statusCode: 400 });
}

function localPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('880') && digits.length === 13) return digits.slice(2);
  if (digits.startsWith('01') && digits.length === 11) return digits;
  throw Object.assign(new Error('à¦¸à¦ à¦¿à¦• à§§à§§ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° à¦¬à¦¾à¦‚à¦²à¦¾à¦¦à§‡à¦¶à¦¿ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° (01XXXXXXXXX) à¦¦à¦¿à¦¨'), { statusCode: 400 });
}

function sameAddress(a, b) {
  if (!a || !b) return false;
  const keys = ['country', 'division', 'district', 'upazila', 'union', 'ward', 'postOfficeBn', 'postOfficeEn', 'postCode', 'villageBn', 'villageEn', 'houseRoadBn', 'houseRoadEn'];
  return keys.every(k => String(a[k] || '').trim() === String(b[k] || '').trim());
}

function liveGeoFromSnapshot(snap) {
  const one = prefix => {
    const div = snap[prefix + 'Div'] || '';
    const dist = snap[prefix + 'Dist'] || '';
    const upa = snap[prefix + 'CityCorpCantOrUpazila'] || '';
    const uni = snap[prefix + 'PaurasavaOrUnion'] || '';
    const locId = snap[prefix + 'LocationId'] || snap[prefix + 'GeolocationId'] || '';
    return {
      divisionId: div,
      districtId: dist,
      upazilaOrCityCorpId: upa,
      unionOrWardId: uni,
      locationId: locId,
      apiResolved: Boolean(locId || (dist && upa))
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
  const applicant = r.data?.applicant || {};
  const personNameBn = [p.firstNameBn, p.lastNameBn].map(x => String(x || '').trim()).filter(Boolean).join(' ');
  const personNameEn = [p.firstNameEn, p.lastNameEn].map(x => String(x || '').trim()).filter(Boolean).join(' ');
  const birthYear = Number(String(p.birthDate || '').split(/[/-]/).pop());
  const inferredRelation = birthYear && birthYear >= 2008 ? 'OTHERS' : 'SELF';
  const relation = String(applicant.relation || inferredRelation).trim().toUpperCase();
  return {
    appType: 'BIRTH_REGISTRATION_APPLICATION',
    phone,
    relation,
    applicantName: String(applicant.name || applicant.nameEn || (relation === 'SELF' ? personNameEn : '')).trim(),
    applicantBrn: String(applicant.brn || applicant.birthRegistrationNumber || '').trim(),
    applicantDob: String(applicant.dob || applicant.birthDate || '').trim(),
    officeAddressType: r.officeAddressType || 'PERMANENT',
    personNameBn,
    personNameEn,
    fatherNameEn: String(f.nameEn || '').trim(),
    motherNameEn: String(m.nameEn || '').trim()
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntilDocumentPageReady(id, timeoutMs = 95000) {
  const deadline = Date.now() + timeoutMs;
  let stableReadyChecks = 0;
  while (Date.now() < deadline) {
    const r = sessions.get(id);
    if (r?.lastBridgeError) throw new Error(r.lastBridgeError);
    const pwSession = manager.sessions.get(id);
    if (pwSession?.lastError) throw new Error(pwSession.lastError);

    // Match the WhatsApp Bot gate: the content bridge must explicitly report
    // BDRIS_DOCUMENT_READY after its complete form/address flow and
    // openAttachmentsWhenReady() have finished. A generic file input alone
    // can exist before the actual document step is ready.
    if (pwSession?.state === 'documents' && pwSession?.page && !pwSession.page.isClosed()) {
      const dom = await pwSession.page.evaluate(() => {
        const input = document.querySelector("input[type='file'][name='files'],input[type='file']");
        return {
          hasFileInput: !!input,
          inputCount: document.querySelectorAll("input[type='file']").length,
          url: location.href
        };
      }).catch(() => ({ hasFileInput: false, inputCount: 0, url: '' }));
      if (dom.hasFileInput) {
        stableReadyChecks++;
        if (stableReadyChecks >= 2) {
          if (r) {
            r.documentReady = true;
            r.documentReadyAt = new Date().toISOString();
          }
          logStep(id, 'DOCUMENT_READY_CONFIRMED', 'Bot-এর BDRIS_DOCUMENT_READY signal + file input দুইবার যাচাই হয়েছে');
          return true;
        }
      } else {
        stableReadyChecks = 0;
      }
    } else {
      stableReadyChecks = 0;
    }
    await sleep(350);
  }
  const pwSession = manager.sessions.get(id);
  throw new Error(pwSession?.state === 'documents'
    ? 'BDRIS_DOCUMENT_READY signal এসেছে, কিন্তু file input পাওয়া যায়নি'
    : 'BDRIS-এর BDRIS_DOCUMENT_READY signal ৯৫ সেকেন্ডেও আসেনি; নিরাপত্তার জন্য ডকুমেন্ট Upload শুরু করা হয়নি');
}
async function startSession(b) {
  const id = String(b.sessionId || '');
  if (!id) throw Object.assign(new Error('sessionId required'), { statusCode: 400 });
  if (sessions.has(id)) throw Object.assign(new Error('Session already exists'), { statusCode: 409 });
  const data = b.data;
  const sourceRaw = typeof b.raw === 'string' ? b.raw : '';
  console.log(`[DIRECT-APPLY RAW] stage=node-start session=${id.slice(0,8)} rawLength=${sourceRaw.length}`);
  if (!data || typeof data !== 'object' || !data.person) {
    throw Object.assign(new Error('Application JSON with person object required'), { statusCode: 400 });
  }
  if (b.consent !== true) {
    throw Object.assign(new Error('Review and consent required'), { statusCode: 403 });
  }
  const incomingDocs = Array.isArray(b.documents) ? b.documents : [];
  const queue = incomingDocs.map((doc, idx) => {
    const buf = Buffer.from(String(doc.dataBase64 || ''), 'base64');
    if (!buf.length || buf.length > 2 * 1024 * 1024) {
      throw Object.assign(new Error(`Document ${idx + 1} à¦–à¦¾à¦²à¦¿ à¦…à¦¥à¦¬à¦¾ à§¨ MB-à¦à¦° à¦¬à§‡à¦¶à¦¿`), { statusCode: 413 });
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
  const officeAddressType = String(b.officeAddressType || 'PERMANENT').toUpperCase() === 'BIRTHPLACE' ? 'BIRTHPLACE' : 'PERMANENT';
  payloadData.officeType = officeAddressType;

  const r = {
    id,
    data: payloadData,
    consent: true,
    officeAddressType,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    state: 'starting',
    stage: 'playwright-fill-started',
    stepLogs: [],
    documentReady: false,
    lastBridgeError: '',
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
  recordStep(r, 'QUEUE_READY', `${queue.length}à¦Ÿà¦¿ à¦¡à¦•à§à¦®à§‡à¦¨à§à¦Ÿ à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤ (à¦…à¦«à¦¿à¦¸ à¦ à¦¿à¦•à¦¾à¦¨à¦¾: ${officeAddressType})`);

  try {
    recordStep(r, 'PLAYWRIGHT_START', 'à¦¬à¦Ÿà§‡à¦° Playwright à¦‡à¦žà§à¦œà¦¿à¦¨ à¦¦à¦¿à§Ÿà§‡ à¦¹à§‹à¦®à¦ªà§‡à¦œ à¦“ à¦«à¦°à§à¦® à¦«à¦¿à¦²à¦¾à¦ª à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡');
    const view = await manager.startApplication({
      sessionKey: id,
      json: payloadData,
      raw: sourceRaw,
      officeType: officeAddressType
    });

    r.stage = 'waiting-document-page';
    recordStep(r, 'FORM_FILL_AND_ADDRESS', 'à¦¬à§à¦¯à¦•à§à¦¤à¦¿à¦—à¦¤, à¦ªà¦¿à¦¤à¦¾-à¦®à¦¾à¦¤à¦¾ à¦“ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦ªà§‚à¦°à¦£ à¦“ à¦ªà¦°à¦¬à¦°à§à¦¤à§€ à¦§à¦¾à¦ª à¦šà¦²à¦›à§‡');
    await waitUntilDocumentPageReady(id, Number(b.fillTimeoutMs || 95000));
    recordStep(r, 'DOCUMENT_PAGE_READY', 'à¦¡à¦•à§à¦®à§‡à¦¨à§à¦Ÿ à¦†à¦ªà¦²à§‹à¦¡ à¦¸à§‡à¦•à¦¶à¦¨ à¦“ à¦¡à§à¦°à¦ªà¦¡à¦¾à¦‰à¦¨ à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤');

    const pwSession = manager.sessions.get(id);
    if (pwSession?.page && !pwSession.page.isClosed()) {
      const snapshot = await pwSession.page.evaluate(() => {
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
      }).catch(() => ({}));
      const live = liveGeoFromSnapshot(snapshot);
      for (const k of ['birthPlace', 'permanentAddress', 'presentAddress']) {
        r.data[k] = { ...(r.data[k] || {}), geo: live[k] };
      }
      r.geoResolved = Object.values(live).filter(x => x.apiResolved).length;
    }

    r.stage = 'uploading-documents';
    for (let i = 0; i < r.documentQueue.length; i++) {
      const item = r.documentQueue[i];
      item.status = 'uploading';
      recordStep(r, `UPLOAD_DOC_${i + 1}`, `${item.filename} (${item.kind}) à¦†à¦ªà¦²à§‹à¦¡ à¦¹à¦šà§à¦›à§‡`);
      await manager.uploadFile({
        sessionKey: id,
        base64: item.data.toString('base64'),
        fileName: item.filename,
        mimeType: item.contentType,
        index: i + 1
      });
      item.status = 'uploaded';
      item.attachmentId = `dom-${i + 1}`;
      r.documents[item.kind] = {
        attachmentId: item.attachmentId,
        typeId: item.typeId,
        filename: item.filename,
        contentType: item.contentType,
        data: item.data
      };
      recordStep(r, `UPLOAD_DOC_${i + 1}_DONE`, `${item.filename} à¦†à¦ªà¦²à§‹à¦¡ à¦¸à¦®à§à¦ªà¦¨à§à¦¨`);
    }
    r.documentsUploaded = true;
    r.stage = 'documents-uploaded';

    r.stage = 'opening-preview';
    recordStep(r, 'PREVIEW_OPENING', 'Preview / OTP à¦ªà§‡à¦œ à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤ à¦¹à¦šà§à¦›à§‡');
    const year = Number(String(r.data?.person?.birthDate || '').split(/[/-]/).pop());
    const relation = year && year <= 2007 ? 'SELF' : 'OTHERS';
    await manager.finalizePreview({ sessionKey: id, relation });

    const shot = await manager.screenshot({ sessionKey: id, fullPage: true }).catch(() => null);
    r.previewReady = true;
    r.previewScreenshot = shot?.dataUrl || '';
    recordStep(r, 'PREVIEW_READY', 'Preview à¦¸à§à¦•à§à¦°à¦¿à¦¨à¦¶à¦Ÿ à¦“ à¦®à§‹à¦¬à¦¾à¦‡à¦² OTP à¦§à¦¾à¦ª à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤');

    if (pwSession?.context && pwSession?.page && !pwSession.page.isClosed()) {
      const cookies = await pwSession.context.cookies().catch(() => []);
      const cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
      const csrf = await pwSession.page.evaluate(() =>
        document.querySelector('meta[name="_csrf"]')?.content ||
        document.querySelector('meta[name="csrf-token"]')?.content ||
        document.querySelector('input[name="_csrf"]')?.value || ''
      ).catch(() => '');
      const api = new BdrisSession({
        applicationId: id,
        profileId: id,
        sessionId: id,
        baseUrl: new URL(pwSession.page.url()).origin,
        cookieHeader,
        csrfToken: csrf
      });
      await api.initialize().catch(() => ({ cookies: cookies.length }));
      r.api = api;
    }

    r.browserView = view;
    r.state = 'awaiting-phone';
    r.stage = 'awaiting-phone';
    r.updatedAt = new Date().toISOString();
    return safeView(r);
  } catch (e) {
    r.state = 'error';
    r.stage = 'start-failed';
    r.error = String(e.message || e).slice(0, 500);
    recordStep(r, 'ERROR', r.error);
    await manager.closeSession(id).catch(() => {});
    sessions.delete(id);
    throw e;
  }
}

async function sendOtp(id, rawPhone) {
  const r = requireSession(id);
  if (!r.consent) throw Object.assign(new Error('Review/consent required'), { statusCode: 403 });
  if (!r.previewReady && !r.documentsUploaded && !['awaiting-phone', 'awaiting-otp'].includes(r.state)) {
    throw Object.assign(new Error('à¦†à¦—à§‡ Preview à¦§à¦¾à¦ª à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤ à¦¹à¦¤à§‡ à¦¹à¦¬à§‡'), { statusCode: 409 });
  }
  if (!['awaiting-phone', 'awaiting-otp'].includes(r.state)) {
    throw Object.assign(new Error('OTP session ready à¦¨à§Ÿ'), { statusCode: 409 });
  }
  const phoneIntl = normalizePhone(rawPhone);
  const phoneLocal = localPhone(rawPhone);
  const params = appParams(r, phoneIntl);
  recordStep(r, 'OTP_SEND', `${phoneLocal} à¦¨à¦®à§à¦¬à¦°à§‡ OTP à¦…à¦¨à§à¦°à§‹à¦§ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à¦šà§à¦›à§‡`);
  // React Direct Apply uses the same per-application BDRIS CSRF/session-cookie
  // OTP path as the WhatsApp Bot. Create or reuse its linked Keeper automatically;
  // users must not need to run the manual "/otp keper" command.
  recordStep(r, 'OTP_KEEPER_PREPARE', 'Preparing linked BDRIS CSRF OTP Keeper for this application');
  const keeper = await manager.createManualOtpKeeper({ sessionKey: id });
  if (!keeper?.ok) throw Object.assign(new Error('এই আবেদনের OTP Keeper প্রস্তুত হয়নি'), { statusCode: 503 });
  const otpRes = await manager.sendOtp({
    sessionKey: id,
    phone: phoneLocal,
    otpContext: params,
    csrfTokenMode: true
  });
  r.phone = phoneIntl;
  r.localPhone = phoneLocal;
  r.otpSent = true;
  r.state = 'awaiting-otp';
  r.stage = 'otp-requested';
  recordStep(r, 'OTP_SENT', otpRes.message || 'OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡');
  return { ok: true, httpStatus: otpRes.httpStatus || 200, stage: r.stage, state: r.state, serverMessage: otpRes.message || 'OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡' };
}

async function submitWithOtp(id, rawOtp, confirmed) {
  const r = requireSession(id);
  if (r.submitIntent) {
    throw Object.assign(new Error('Submit already attempted; inspect official status before retry'), { statusCode: 409 });
  }
  if (confirmed !== true) {
    throw Object.assign(new Error('Explicit submit confirmation required'), { statusCode: 403 });
  }
  if (!r.consent || !r.otpSent) {
    throw Object.assign(new Error('à¦†à¦—à§‡ OTP à¦ªà¦¾à¦ à¦¿à§Ÿà§‡ Submit à¦•à¦°à¦¤à§‡ à¦¹à¦¬à§‡'), { statusCode: 403 });
  }
  const otp = String(rawOtp || '').replace(/\D/g, '').trim();
  if (!/^\d{4,8}$/.test(otp)) {
    throw Object.assign(new Error('à¦¸à¦ à¦¿à¦• à§ª-à§® à¦¡à¦¿à¦œà¦¿à¦Ÿà§‡à¦° OTP à¦¦à¦¿à¦¨'), { statusCode: 400 });
  }
  if (r.state === 'submitting') {
    throw Object.assign(new Error('Submit already in progress'), { statusCode: 409 });
  }
  r.submitIntent = true;
  r.state = 'submitting';
  r.stage = 'submitting-otp';
  recordStep(r, 'OTP_SUBMIT', 'OTP à¦¯à¦¾à¦šà¦¾à¦‡ à¦“ à¦šà§‚à§œà¦¾à¦¨à§à¦¤ à¦†à¦¬à§‡à¦¦à¦¨ à¦œà¦®à¦¾ à¦¹à¦šà§à¦›à§‡');
  try {
    const res = await manager.submitOtp({
      sessionKey: id,
      otp,
      phone: r.phone,
      otpContext: appParams(r, r.phone)
    });
    const shot = await manager.screenshot({ sessionKey: id, fullPage: true }).catch(() => null);
    r.finalScreenshot = shot?.dataUrl || r.previewScreenshot || '';
    r.otpVerified = true;
    r.state = 'completed';
    r.stage = 'completed';
    r.applicationNumber = res?.applicationNumber || '';
    r.serverMessage = res?.serverMessage || 'BDRIS à¦†à¦¬à§‡à¦¦à¦¨ à¦—à§à¦°à¦¹à¦£ à¦•à¦°à§‡à¦›à§‡';
    recordStep(r, 'COMPLETED', `Application No: ${r.applicationNumber || 'CONFIRMED'}`);
    return {
      ok: true,
      state: r.state,
      stage: r.stage,
      applicationNumber: r.applicationNumber,
      serverMessage: r.serverMessage,
      finalScreenshot: r.finalScreenshot
    };
  } catch (e) {
    r.state = 'awaiting-otp';
    r.stage = 'otp-failed';
    r.submitIntent = false;
    r.error = String(e.message || e).slice(0, 500);
    recordStep(r, 'SUBMIT_ERROR', r.error);
    throw e;
  }
}

async function closeDirectSession(id) {
  const r = sessions.get(String(id));
  await manager.closeSession(String(id)).catch(() => {});
  if (r) {
    recordStep(r, 'CLOSED', 'à¦¸à§‡à¦¶à¦¨ à¦¬à¦¨à§à¦§ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡');
    r.state = 'closed';
    r.stage = 'closed';
  }
  sessions.delete(String(id));
  return { ok: true, closed: true };
}

process.on('uncaughtException', err => {
  console.error('[DIRECT-APPLY][UNCAUGHT]', err && err.stack || err);
});
process.on('unhandledRejection', err => {
  console.error('[DIRECT-APPLY][UNHANDLED]', err && err.stack || err);
});
const server = http.createServer(async (req, res) => {
  try {
    if (!local(req)) return sendJson(res, 403, { error: 'Local access only' });
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'direct-apply-node', port: PORT, sessions: sessions.size });
    }
    if (req.method === 'GET' && url.pathname === '/session') {
      const id = url.searchParams.get('sessionId') || '';
      return sendJson(res, 200, safeView(requireSession(id)));
    }
    if (req.method === 'POST' && url.pathname === '/session/start') {
      const body = await jsonBody(req);
      const view = await startSession(body);
      return sendJson(res, 200, view);
    }
    if (req.method === 'POST' && url.pathname === '/otp/send') {
      const body = await jsonBody(req);
      const out = await sendOtp(body.sessionId, body.phone);
      return sendJson(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/application/submit') {
      const body = await jsonBody(req);
      const out = await submitWithOtp(body.sessionId, body.otp, body.confirmSubmit);
      return sendJson(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/session/close') {
      const body = await jsonBody(req);
      const out = await closeDirectSession(body.sessionId);
      return sendJson(res, 200, out);
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    const status = Number(e?.statusCode) || 500;
    return sendJson(res, status, { error: String(e?.message || e).slice(0, 500) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[DIRECT-APPLY] listening on http://${HOST}:${PORT}`);
});
