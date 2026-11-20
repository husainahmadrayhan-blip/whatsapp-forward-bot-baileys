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
  const text = String(html || bodyText || '').replace(/[\u0980-\u09FF]/g, m => m);
  const ascii = String(html || bodyText || '');
  const errorPatterns = /otp.{0,30}(?:expired|expiry|invalid|incorrect)|(?:expired|invalid|incorrect).{0,30}otp|father gender has to be male|ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|মেয়াদ.{0,20}শেষ|মেয়াদ.{0,20}শেষ|পিতার লিঙ্গ.{0,30}পুরুষ|আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)/i;
  const numberMatch = ascii.match(/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
  const successMsg = /সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফলভাবে\s*সাবমিট|application.{0,40}(?:submitted|successfully submitted)/i.test(ascii);
  const errorMatch = ascii.match(new RegExp(errorPatterns.source, 'i'));
  // HTTP 200 alone is never success: only an explicit message or number counts.
  const success = !!(numberMatch || successMsg);
  const error = errorMatch ? errorMatch[0].slice(0, 500) : '';
  return { success, applicationNumber: numberMatch ? numberMatch[1] : '', error };
}

// --------------------------------------------------------------- multipart ---
function buildMultipart(fields, files, boundary) {
  const parts = [];
  const enc = (v) => Buffer.from(v);
  for (const [name, value] of Object.entries(fields)) {
    parts.push(enc(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`));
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
          'Referer': this.baseUrl + '/',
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
    return { res, status, isJson, text, contentType: ct };
  }

  // ------------------------------------------------ Stage A: initialization --
  async initialize() {
    this._log('log', 'stage A: session initialize');
    const { status, text } = await this._request('GET', '/', {});
    if (status >= 400) throw new BdrisApiError(ERR.SESSION_EXPIRED, `homepage status ${status}`);
    const csrf = extractCsrf(text);
    if (csrf) this.csrf = csrf;
    this.stages.initialized = { at: new Date().toISOString(), hasCsrf: !!this.csrf, cookies: this.jar.size };
    return { ok: true, hasCsrf: !!this.csrf, cookies: this.jar.size, status };
  }

  // ------------------------------------------------------- Stage B: OTP send --
  async sendOtp(params = {}) {
    if (!params || typeof params !== 'object') throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'OTP send params required');
    this._log('log', 'stage B: otp send', `fields=${Object.keys(params).length}`);
    const headers = { 'Content-Type': 'application/json' };
    if (this.csrf) headers['X-CSRF-TOKEN'] = this.csrf;
    let { status, isJson, text } = await this._request('POST', '/api/otp/sent', { headers, body: JSON.stringify(params) });
    if (status === 415 || status === 404) {
      // Some deployments expect form-encoded; retry once with form encoding.
      const form = new URLSearchParams(params).toString();
      ({ status, isJson, text } = await this._request('POST', '/api/otp/sent',
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form }));
    }
    let data = null;
    if (isJson) { try { data = JSON.parse(text); } catch (_) {} }
    const ok = status >= 200 && status < 300 && !(data && (data.error || data.success === false));
    if (!ok) {
      throw new BdrisApiError(ERR.OTP_SEND_FAILED, `OTP send failed (HTTP ${status})`,
        (data && data.error) || text.slice(0, 300));
    }
    this.stages.otpSent = { at: new Date().toISOString(), status };
    // The OTP value itself is never returned here or logged.
    return { ok: true, status, response: data || undefined };
  }

  // -------------------------------------------------- Stage C: OTP verify ----
  async verifyOtp(otp, params = {}) {
    const otpValue = String(otp || '').trim();
    if (!/^\d{4,8}$/.test(otpValue)) throw new BdrisApiError(ERR.OTP_VERIFY_FAILED, 'OTP not provided by authorized user interaction');
    this._log('log', 'stage C: otp verify');
    const headers = { 'Content-Type': 'application/json' };
    if (this.csrf) headers['X-CSRF-TOKEN'] = this.csrf;
    const payload = { ...params, otp: otpValue };
    let { status, isJson, text } = await this._request('POST', '/api/otp/verify', { headers, body: JSON.stringify(payload) });
    if (status === 415 || status === 404) {
      const form = new URLSearchParams(payload).toString();
      ({ status, isJson, text } = await this._request('POST', '/api/otp/verify',
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form }));
    }
    let data = null;
    if (isJson) { try { data = JSON.parse(text); } catch (_) {} }
    if (this.csrf) {
      const fresh = extractCsrf(text);
      if (fresh && !this.csrf) this.csrf = fresh;
    }
    const verified = data?.isVerified === true || (data?.verified === true);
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
    if (typeId !== undefined) fields.attachmentTypeId = String(typeId);
    const files = [{ name: fieldName || 'file', filename: filename || 'document.pdf', contentType: contentType || 'application/pdf', data }];
    const body = buildMultipart(fields, files, boundary);
    const { status, isJson, text } = await this._request('POST', '/admin/doc/upload', {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body,
    });
    let dataOut = null;
    if (isJson) { try { dataOut = JSON.parse(text); } catch (_) {} }
    if (status >= 400) {
      throw new BdrisApiError(ERR.UPLOAD_FAILED, `document upload failed (HTTP ${status})`, text.slice(0, 300));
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
    this._log('log', 'stage E: final submit', `fields=${Object.keys(fields).length} files=${(files || []).length}`);
    const csrf = fields._csrf || this.csrf;
    if (!csrf) throw new BdrisApiError(ERR.CSRF_MISMATCH, 'no CSRF token available for final submit');
    const allFields = { ...fields, ...extraFields, _csrf: csrf };
    const boundary = `----BdrisSubmit${crypto.randomBytes(12).toString('hex')}`;
    const fileParts = (files || []).map((f, i) => ({
      name: f.name || `attachmentFiles[${i}]`,
      filename: f.filename || 'document.pdf',
      contentType: f.contentType || 'application/pdf',
      data: f.data,
    })).filter(f => Buffer.isBuffer(f.data) && f.data.length);
    const body = buildMultipart(allFields, fileParts, boundary);
    const { status, text, isJson } = await this._request('POST', '/br/application', {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body,
      timeoutMs: REQUEST_TIMEOUT_MS * 2,
    });
    if (status === 401 || status === 403) {
      throw new BdrisApiError(ERR.CSRF_MISMATCH, `final submit rejected security check (HTTP ${status})`, text.slice(0, 300));
    }
    const parsed = parseSubmitResult(text, '');
    if (!parsed.success) {
      throw new BdrisApiError(ERR.SUBMIT_REJECTED, parsed.error || `final submit not confirmed by official response (HTTP ${status})`,
        { status, snippet: (text || '').replace(/<[^>]+>/g, ' ').slice(0, 300) });
    }
    this.stages.submitted = { at: new Date().toISOString(), applicationNumber: parsed.applicationNumber };
    // Return application number ONLY after confirmed official success message.
    return { ok: true, applicationNumber: parsed.applicationNumber, status, html: undefined };
  }
}

module.exports = {
  BdrisSession, CookieJar, buildMultipart, extractCsrf, parseSubmitResult, BdrisApiError, ERR,
  DEFAULT_BASE_URL,
};
