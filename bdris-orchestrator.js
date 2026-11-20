/**
 * BDRIS Orchestrator (V153 API-ONLY)
 * ==================================
 * Drives the API-only BDRIS application workflow, keeps one isolated session
 * per application, reports live progress to the Bot dashboard, and relays
 * Extension events through the Bridge.
 *
 * Stages (dashboard display):
 *   1 application-initialized
 *   2 session-established
 *   3 otp-requested
 *   4 otp-verified
 *   5 document-upload-started / document-upload-completed
 *   6 final-submit-started / final-submit-completed
 *
 * No browser runtime is used anywhere in this module.
 */

'use strict';

const crypto = require('crypto');
const { BdrisSession, BdrisApiError, ERR } = require('./bdris-api-client');

const STAGES = [
  'application-initialized', 'session-established', 'otp-requested', 'otp-verified',
  'document-upload-started', 'document-upload-completed',
  'final-submit-started', 'final-submit-completed',
];
const SESSION_TTL_MS = Math.max(10 * 60 * 1000, parseInt(process.env.BDRIS_SESSION_TTL_MS, 10) || 90 * 60 * 1000);

class BdrisOrchestrator {
  constructor({ emitEvent } = {}) {
    // One session per applicationId; never shared between applications.
    this.sessions = new Map();      // applicationId -> session record
    this.emitEvent = emitEvent || (async () => {});
    this.progress = new Map();      // applicationId -> progress view (no secrets)
    setInterval(() => this.cleanupExpired(), 60000).unref();
  }

  _stage(sessionRec, stage, status = 'ok', extra = {}) {
    sessionRec.currentStage = stage;
    sessionRec.lastStatus = status;
    sessionRec.updatedAt = new Date().toISOString();
    if (extra.errorDetail) sessionRec.errorDetail = extra.errorDetail; else if (status === 'ok') delete sessionRec.errorDetail;
    this.progress.set(sessionRec.applicationId, this._view(sessionRec));
    this.emitEvent({
      requestId: `stg-${crypto.randomBytes(8).toString('hex')}`,
      applicationId: sessionRec.applicationId,
      profileId: sessionRec.profileId,
      sessionId: sessionRec.sessionId,
      eventType: stage,
      timestamp: new Date().toISOString(),
      status,
      data: extra,
    }).catch(() => {});
  }

  // Progress view contains NO secrets (no cookies / csrf / otp / attachment payloads).
  _view(rec) {
    return {
      applicationId: rec.applicationId,
      profileId: rec.profileId,
      sessionId: rec.sessionId,
      currentStage: rec.currentStage,
      status: rec.lastStatus,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      errorDetail: rec.errorDetail || '',
      applicationNumber: rec.applicationNumber || '',
      submitDiagnostics: rec.submitDiagnostics || rec.session?.stages?.submitDiagnostics || null,
      documents: (rec.documents || []).map(d => ({ typeId: d.typeId, ok: !!d.attachmentId, attachmentId: String(d.attachmentId || '') })),
      stages: STAGES.map(s => ({ stage: s, done: rec.stageLog?.has(s) || false })),
    };
  }

  // --------------------------------------------- Stage A: application init --
  async initialize({ applicationId, profileId, sessionId, baseUrl, cookieHeader, csrfToken } = {}) {
    if (!applicationId) throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA, 'applicationId required');
    if (this.sessions.has(applicationId)) {
      throw new BdrisApiError(ERR.DUPLICATE_REQUEST, `application ${applicationId} already initialized`);
    }
    const session = new BdrisSession({ applicationId, profileId, sessionId, baseUrl, cookieHeader, csrfToken });
    const rec = {
      applicationId: String(applicationId), profileId: String(profileId || ''), sessionId: String(sessionId || ''),
      session, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      currentStage: STAGES[0], lastStatus: 'ok', stageLog: new Set(), documents: [], applicationNumber: '',
    };
    this.sessions.set(String(applicationId), rec);
    this._stage(rec, 'application-initialized');
    const init = await session.initialize();
    rec.stageLog.add('application-initialized');
    this._stage(rec, 'session-established', 'ok', { cookies: init.cookies, hasCsrf: init.hasCsrf });
    rec.stageLog.add('session-established');
    this._stage(rec, 'session-established'); // idempotent display update
    return { ok: true, sessionId: rec.sessionId, hasCsrf: init.hasCsrf };
  }

  // ----------------------------------------------------- Stage B: OTP send --
  async sendOtp(applicationId, params = {}) {
    const rec = this._requireSession(applicationId);
    this._stage(rec, 'otp-requested', 'pending');
    await rec.session.sendOtp(params);
    rec.stageLog.add('otp-requested');
    this._stage(rec, 'otp-requested', 'ok');
    return { ok: true };
  }

  // ------------------------------------------------- Stage C: OTP verify ----
  async verifyOtp(applicationId, otp, params = {}) {
    const rec = this._requireSession(applicationId);
    try {
      const r = await rec.session.verifyOtp(otp, params);
      rec.stageLog.add('otp-verified');
      this._stage(rec, 'otp-verified', 'ok');
      return r;
    } catch (err) {
      this._stage(rec, 'otp-verified', 'error', { errorDetail: err.message });
      throw err;
    }
  }

  // ------------------------------------------------ Stage D: doc upload -----
  async uploadDocument(applicationId, doc) {
    const rec = this._requireSession(applicationId);
    this._stage(rec, 'document-upload-started', 'pending', { typeId: doc?.typeId });
    rec.stageLog.add('document-upload-started');
    try {
      const typeId = String(doc?.typeId ?? '').trim();
      if (rec.documents.some(item => String(item.typeId) === typeId)) {
        throw new BdrisApiError(ERR.DUPLICATE_REQUEST, `document type ${typeId} already uploaded for this application`);
      }
      const r = await rec.session.uploadDocument(doc);
      if (!r?.attachmentId) throw new BdrisApiError(ERR.MISSING_ATTACHMENT_ID, 'upload completed without an attachment id');
      // Keep this application's original document bytes in its isolated session.
      // The browser flow sends both attachment IDs AND the file parts again in
      // the final /br/application multipart request. Never rely on upload IDs alone.
      rec.documents.push({
        ...r, typeId,
        data: Buffer.isBuffer(doc?.data) ? Buffer.from(doc.data) : null,
        filename: String(doc?.filename || 'document.pdf'),
        contentType: String(doc?.contentType || 'application/pdf'),
        fieldName: String(doc?.fieldName || 'files'),
      });
      rec.stageLog.add('document-upload-completed');
      this._stage(rec, 'document-upload-completed', 'ok', { typeId: r.typeId, attachmentId: String(r.attachmentId) });
      return { ok: true, attachmentId: String(r.attachmentId), url: r.url, typeId: r.typeId };
    } catch (err) {
      this._stage(rec, 'document-upload-completed', 'error', { errorDetail: err.message });
      throw err;
    }
  }

  // ------------------------------------------------- Stage E: final submit --
  async submitApplication(applicationId, fields, files) {
    const rec = this._requireSession(applicationId);
    const uploaded = rec.documents || [];
    const missing = uploaded.filter(d => !d.attachmentId);
    const uniqueTypes = new Set(uploaded.map(d => String(d.typeId || '')));
    if (missing.length || uploaded.length !== 2 || uniqueTypes.size !== 2 || uniqueTypes.has('')) {
      const err = new BdrisApiError(ERR.MISSING_ATTACHMENT_ID,
        `final submit requires exactly 2 distinct uploaded document IDs; found ${uploaded.filter(d => d.attachmentId).length}`);
      this._stage(rec, 'final-submit-started', 'error', { errorDetail: err.message });
      throw err;
    }
    this._stage(rec, 'final-submit-started', 'pending');
    rec.stageLog.add('final-submit-started');
    try {
      // Use explicit caller files when provided; otherwise reconstruct the two
      // final multipart file parts from this application's own uploaded bytes.
      // This fixes the observed fields=43, attachmentIds=2, binaryFiles=0 case.
      const suppliedFiles = Array.isArray(files) ? files.filter(f => Buffer.isBuffer(f?.data) && f.data.length > 0) : [];
      let finalFiles = suppliedFiles.length ? suppliedFiles : uploaded.map((d, i) => ({
        name: d.fieldName || 'files',
        filename: d.filename || `document-${i + 1}.pdf`,
        contentType: d.contentType || 'application/pdf',
        data: Buffer.isBuffer(d.data) ? Buffer.from(d.data) : null,
      })).filter(f => Buffer.isBuffer(f.data) && f.data.length > 0);
      // Some legacy callers provide the one prepared document rather than two
      // parts. The established V153 workflow intentionally reuses that same
      // prepared file for both attachment slots, so emit it twice.
      if (finalFiles.length === 1 && uploaded.length === 2) {
        finalFiles = [finalFiles[0], { ...finalFiles[0], data: Buffer.from(finalFiles[0].data) }];
      }
      if (finalFiles.length !== 2) {
        throw new BdrisApiError(ERR.INVALID_APPLICATION_DATA,
          `final submit requires 2 binary document parts; found ${finalFiles.length}. Re-upload documents before retrying.`);
      }
      const r = await rec.session.submitApplication({ fields, files: finalFiles });
      rec.submitDiagnostics = r.diagnostics || rec.session.stages.submitDiagnostics || null;
      rec.stageLog.add('final-submit-completed');
      rec.applicationNumber = r.applicationNumber;
      // Clear sensitive document bytes after official success; retain metadata.
      for (const doc of rec.documents) doc.data = null;
      this._stage(rec, 'final-submit-completed', 'ok', { applicationNumber: r.applicationNumber });
      return r;
    } catch (err) {
      rec.submitDiagnostics = err.detail?.redirectChain ? err.detail : (rec.session.stages.submitDiagnostics || err.detail || null);
      this._stage(rec, 'final-submit-completed', 'error', { errorDetail: err.message, submitDiagnostics: rec.submitDiagnostics });
      throw err;
    }
  }

  _requireSession(applicationId) {
    const rec = this.sessions.get(String(applicationId));
    if (!rec) throw new BdrisApiError(ERR.SESSION_MISMATCH, `no isolated session for application ${applicationId}`);
    return rec;
  }

  // Store the validated application JSON on THIS application's isolated
  // session only; used later for the final submit field mapping.
  setApplicationJson(applicationId, json) {
    const rec = this._requireSession(applicationId);
    rec.appJson = json;
    return { ok: true, applicationId: String(applicationId) };
  }
  getApplicationJson(applicationId) {
    return this._requireSession(applicationId).appJson || null;
  }

  cleanupExpired() {
    const now = Date.now();
    for (const [id, rec] of this.sessions) {
      const age = now - new Date(rec.updatedAt).getTime();
      if (age > SESSION_TTL_MS) {
        // Safe cleanup: drop secrets from memory, keep sanitized progress tail.
        rec.session.jar._cookies.clear();
        rec.session.csrf = '';
        for (const doc of rec.documents || []) doc.data = null;
        this.sessions.delete(id);
        console.log(`[BDRIS ORCH] expired session cleaned: app=${id.slice(0, 12)}`);
      }
    }
  }

  getProgress() {
    return { applications: [...this.progress.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
  }
  getSessions() {
    return {
      sessions: [...this.sessions.values()].map(r => ({
        applicationId: r.applicationId, profileId: r.profileId, sessionId: r.sessionId,
        currentStage: r.currentStage, status: r.lastStatus, updatedAt: r.updatedAt,
      })),
    };
  }
  getSessionCount() { return this.sessions.size; }
}

module.exports = { BdrisOrchestrator, STAGES };
