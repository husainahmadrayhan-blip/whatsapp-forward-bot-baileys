/**
 * BDRIS API Client (V153 API-ONLY)
 * ================================
 * Pure HTTP client for the BDRIS application workflow. NO browser runtime:
 * this module must never require puppeteer / puppeteer-core / playwright and
 * never launch Chrome/Chromium. Transport is the native Node fetch.
 *
 * Stages (per BDRIS_MASTER_SPEC):
 *   A. initialize()               - establish authorized session context
 *   B. sendOtp()                  - POST /api/otp/sent
 *   C. verifyOtp(otp)             - POST /api/otp/verify   (isVerified:true)
 *   D. uploadDocument(...)        - POST /admin/doc/upload (multipart/form-data)
 *   E. submitApplication(...)     - POST /br/application   (multipart/form-data)
 *
 * Session isolation: every application gets its own BdrisSession instance with
 * its own cookie jar and CSRF token. Sessions are never shared.
 *
 * Security: cookies / CSRF / OTP values are held only in instance memory and
 * are NEVER written to logs or returned via dashboards.
 */

'use strict';

const crypto = require('crypto');

const DEFAULT_BASE_URL = process.env.BDRIS_BASE_URL || 'https://bdris.gov.bd';
const USER_AGENT = process.env.BDRIS_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = Math.max(5000, parseInt(process.env.BDRIS_HTTP_TIMEOUT_MS, 10) || 45000);

// Error taxonomy (never converted into fake success).
class BdrisApiError extends Error {
  constructor(code, message, detail) { super(message); this.code = code; this.detail = detail; }
}
const ERR = {
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  CSRF_MISMATCH: 'CSRF_MISMATCH',
  OTP_SEND_FAILED: 'OTP_SEND_FAILED',
  OTP_VERIFY_FAILED: 'OTP_VERIFY_FAILED',
  UPLOAD_FAILED: 'UPLOAD_FAILED',
  MISSING_ATTACHMENT_ID: 'MISSING_ATTACHMENT_ID',
  INVALID_APPLICATION_DATA: 'INVALID_APPLICATION_DATA',
  SUBMIT_REJECTED: 'SUBMIT_REJECTED',
  CONNECTION_TIMEOUT: 'CONNECTION_TIMEOUT',
  DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
  SESSION_MISMATCH: 'SESSION_MISMATCH',
  NETWORK: 'NETWORK',
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// --------------------------------------------------------------- cookie jar --
class CookieJar {
  constructor() { this._cookies = new Map(); }
  setFromResponse(res) {
    const raw = typeof res.headers?.raw === 'function' ? res.headers.raw()['set-cookie'] : res.headers?.getSetCookie?.();
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : (res.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : []));
    for (const line of list) {
      const [pair] = String(line).split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this._cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  header() {
    return [...this._cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  get size() { return this._cookies.size; }
}

// ------------------------------------------------------- HTML helpers --------
function extractCsrf(html) {
  if (!html) return '';
  const meta = html.match(/<meta[^>]+name=["']_csrf["'][^>]*content=["']([^"']+)["']/i);
  if (meta) return meta[1];
  const input = html.match(/<input[^>]+name=["']_csrf["'][^>]*value=["']([^"']+)["']/i);
  if (input) return input[1];
  const input2 = html.match(/<input[^>]+value=["']([^"']+)["'][^>]*name=["']_csrf["']/i);
  return input2 ? input2[1] : '';
}

// Success / failure detection mirrors the Extension's observed official
// response patterns (background.js submit-result parser), extended for JSON.
function parseSubmitResult(html, bodyText) {
  const raw = String(html || bodyText || '');
  // Some BDRIS endpoints return JSON while others return an HTML result page.
  // Only explicit official success indicators are accepted; HTTP 200 is not.
  let json = null;
  if (/^\s*[\[{]/.test(raw)) {
    try { json = JSON.parse(raw); } catch (_) {}
  }
  const jsonMessage = json && [json.message, json.msg, json.error, json.description]
    .filter(v => typeof v === 'string').join(' ');
  const jsonApplicationNumber = json && (json.applicationNumber || json.applicationNo || json.application_no || json.appNo);
  const jsonExplicitSuccess = json && (json.success === true || json.isSuccess === true || json.status === 'success' || json.status === 'SUCCESS');
  const ascii = raw;
  // BDRIS result HTML wraps labels and values in separate span elements.
  // Parse visible text, not raw markup, so the label-to-number match survives tags.
  const visible = ascii
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ');
  const errorPatterns = /otp.{0,30}(?:expired|expiry|invalid|incorrect)|(?:expired|invalid|incorrect).{0,30}otp|father gender has to be male|ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|মেয়াদ.{0,20}শেষ|মেয়াদ.{0,20}শেষ|পিতার লিঙ্গ.{0,30}পুরুষ|আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)/i;
  const numberMatch = visible.match(/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
  const successMsg = /সফল\s*ভাবে\s*সাবমিট\s*করা\s*হ[য়য়]েছে|সফলভাবে\s*সাবমিট|সফল\s*ভাবে\s*সাবমিট|application.{0,40}(?:submitted|successfully submitted)/i.test(visible);
  const errorMatch = visible.match(new RegExp(errorPatterns.source, 'i'));
  const jsonSuccess = !!(jsonExplicitSuccess && (jsonApplicationNumber || jsonMessage && /submitted|success|সফল/i.test(jsonMessage)));
  // HTTP 200 alone is never success: require an official message or application number.
  const success = !!(numberMatch || successMsg || jsonSuccess);
  const error = (errorMatch ? errorMatch[0] : jsonMessage && /error|invalid|expired|ভুল|ব্যর্থ|ত্রুটি/i.test(jsonMessage) ? jsonMessage : '').slice(0, 500);
  return { success, applicationNumber: numberMatch ? numberMatch[1] : (jsonApplicationNumber ? String(jsonApplicationNumber) : ''), error };
}

// Safe diagnostics for official BDRIS responses. Keep useful status/body clues,
// but never expose cookies, CSRF, OTP, phone numbers, or long identity numbers.
function redactDiagnosticText(value) {
  return String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' [script omitted] ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' [style omitted] ')
    .replace(/((?:_csrf|csrf|token|cookie|session|otp|password)["'\s:=]+)[^\s&"'<>]+/ig, '$1[REDACTED]')
    .replace(/\b(?:01\d{9}|\d{10,17})\b/g, '[REDACTED_NUMBER]')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim().slice(0, 1200);
}
function safeLocation(value, baseUrl) {
  if (!value) return '';
  try {
    const u = new URL(value, baseUrl);
    for (const key of [...u.searchParams.keys()]) {
      if (/token|csrf|otp|session|phone|mobile|nid|brn/i.test(key)) u.searchParams.set(key, '[REDACTED]');
    }
    return `${u.pathname}${u.search}`.slice(0, 500);
  } catch (_) { return '[invalid location]'; }
}
function classifyOfficialResponse(response, safeUrl) {
  const body = String(response?.text || '');
  const visible = body.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();
  const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/<[^>]*>/g, '').trim().slice(0, 160);
  const low = `${safeUrl || ''} ${title} ${visible}`.toLowerCase();
  let pageKind = 'OTHER';
  let errorCode = 'UNKNOWN_ERROR';
  const path = String(safeUrl || '').split('?')[0];
  const homePath = /^\/(?:br\/)?$/.test(path);
  const hasAuthForm = /<form[^>]*(?:login|signin|authentication)|<input[^>]+type=["']password["']|(?:please\s+sign\s+in|session\s+expired|অনুগ্রহ করে লগ.?ইন)/i.test(body);
  const errorBlocks = [...body.matchAll(/<(?:div|span|p|li)[^>]*(?:class=["'][^"']*(?:alert|error|invalid|feedback|danger|warning|field-error|validation-error)[^"']*["'])[^>]*>([\s\S]*?)<\/(?:div|span|p|li)>/gi)]
    .slice(0, 8).map(m => redactDiagnosticText(m[1])).filter(Boolean);
  // The public BDRIS landing page contains these navigation labels. Detect it
  // from content as well as URL because POST /application often redirects to
  // a non-root URL that still renders the home/menu template.
  const homeLabels = [
    /জন্ম\s*নিবন্ধন/, /আবেদন\s*প্রক্রিয়া/, /বর্তমান\s*অবস্থা/,
    /সনদ\s*পুনঃ?\s*মুদ্রণ|পুনঃ\s*মুদ্রন/, /সার্টিফিকেট\s*বাতিল/,
    /তথ্য\s*অনুসন্ধান/, /(?:^|\s)হোম(?:\s|$)/i,
  ];
  const homeLabelCount = homeLabels.filter(rx => rx.test(visible)).length;
  const homeSignature = homeLabelCount >= 3 && !hasAuthForm;
  const explicitValidation = /(?:required\s+field|field\s+is\s+required|is\s+required|invalid\s+date|date\s+is\s+invalid|field.?error|validation.?error|জন্ম\s*তারিখ.{0,35}(?:সঠিক\s*নয়|ভুল|আবশ্যক)|(?:নাম|ঠিকানা|তারিখ|লিঙ্গ).{0,35}(?:আবশ্যক|প্রয়োজন|সঠিক\s*নয়)|এই\s*ঘরটি\s*পূরণ\s*করুন)/i.test(visible)
    || errorBlocks.some(t => /(?:required|invalid|error|ত্রুটি|ভুল|আবশ্যক|সঠিক\s*নয়)/i.test(t));

  if (hasAuthForm || /(?:please\s+sign\s+in|session\s+expired|sign.?in\s+required|লগ.?ইন\s+করতে\s+হবে)/i.test(low)) { pageKind = 'LOGIN_OR_AUTH'; errorCode = 'SESSION_OR_AUTH_REQUIRED'; }
  else if (/csrf|invalid.?token|token.?mismatch|security.?token/i.test(low)) { pageKind = 'CSRF_OR_SECURITY'; errorCode = 'CSRF_OR_SESSION_MISMATCH'; }
  else if (/otp.{0,30}(expired|invalid|incorrect)|expired.{0,30}otp|ওটিপি.{0,20}(ভুল|মেয়াদ)/i.test(low)) { pageKind = 'OTP_ERROR'; errorCode = 'OTP_REJECTED'; }
  else if (homeSignature || (homePath && !explicitValidation)) { pageKind = 'HOME_PAGE'; errorCode = 'HOME_REDIRECT_NO_REASON'; }
  else if (/duplicate|already exists|আগে থেকেই|ডুপ্লিকেট/i.test(low)) { pageKind = 'DUPLICATE_APPLICATION'; errorCode = 'DUPLICATE_APPLICATION'; }
  else if (/attachment|document|file upload|সংযুক্তি|নথি/i.test(low) && /error|invalid|missing|required|failed|ত্রুটি|ভুল|আবশ্যক/i.test(low)) { pageKind = 'ATTACHMENT_ERROR'; errorCode = 'ATTACHMENT_REJECTED'; }
  else if (explicitValidation) { pageKind = 'FORM_VALIDATION'; errorCode = 'FORM_VALIDATION_FAILED'; }
  else if (/submitted|সফলভাবে|আবেদনপত্র নম্বর|application number/i.test(low)) { pageKind = 'POSSIBLE_SUBMIT_RESULT'; errorCode = 'POSSIBLE_SUCCESS_UNCONFIRMED'; }
  else if (/error|exception|failed|ব্যর্থ|সমস্যা/i.test(low)) { pageKind = 'SERVER_ERROR'; errorCode = 'BDRIS_SERVER_ERROR'; }

  const formActions = [...body.matchAll(/<form[^>]*action=["']([^"']*)["']/gi)]
    .slice(0, 4).map(m => safeLocation(m[1], DEFAULT_BASE_URL));
  const metaRefresh = body.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["']([^"']+)["']/i)?.[1] || '';
  return { pageKind, errorCode, errorMessages: errorBlocks, formActions, metaRefresh: redactDiagnosticText(metaRefresh).slice(0, 200), visibleText: redactDiagnosticText(visible).slice(0, 900) };
}

function extractReturnedFormDiagnostics(html, fields = {}) {
  const source = String(html || '');
  const decode = (value) => redactDiagnosticText(String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ').trim()).slice(0, 240);
  const errors = [];
  const seen = new Set();
  const add = (message, field = '') => {
    const text = decode(message);
    const key = `${field}|${text}`;
    if (text && !seen.has(key)) { seen.add(key); errors.push({ field: field || 'unknown', message: text }); }
  };

  // Capture explicit error/feedback elements, including common Bootstrap and
  // Spring form-binding markup. Keep the field name when the markup exposes it.
  const errorTag = /<(span|div|p|small|li)[^>]*class=["'][^"']*(?:error|invalid-feedback|field-error|validation-error|text-danger|is-invalid|alert-danger)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  for (const match of source.matchAll(errorTag)) {
    const before = source.slice(Math.max(0, match.index - 1400), match.index);
    const fieldMatch = [...before.matchAll(/(?:name|id)=["']([^"']+)["']/gi)].pop();
    add(match[2], fieldMatch?.[1] || '');
  }
  // Some templates put validation text directly in an alert or role=alert.
  const alertTag = /<(?:div|span|p)[^>]*(?:role=["']alert["']|class=["'][^"']*alert-danger[^"']*["'])[^>]*>([\s\S]*?)<\/(?:div|span|p)>/gi;
  for (const match of source.matchAll(alertTag)) add(match[1], 'form');

  const visible = decode(source);
  if (!errors.length) {
    const phrases = [
      'এই ফিল্ডটি আবশ্যক', 'এই ঘরটি পূরণ করুন', 'আবশ্যক', 'সংযুক্তি',
      'সঠিক তথ্য দিন', 'সঠিক নয়', 'সঠিক নয়', 'required', 'is required',
      'invalid', 'must be',
    ];
    for (const phrase of phrases) {
      const at = visible.toLowerCase().indexOf(phrase.toLowerCase());
      if (at >= 0) add(visible.slice(Math.max(0, at - 70), at + 180), 'unmapped');
    }
  }

  const keys = Object.keys(fields || {});
  const has = (rx) => keys.some(k => rx.test(k));
  const phoneKey = keys.find(k => /^phone|mobile|mobileNumber$/i.test(k));
  const phoneValue = phoneKey ? String(fields[phoneKey] ?? '') : '';
  const attachments = Array.isArray(fields.attachments) ? fields.attachments.filter(Boolean).length : (fields.attachments ? 1 : 0);
  const declarationKey = keys.find(k => /declaration/i.test(k));
  const declarationValue = declarationKey ? String(fields[declarationKey] ?? '') : '';
  const fieldPresence = {
    declaration: { present: !!declarationKey, enabled: /^(on|true|1|yes)$/i.test(declarationValue) },
    attachments: { present: has(/attachment/i), count: attachments },
    phone: { present: !!phoneKey, formatLooksInternational: /^\+8801\d{9}$/.test(phoneValue) },
    csrf: { present: keys.some(k => /^_csrf$/i.test(k)) },
    applicantName: { present: keys.some(k => /^applicantName$/i.test(k)) && String(fields.applicantName || '').trim().length > 0 },
    birthPlaceLocationId: { present: keys.some(k => /^birthPlaceLocationId$/i.test(k)) && /^\d+$/.test(String(fields.birthPlaceLocationId || '').trim()) },
    permAddrLocationId: { present: keys.some(k => /^permAddrLocationId$/i.test(k)) && /^\d+$/.test(String(fields.permAddrLocationId || '').trim()) },
    submittedKeys: keys.filter(k => !/(otp|token|csrf|cookie|password|nid|brn|phone|mobile)/i.test(k)).slice(0, 100),
  };
  return {
    errors: errors.slice(0, 20),
    visibleText: decode(visible).slice(0, 900),
    fieldPresence,
    hasVisibleValidation: errors.length > 0 || /আবশ্যক|সংযুক্তি|সঠিক তথ্য|সঠিক নয়|সঠিক নয়|required|invalid/i.test(visible),
  };
}

function responseDiagnostic(response, method, url, baseUrl) {
  const h = response?.res?.headers;
  const headers = {};
  for (const key of ['content-type', 'location', 'server', 'date', 'x-request-id', 'cache-control']) {
    const value = h?.get?.(key);
    if (value) headers[key] = key === 'location' ? safeLocation(value, baseUrl) : String(value).slice(0, 300);
  }
  return {
    method, url: safeLocation(url, baseUrl), status: response?.status ?? null,
    contentType: response?.contentType || headers['content-type'] || '',
    location: headers.location || '', headers,
    bodyLength: Buffer.byteLength(String(response?.text || ''), 'utf8'),
    bodySnippet: redactDiagnosticText(response?.text || ''),
    ...classifyOfficialResponse(response, safeLocation(url, baseUrl)),
    capturedAt: new Date().toISOString(),
  };
}

// --------------------------------------------------------------- multipart ---
function buildMultipart(fields, files, boundary) {
  const parts = [];
  const enc = (v) => Buffer.from(v);
  for (const [name, value] of Object.entries(fields)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) parts.push(enc(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(item)}\r\n`));
  }
  for (const f of files) {
    parts.push(enc(
      `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename.replace(/"/g, '')}"\r\n` +
      `Content-Type: ${f.contentType || 'application/octet-stream'}\r\n\r\n`));
    parts.push(f.data);
    parts.push(enc('\r\n'));
  }
  parts.push(enc(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

// ================================================================= session ===
class BdrisSession {
  constructor({ applicationId, profileId, sessionId, baseUrl, cookieHeader, csrfToken } = {}) {
    if (!applicationId) throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'applicationId required');
    this.applicationId = String(applicationId);
    this.profileId = String(profileId || '');
    this.sessionId = String(sessionId || '');
    this.baseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
    this.jar = new CookieJar();
    this.csrf = '';
    this.createdAt = new Date().toISOString();
    this.stages = {};
    if (cookieHeader) this.setCookieHeader(String(cookieHeader)); // authorized capture relay, never reuse across apps
    if (csrfToken) this.csrf = String(csrfToken);
  }

  setCookieHeader(header) {
    for (const pair of String(header || '').split(';')) {
      const eq = pair.indexOf('=');
      if (eq > 0) this.jar._cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  _log(level, message, detail) {
    // Sanitized logging: never include cookie values, csrf, or OTP.
    console[level](`[BDRIS API][app=${this.applicationId.slice(0, 12)}] ${message}`, detail || '');
  }

  async _request(method, urlPath, { headers, body, isForm, timeoutMs } = {}) {
    const url = /^https?:\/\//.test(urlPath) ? urlPath : `${this.baseUrl}${urlPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, {
        method,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/json,*/*',
          'Cookie': this.jar.header(),
          'Referer': this.baseUrl + '/br/application',
          ...(headers || {}),
        },
        body: body === undefined ? undefined : body,
      });
    } catch (err) {
      clearTimeout(timer);
      const aborted = err?.name === 'AbortError';
      throw new BdrisApiError(aborted ? ERR.CONNECTION_TIMEOUT : ERR.NETWORK,
        aborted ? `connection timeout: ${urlPath}` : `network error on ${urlPath}: ${err?.message}`, err?.message);
    }
    clearTimeout(timer);
    this.jar.setFromResponse(res);
    const ct = String(res.headers?.get('content-type') || '');
    const isJson = ct.includes('json');
    let text = '';
    try { text = await res.text(); } catch (_) {}
    const status = res.status;
    if (status === 401 || status === 403 && /login/i.test(text)) {
      throw new BdrisApiError(ERR.SESSION_EXPIRED, 'BDRIS session expired or unauthorized', { status });
    }
    return { res, status, isJson, text, contentType: ct, location: res.headers?.get('location') || '' };
  }

  // ------------------------------------------------ Stage A: initialization --
  async initialize() {
    this._log('log', 'stage A: session initialize');
    const { status, text } = await this._request('GET', '/br/application', {});
    if (status >= 300) throw new BdrisApiError(ERR.SESSION_EXPIRED, `application page status ${status}; login/session may be required`);
    const csrf = extractCsrf(text);
    if (csrf) this.csrf = csrf;
    if (!this.csrf) throw new BdrisApiError(ERR.CSRF_MISMATCH, 'BDRIS application page did not provide a CSRF token');
    this.stages.initialized = { at: new Date().toISOString(), hasCsrf: !!this.csrf, cookies: this.jar.size };
    return { ok: true, hasCsrf: !!this.csrf, cookies: this.jar.size, status };
  }

  // ------------------------------------------------------- Stage B: OTP send --
  async sendOtp(params = {}) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'OTP send params required');
    }
    this._log('log', 'stage B: otp send', `fields=${Object.keys(params).length}`);
    // Captured BDRIS request contract: POST /api/otp/sent?<appType/phone>
    // with the remaining application fields as URL-encoded form data.
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === 'phone' || value === undefined || value === null) continue;
      query.set(key, String(value));
    }
    const phone = params.phone;
    if (phone !== undefined && phone !== null && String(phone)) query.set('phone', String(phone));
    const bodyParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === 'phone' || value === undefined || value === null) continue;
      bodyParams.set(key, String(value));
    }
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'client': 'bris',
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (this.csrf) headers['X-CSRF-TOKEN'] = this.csrf;
    const path = `/api/otp/sent?${query.toString()}`;
    const { status, isJson, text } = await this._request('POST', path, {
      headers, body: bodyParams.toString(),
    });
    let data = null;
    if (isJson) { try { data = JSON.parse(text); } catch (_) {} }
    const ok = status >= 200 && status < 300 && !(data && (data.error || data.success === false));
    if (!ok) {
      throw new BdrisApiError(ERR.OTP_SEND_FAILED, `OTP send failed (HTTP ${status})`,
        (data && data.error) || text.slice(0, 300));
    }
    this.stages.otpSent = { at: new Date().toISOString(), status };
    return { ok: true, status, response: data || undefined };
  }

  // -------------------------------------------------- Stage C: OTP verify ----
  async verifyOtp(otp, params = {}) {
    const otpValue = String(otp || '').trim();
    if (!/^\d{4,8}$/.test(otpValue)) throw new BdrisApiError(ERR.OTP_VERIFY_FAILED, 'OTP not provided by authorized user interaction');
    this._log('log', 'stage C: otp verify');
    // Captured BDRIS request contract: OTP and application context are query
    // parameters; the POST body is intentionally empty.
    const query = new URLSearchParams({ otp: otpValue });
    for (const [key, value] of Object.entries(params || {})) {
      if (key === 'otp' || value === undefined || value === null) continue;
      query.set(key, String(value));
    }
    const headers = { 'client': 'bris', 'X-Requested-With': 'XMLHttpRequest' };
    if (this.csrf) headers['X-CSRF-TOKEN'] = this.csrf;
    const { status, isJson, text } = await this._request('POST', `/api/otp/verify?${query.toString()}`, { headers, body: '' });
    let data = null;
    if (isJson) { try { data = JSON.parse(text); } catch (_) {} }
    const fresh = extractCsrf(text);
    if (fresh) this.csrf = fresh;
    const verified = data?.isVerified === true;
    if (!verified) {
      throw new BdrisApiError(ERR.OTP_VERIFY_FAILED, data?.error || `OTP verification failed (HTTP ${status})`,
        data?.error || text.slice(0, 300));
    }
    this.stages.otpVerified = { at: new Date().toISOString() };
    return { ok: true, isVerified: true, status, response: data };
  }

  // ---------------------------------------------- Stage D: document upload ---
  async uploadDocument({ data, filename, contentType, fieldName, typeId, extraFields } = {}) {
    if (!Buffer.isBuffer(data) || !data.length) throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'document bytes required');
    if (typeId === undefined || typeId === null || typeId === '') throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'attachment type id required');
    this._log('log', 'stage D: doc upload', `bytes=${data.length} type=${typeId}`);
    const boundary = `----BdrisForm${crypto.randomBytes(12).toString('hex')}`;
    const fields = { ...(extraFields || {}) };
    if (this.csrf) fields._csrf = this.csrf;
    if (typeId !== undefined) fields.attachmentType = String(typeId);
    const files = [{ name: fieldName || 'files', filename: filename || 'document.pdf', contentType: contentType || 'application/pdf', data }];
    const body = buildMultipart(fields, files, boundary);
    // Match the Extension's same-origin AJAX upload contract. The browser
    // automatically supplied the CSRF header and XMLHttpRequest marker; the
    // previous API client only sent the multipart content-type, which can make
    // Spring Security / the upload controller reject or fail the request.
    const uploadHeaders = {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      'Origin': this.baseUrl,
    };
    if (this.csrf) uploadHeaders['X-CSRF-TOKEN'] = this.csrf;
    const { status, isJson, text } = await this._request('POST', '/admin/doc/upload', {
      headers: uploadHeaders, body,
    });
    let dataOut = null;
    if (isJson) { try { dataOut = JSON.parse(text); } catch (_) {} }
    if (status >= 400) {
      // Include a short, sanitized server diagnostic so an HTTP 500 is
      // actionable. Never echo cookies, CSRF tokens, OTPs, or long identifiers.
      const diagnostic = String(dataOut?.message || dataOut?.error || text || '')
        .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        .replace(/((_csrf|csrf|token|cookie|session)[=: ]+)[^\s&"']+/ig, '$1[redacted]')
        .replace(/\b\d{10,17}\b/g, '[redacted-number]')
        .slice(0, 240);
      const suffix = diagnostic ? `: ${diagnostic}` : '';
      throw new BdrisApiError(ERR.UPLOAD_FAILED, `document upload failed (HTTP ${status})${suffix}`, { status });
    }
    const filesOut = Array.isArray(dataOut?.files) ? dataOut.files : (Array.isArray(dataOut?.data?.files) ? dataOut.data.files : null);
    const attachmentId = filesOut?.[0]?.id ?? dataOut?.id ?? dataOut?.attachmentId ?? null;
    if (attachmentId === null || attachmentId === undefined || attachmentId === '') {
      throw new BdrisApiError(ERR.MISSING_ATTACHMENT_ID, 'upload response returned no files[].id', text.slice(0, 200));
    }
    const uploaded = { attachmentId, url: filesOut?.[0]?.url || dataOut?.url || '', typeId: String(typeId) };
    this.stages.uploads = this.stages.uploads || [];
    this.stages.uploads.push(uploaded);
    // Attachment IDs are never reused from another application: they live on
    // this session instance only.
    return { ok: true, ...uploaded, response: dataOut };
  }

  // ------------------------------------------------- Stage E: final submit ---
  async submitApplication({ fields, files, extraFields } = {}) {
    if (!fields || typeof fields !== 'object') throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'application fields required');
    const attachmentIds = Array.isArray(fields.attachments) ? fields.attachments.filter(Boolean) : [];
    const requiredGeo = ['birthPlaceLocationId', 'permAddrLocationId'];
    const missingGeo = requiredGeo.filter(k => !/^\d+$/.test(String(fields[k] ?? '').trim()));
    const applicantName = String(fields.applicantName || '').trim();
    if (!applicantName) {
      throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA,
        'Preflight blocked: applicantName missing (English full name or Bangla fallback required)',
        { stage: 'preflight', missingFields: ['applicantName'], submitSent: false });
    }
    if (missingGeo.length) {
      // Geo ID absence is diagnostic-only here. Do not fabricate a LocationId
      // from ward numbers or static/offline IDs. Continue with the exact mapped
      // fields so BDRIS can return its authoritative validation response.
      const addressDiagnostics = Object.fromEntries(
        Object.entries(fields).filter(([key, value]) =>
          /^(birthPlace|permAddr)(Div|Dist|CityCorpCantOrUpazila|PaurasavaOrUnion|WardInCityCorp|WardInPaurasavaOrUnion|Area|PostCode)$/.test(key) && value !== undefined && value !== ''
        )
      );
      this._log('warn', 'preflight warning: Geo ID missing; continuing without fabricated IDs',
        `missing=${missingGeo.join(',')} addressHierarchy=${JSON.stringify(addressDiagnostics)}`);
    }
    this._log('log', 'stage E: final submit',
      `fields=${Object.keys(fields).length} attachmentIds=${attachmentIds.length} binaryFiles=${(files || []).length}`);
    const csrf = fields._csrf || this.csrf;
    if (!csrf) throw new BdrisApiError(ERR.CSRF_MISMATCH, 'no CSRF token available for final submit');
    const allFields = { ...fields, ...extraFields, _csrf: csrf };
    const boundary = `----BdrisSubmit${crypto.randomBytes(12).toString('hex')}`;
    const fileParts = (files || []).map((f, i) => ({
      name: f.name || `attachmentFiles[${i}]`, filename: f.filename || 'document.pdf',
      contentType: f.contentType || 'application/pdf', data: f.data,
    })).filter(f => Buffer.isBuffer(f.data) && f.data.length);
    const body = buildMultipart(allFields, fileParts, boundary);
    const redirectChain = [];
    let currentMethod = 'POST';
    let currentUrl = '/br/application';
    // Match the successful Chrome form-navigation request captured from the
    // Extension: same-origin multipart POST with browser form-navigation
    // headers. Do not add X-Requested-With here: the observed request was a
    // document navigation (sec-fetch-dest=document), not an AJAX request.
    const submitHeaders = {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      'Origin': this.baseUrl,
      'Referer': `${this.baseUrl}/br/application`,
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
    };
    let response = await this._request('POST', currentUrl, {
      headers: submitHeaders, body,
      timeoutMs: REQUEST_TIMEOUT_MS * 2,
    });
    const submitStatus = response.status;
    redirectChain.push(responseDiagnostic(response, currentMethod, currentUrl, this.baseUrl));
    if (submitStatus === 401 || submitStatus === 403) {
      const diagnostics = { submitStatus, redirectChain };
      this.stages.submitDiagnostics = diagnostics;
      throw new BdrisApiError(ERR.CSRF_MISMATCH, `final submit rejected security check (HTTP ${submitStatus})`, diagnostics);
    }

    // Preserve every official response before following the redirect. A 302
    // followed by 200 is only transport completion, not proof of submission.
    let redirectCount = 0;
    while ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.location || response.res?.headers?.get('location') || '';
      if (!location) {
        const parsedInline = parseSubmitResult(response.text, '');
        if (parsedInline.success) break;
        const diagnostics = { submitStatus, finalStatus: response.status, redirectCount, redirectChain, result: 'UNKNOWN' };
        this.stages.submitDiagnostics = diagnostics;
        throw new BdrisApiError(ERR.SUBMIT_REJECTED,
          `final submit returned HTTP ${response.status} without a Location header; official success page was not received`, diagnostics);
      }
      // A POST redirect back to the application form is a validation-return
      // signal. Inspect that exact form page with the same per-application
      // CookieJar before following any later redirect to the public home page.
      let redirectTarget;
      try { redirectTarget = new URL(location, this.baseUrl); } catch (_) { redirectTarget = null; }
      const normalizedLocation = redirectTarget && redirectTarget.origin === new URL(this.baseUrl).origin
        ? `${redirectTarget.pathname}${redirectTarget.search}` : '';
      if (response.status === 302 && normalizedLocation.split('?')[0].replace(/\/$/, '') === '/br/application') {
        const returnedForm = await this._request('GET', normalizedLocation, {
          headers: {
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Referer': `${this.baseUrl}/br/application`,
            'Cache-Control': 'no-cache',
          },
          timeoutMs: REQUEST_TIMEOUT_MS * 2,
        });
        const formDiag = responseDiagnostic(returnedForm, 'GET', normalizedLocation, this.baseUrl);
        const formDetails = extractReturnedFormDiagnostics(returnedForm.text, allFields);
        redirectChain.push({ ...formDiag, formErrors: formDetails.errors, fieldPresence: formDetails.fieldPresence });
        const diagnostics = {
          submitStatus, finalStatus: returnedForm.status, redirectCount: redirectCount + 1,
          postRedirectStatus: response.status,
          postRedirectLocation: safeLocation(location, this.baseUrl),
          returnedFormStatus: returnedForm.status,
          returnedFormUrl: safeLocation(normalizedLocation, this.baseUrl),
          returnedFormErrors: formDetails.errors,
          fieldPresence: formDetails.fieldPresence,
          finalPageKind: formDetails.hasVisibleValidation ? 'FORM_VALIDATION' : 'APPLICATION_FORM_RETURNED',
          errorCode: formDetails.errors.length ? 'FORM_VALIDATION_ERRORS_FOUND' : 'APPLICATION_FORM_RETURNED_NO_VISIBLE_ERROR',
          redirectChain, result: 'REJECTED',
        };
        this.stages.submitDiagnostics = diagnostics;
        const errorLines = formDetails.errors.length
          ? formDetails.errors.map(e => `${e.field}: ${e.message}`).join(' | ')
          : 'ফেরত আসা ফরমে দৃশ্যমান validation message পাওয়া যায়নি';
        const presence = formDetails.fieldPresence;
        const fieldLine = `applicantName=${presence.applicantName.present ? 'present' : 'missing'}; birthPlaceLocationId=${presence.birthPlaceLocationId.present ? 'valid-id' : 'missing/invalid'}; permAddrLocationId=${presence.permAddrLocationId.present ? 'valid-id' : 'missing/invalid'}; declaration=${presence.declaration.present ? (presence.declaration.enabled ? 'on' : 'present-but-not-on') : 'missing'}; attachments=${presence.attachments.count}; phone=${presence.phone.present ? (presence.phone.formatLooksInternational ? 'international-format' : 'present-other-format') : 'missing'}; _csrf=${presence.csrf.present ? 'present' : 'missing'}`;
        const message = `BDRIS ফরমে ফেরত পাঠিয়েছে (POST HTTP 302, Location: ${safeLocation(location, this.baseUrl)}).\nFORM ERRORS: ${errorLines}\nFIELD CHECK: ${fieldLine}\nReturned form HTTP ${returnedForm.status}. প্রকৃত কারণ কেবল HTML-এ পাওয়া message অনুযায়ী দেখানো হয়েছে।`;
        throw new BdrisApiError(ERR.SUBMIT_REJECTED, message, diagnostics);
      }

      if (++redirectCount > 5) {
        const diagnostics = { submitStatus, redirectCount, redirectChain };
        this.stages.submitDiagnostics = diagnostics;
        throw new BdrisApiError(ERR.SUBMIT_REJECTED, 'too many redirects after final submit', diagnostics);
      }
      let target;
      try { target = new URL(location, this.baseUrl); }
      catch (_) {
        const diagnostics = { submitStatus, redirectCount, redirectChain };
        this.stages.submitDiagnostics = diagnostics;
        throw new BdrisApiError(ERR.SUBMIT_REJECTED, 'invalid redirect Location after final submit', diagnostics);
      }
      const base = new URL(this.baseUrl);
      if (target.origin !== base.origin) {
        const diagnostics = { submitStatus, redirectCount, redirectChain, redirectHost: target.host };
        this.stages.submitDiagnostics = diagnostics;
        throw new BdrisApiError(ERR.SUBMIT_REJECTED, 'cross-origin redirect blocked after final submit', diagnostics);
      }
      if ([301, 302, 303].includes(response.status)) currentMethod = 'GET';
      currentUrl = target.href;
      response = await this._request(currentMethod, currentUrl, currentMethod === 'GET' ? {} : {
        headers: submitHeaders, body,
        timeoutMs: REQUEST_TIMEOUT_MS * 2,
      });
      redirectChain.push(responseDiagnostic(response, currentMethod, currentUrl, this.baseUrl));
      if (response.status === 401 || response.status === 403) break;
    }

    const finalStatus = response.status;
    const parsed = parseSubmitResult(response.text, '');
    const firstRedirect = redirectChain.find(item => [301, 302, 303, 307, 308].includes(Number(item.status))) || null;
    const diagnostics = {
      submitStatus, finalStatus, redirectCount, finalUrl: safeLocation(currentUrl, this.baseUrl),
      // Keep the original POST redirect separate from the final GET response.
      // This is the key evidence when BDRIS sends POST /application to its home page.
      postRedirectStatus: firstRedirect?.status ?? null,
      postRedirectLocation: firstRedirect?.location || '',
      postRedirectBodySnippet: firstRedirect?.bodySnippet || '',
      postRedirectPageKind: firstRedirect?.pageKind || '',
      redirectChain, officialSuccessMessageFound: !!parsed.success,
      applicationNumberFound: !!parsed.applicationNumber,
      detectedError: parsed.error || redirectChain[redirectChain.length - 1]?.errorMessages?.[0] || '',
      errorCode: redirectChain[redirectChain.length - 1]?.errorCode || 'UNKNOWN_ERROR',
      finalPageKind: redirectChain[redirectChain.length - 1]?.pageKind || 'OTHER',
      result: parsed.success ? 'CONFIRMED' : (parsed.error || redirectChain[redirectChain.length - 1]?.errorMessages?.length ? 'REJECTED' : 'UNKNOWN'),
    };
    this.stages.submitDiagnostics = diagnostics;
    if (!parsed.success) {
      const snippet = redactDiagnosticText(response.text || '');
      const finalDiag = diagnostics.redirectChain[diagnostics.redirectChain.length - 1] || {};
      // Never promote arbitrary page glyphs (for example a lone "×"), menu
      // text, or navigation labels to the official rejection reason.
      const meaningful = (value) => {
        const text = redactDiagnosticText(value).replace(/[×✕✖✓✔•|]/g, ' ').replace(/\s+/g, ' ').trim();
        return text.length >= 5 && /[A-Za-z\u0980-\u09FF]/.test(text);
      };
      const explicitReason = [diagnostics.detectedError, ...(finalDiag.errorMessages || [])]
        .find(value => meaningful(value) && /error|invalid|expired|reject|failed|required|ভুল|ব্যর্থ|ত্রুটি|আবশ্যক|মেয়াদ|মেয়াদ/i.test(value));
      const pageReason = ({
        LOGIN_OR_AUTH: 'BDRIS login/authentication page returned. The session may have expired.',
        CSRF_OR_SECURITY: 'BDRIS security/CSRF validation rejected the request.',
        OTP_ERROR: 'BDRIS explicitly reported an OTP error.',
        DUPLICATE_APPLICATION: 'BDRIS reported a duplicate application.',
        ATTACHMENT_ERROR: 'BDRIS reported an attachment/document error.',
        FORM_VALIDATION: 'BDRIS returned a form validation page.',
        SERVER_ERROR: 'BDRIS returned a server error page.',
        HOME_PAGE: 'BDRIS redirected to its home page; the exact rejection reason is not present in the response.',
      })[diagnostics.finalPageKind] || 'BDRIS did not return a recognizable official submission confirmation or a specific rejection reason.';
      const reason = explicitReason ? redactDiagnosticText(explicitReason).slice(0, 300) : pageReason;
      const diagnosticLine = `POST HTTP ${submitStatus}; final HTTP ${finalStatus}; page ${diagnostics.finalPageKind}; code ${diagnostics.errorCode}`;
      const locationLine = firstRedirect
        ? `\nPOST Redirect Location: ${firstRedirect.location || '[Location header missing]'}` : '';
      const redirectBodyLine = firstRedirect?.bodySnippet && meaningful(firstRedirect.bodySnippet)
        ? `\n302 Response: ${redactDiagnosticText(firstRedirect.bodySnippet).slice(0, 220)}` : '';
      const safeExcerpt = meaningful(finalDiag.visibleText) && !/^(?:×|✕|✖)+$/.test(finalDiag.visibleText.trim())
        ? `\nFinal Page: ${redactDiagnosticText(finalDiag.visibleText).slice(0, 220)}` : '';
      const message = `BDRIS Final Submit নিশ্চিত হয়নি। কারণ: ${reason}${locationLine}\n${diagnosticLine}${redirectBodyLine}${safeExcerpt}`;
      throw new BdrisApiError(ERR.SUBMIT_REJECTED, message,
        { ...diagnostics, snippet });
    }
    this.stages.submitted = { at: new Date().toISOString(), applicationNumber: parsed.applicationNumber, submitStatus, finalStatus, redirectCount };
    return { ok: true, applicationNumber: parsed.applicationNumber, status: finalStatus, submitStatus, redirectCount, diagnostics };
  }

}

module.exports = {
  BdrisSession, CookieJar, buildMultipart, extractCsrf, parseSubmitResult, BdrisApiError, ERR,
  DEFAULT_BASE_URL, extractReturnedFormDiagnostics,
};
