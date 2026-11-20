/**
 * BDRIS API-ONLY Bot entry (V153)
 * ===============================
 * Wires the Bot Bridge (fixed port 8791) to the BDRIS API orchestrator and
 * exposes the Bot-side control API for the dashboard / authorized callers:
 *
 *   POST /bot/api/initialize   { applicationId, profileId, sessionId?, cookieHeader?, csrfToken? }
 *   POST /bot/api/otp/send     { applicationId, params }
 *   POST /bot/api/otp/verify   { applicationId, otp }            (authorized user interaction only)
 *   POST /bot/api/upload       { applicationId, typeId, filename, contentType, base64|fileBase64 }
 *   POST /bot/api/submit       { applicationId, fields, files:[{name,filename,contentType,base64}] }
 *   GET  /bot/api/progress
 *   GET  /bot/api/sessions
 *
 * SECURITY: cookieHeader/csrfToken are accepted ONLY from a live, authorized
 * Extension relay for the same application; they stay in process memory and
 * are never logged or returned by any API.
 *
 * NO browser runtime: this file never requires puppeteer/playwright.
 */

'use strict';

const bridge = require('./bot-bridge');
const bdrisApiOrchestrator = require('./bdris-orchestrator-instance');
const { BdrisApiError } = require('./bdris-api-client');

let started = null;

async function startBdrisApiBot({ getProgressExtra } = {}) {
  if (started) return started;
  const orchestrator = bdrisApiOrchestrator;

  const handlers = {
    onEvent: async (evt) => {
      // Extension-originated events: keep session isolation. One application's
      // events never reach another application's session record.
      const appId = String(evt.applicationId || '');
      if (appId) {
        console.log(`[BDRIS EVT] app=${appId.slice(0, 12)} type=${evt.eventType} status=${evt.status}`);
      }
      if (evt.eventType === 'BDRIS_STAGE_ERROR' && evt.status === 'error') {
        const detail = String(evt.data?.item?.message || '').slice(0, 300);
        if (orchestrator.progress.has(appId)) {
          const view = orchestrator.progress.get(appId);
          view.errorDetail = detail;
          view.status = 'error';
        }
      }
    },
    onDocumentRequest: async (payload) => {
      const sessionKey = String(payload.sessionKey || '');
      return { ok: true, sessionKey, handled: 'queued', applicationId: sessionKey };
    },
    getProgress: () => ({
      ...orchestrator.getProgress(),
      ...(getProgressExtra ? getProgressExtra() : {}),
      bridge: { port: bridge.BRIDGE_PORT, profiles: bridge.getProfiles().size },
    }),
    getSessions: () => orchestrator.getSessions(),
    control: async (method, pathname, body) => {
      const op = pathname.replace('/bot/api/', '');
      const requireOk = (r) => {
        if (r instanceof Error || r?.ok === false) throw r;
        return { ok: true, ...r };
      };
      try {
        switch (op) {
          case 'initialize': {
            if (!body?.applicationId) throw new BdrisApiError('INVALID_APPLICATION_DATA', 'applicationId required');
            const r = await orchestrator.initialize(body);
            return requireOk(r);
          }
          case 'otp/send': {
            const r = await orchestrator.sendOtp(body?.applicationId, body?.params || {});
            return requireOk(r);
          }
          case 'application': {
            // React Parser / Extension hand-off: formatted text or JSON in,
            // validation report out. Uses THIS application's isolated session.
            const { convert } = require('./text_to_json');
            const { validate, applicationToSubmitFields } = require('./bdris-application-validator');
            let appJson = body?.application;
            let source = 'json';
            if (!appJson && body?.text) { const c = convert(body.text); if (c.error) return { ok: false, code: 'PARSE_FAILED', error: c.error, report: { ok: false, blockingErrors: [c.error], fields: [] } }; appJson = c.json; source = 'text'; }
            if (!appJson) return { ok: false, code: 'INVALID_APPLICATION_DATA', error: 'application JSON or text required', httpStatus: 400 };
            const report = validate(appJson);
            if (!report.ok) return { ok: false, code: 'VALIDATION_FAILED', error: report.blockingErrors.join(' | '), report, httpStatus: 400 };
            if (body?.applicationId) {
              if (!orchestrator.sessions.has(String(body.applicationId))) {
                await orchestrator.initialize(body);
              }
              orchestrator.setApplicationJson(body.applicationId, appJson);
              orchestrator.progress.get(String(body.applicationId)).parserSource = source;
            }
            return { ok: true, source, report, applicationId: body?.applicationId || '' };
          }
          case 'application/submit-fields': {
            const { applicationToSubmitFields } = require('./bdris-application-validator');
            const json = body?.application || orchestrator.getApplicationJson(body?.applicationId);
            if (!json) return { ok: false, code: 'SESSION_MISMATCH', error: `no stored application JSON for ${body?.applicationId}` };
            let attachmentIds = body?.attachmentIds;
            if (!attachmentIds) {
              attachmentIds = {};
              for (const d of (orchestrator.progress.get(String(body?.applicationId))?.documents || [])) attachmentIds[d.typeId] = d.attachmentId || '';
            }
            return { ok: true, fields: applicationToSubmitFields(json, { attachmentIds }) };
          }
          case 'otp/verify': {
            const r = await orchestrator.verifyOtp(body?.applicationId, body?.otp, body?.params || {});
            return requireOk(r);
          }
          case 'upload': {
            const buf = Buffer.from(String(body?.base64 || body?.fileBase64 || ''), 'base64');
            const r = await orchestrator.uploadDocument(body?.applicationId, {
              data: buf, filename: body?.filename, contentType: body?.contentType,
              typeId: body?.typeId, fieldName: body?.fieldName, extraFields: body?.extraFields,
            });
            return requireOk(r);
          }
          case 'submit': {
            const files = (body?.files || []).map(f => ({
              name: f.name, filename: f.filename, contentType: f.contentType,
              data: Buffer.from(String(f.base64 || ''), 'base64'),
            })).filter(f => f.data.length);
            let fields = body?.fields;
            if (!fields) {
              const { applicationToSubmitFields } = require('./bdris-application-validator');
              const json = orchestrator.getApplicationJson(body?.applicationId);
              if (!json) return { ok: false, code: 'SESSION_MISMATCH', error: `no stored application JSON for ${body?.applicationId}` };
              const attachmentIds = {};
              for (const d of (orchestrator.progress.get(String(body?.applicationId))?.documents || [])) attachmentIds[d.typeId] = d.attachmentId || '';
              fields = applicationToSubmitFields(json, { attachmentIds });
            }
            const r = await orchestrator.submitApplication(body?.applicationId, fields, files);
            return requireOk(r);
          }
          case 'progress':
            return { ok: true, ...handlers.getProgress() };
          case 'sessions':
            return { ok: true, ...handlers.getSessions() };
          default:
            throw new BdrisApiError('UNKNOWN_OPERATION', `unknown /bot/api/${op}`);
        }
      } catch (err) {
        const code = err?.code || 'OPERATION_FAILED';
        // Return sanitized submit diagnostics to the authorized Bot caller.
        // The diagnostic object is already redacted by bdris-api-client.js.
        const diagnostics = err?.detail && typeof err.detail === 'object' ? err.detail : null;
        return { ok: false, code, error: String(err?.message || err).slice(0, 900), diagnostics,
          httpStatus: err?.code === 'INVALID_APPLICATION_DATA' ? 400 : 502 };
      }
    },
  };

  started = await bridge.startBridge({ handlers });
  started.orchestrator = orchestrator;
  return started;
}

module.exports = { startBdrisApiBot };
