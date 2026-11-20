# API-FLOW-REPORT.md — BDRIS API-ONLY Workflow (V153 + Extension Bridge)

> Status legend: ✅ Confirmed & locally tested · 🧪 Mock-tested only · ⚠️ Unverified (needs live evidence) · 🚫 Blocked by missing evidence / security requirements.

## 1. Architecture

```
Chrome Extension (authorized BDRIS session)          V153 Bot Server (Node.js, API-ONLY)
─────────────────────────────────────────            ─────────────────────────────────────
content.js / display-capture.js /                     bot-bridge.js        ← fixed port 8791
http-response-bridge.js                                    │ HTTP: /health /next-command
        │  (user's real browser session)                   │       /command-result /extension
background.js ──HTTP+WS──▶ 8791  ──────────────────────▶ │       /bot/api/*  /dashboard
  events: requestId, applicationId, profileId,           bdris-bot-entry.js   ← wiring + control API
  sessionId, eventType, timestamp, status                bdris-orchestrator.js← stage machine, isolation
  ACK + retry + duplicate protection                     bdris-api-client.js  ← fetch-only BDRIS client
                                                         bdris-progress-dashboard.html
```

The Bot Server execution path contains **no Puppeteer, Puppeteer-core, Playwright, Chromium or Chrome launch**.
The only historical browser use in the Bot (PDF generation) is now **disabled by default** (`ENABLE_PDF_BROWSER=1` opts in).
Tests assert this both statically and functionally (no puppeteer/playwright module is ever loaded).

## 2. Stage-by-stage flow

### Stage A — Application Initialization ✅ (mock-tested)
- `POST /bot/api/initialize { applicationId, profileId, sessionId?, cookieHeader?, csrfToken? }`
- Each application gets its own `BdrisSession` with its own cookie jar + CSRF. Sessions are never shared.
- Duplicate `applicationId` initialization → `DUPLICATE_REQUEST` error.
- Unknown `applicationId` on later stages → `SESSION_MISMATCH` error.
- Homepage is fetched to establish/confirm session context; `_csrf` extracted from `meta[name=_csrf]` or `input[name=_csrf]`.

### Stage B — OTP Send 🧪 `POST /api/otp/sent`
- Parameters are relayed verbatim (JSON first, `x-www-form-urlencoded` fallback on 415/404).
- CSRF header `X-CSRF-TOKEN` attached when a token is held.
- OTP values are never logged; the OTP send response is relayed to the dashboard **without** the OTP.

### Stage C — OTP Verify 🧪 `POST /api/otp/verify`
- OTP accepted only through the authorized user interaction (`/bot/api/otp/verify { applicationId, otp }`).
- Success is strictly `isVerified: true` in the parsed response. Anything else → `OTP_VERIFY_FAILED`.
- Request preserves the supplied parameters + CSRF + the app's own cookie jar.

### Stage D — Document Upload 🧪 `POST /admin/doc/upload`
- Real `multipart/form-data` (hand-built boundary stream; document bytes preserved exactly).
- `attachmentTypeId` + `_csrf` fields preserved; filename + content-type preserved.
- Attachment ID captured from the real response structure `files[].id` (with `url`).
- IDs live on the session instance only — never reused across applications.
- No `files[].id` → `MISSING_ATTACHMENT_ID` (never a fake success).

### Stage E — Final Application Submit 🧪 `POST /br/application`
- **Multipart/form-data** (not JSON) exactly as the Network logs indicate.
- Original field names/data preserved; `_csrf` enforced (missing CSRF → `CSRF_MISMATCH`); attachment bytes included.
- Success is confirmed only by the official response: the success message and/or Application Number
  (Bengali/English patterns identical to the Extension's observed parser).
- **HTTP 200 alone is never success.** No message/no number → `SUBMIT_REJECTED`.
- Application Number is surfaced to the dashboard **only** after confirmed success.

## 3. Extension ↔ Bot Bridge ✅ (locally tested)

| Endpoint | Direction | Behavior |
|---|---|---|
| `GET /health` | Ext → Bot | Identifies `new-extension-bridge-bot` (name contract preserved) |
| `WS /extension` | Ext ↔ Bot | HELLO/HELLO_ACK, PING/PONG, COMMAND/COMMAND_RESULT, BDRIS_HTTP_RESPONSE, BDRIS_FLOW_TRACE, spool redelivery |
| `POST /extension` | Ext → Bot | Event ingest (single or `{events:[…]}`), per-event ACK list |
| `GET /next-command` | Ext → Bot | One command per profile; in-flight lock, retry after timeout, no duplicates |
| `POST /command-result` | Ext → Bot | Completes command; duplicate results safely deduped |
| `POST /document-request` | Ext → Bot | Compatibility with background.js document requests |
| `GET /dashboard`, `/dashboard/api/progress`, `/dashboard/api/sessions` | UI | Live progress, no secrets |
| `/bot/api/*` | Bot ops | initialize / otp send / otp verify / upload / submit / progress / sessions |

Every event/command envelope: `requestId, applicationId, profileId, sessionId, eventType, timestamp, status`.

Reliability: ACK + retry (spool in `chrome.storage.session` on the Extension; `.bridge-spool.json` on the Bot), duplicate-event protection by `requestId`, reconnection without server restart, fixed port 8791 (`BRIDGE_PORT` only overrides deliberately), local-only binding `127.0.0.1`, optional `BRIDGE_TOKEN`, payload size limits.

## 4. Dashboard stages
Application Initialized → Session Established → OTP Requested → OTP Verified → Document Upload Started/Completed → Final Submit Started/Completed — with Application ID, Profile ID, Session ID, stage, status, error details, and Application Number (post-confirmation only). OTP/cookies/CSRF are never displayed.

## 4b. Full pipeline (React Parser → final submit) — v2 audit
```
formatted text ─ text_to_json.convert (fixed) ─▶ JSON
             ─ bdris-application-validator ─▶ field report (blocks on mandatory blanks)
             ─ POST /bot/api/application ─▶ isolated session stores appJson
Stage B/C    ─ POST /bot/api/otp/send|verify (mobile from JSON)
Stage D      ─ POST /bot/api/upload (attachmentIds tracked per app)
Stage E      ─ POST /bot/api/submit ─ applicationToSubmitFields(json, attachmentIds)
                                          ─▶ multipart /br/application with _csrf
```
- `/bot/api/application` accepts either `{application: {...}}` or `{text: "..."}` (formatted text) and returns the full validation report; invalid data never reaches a session.
- `/bot/api/application/submit-fields` returns the generated submit field map.
- `/bot/api/submit` without explicit `fields` uses the stored JSON + this application's attachment IDs.
- 15/15 pipeline audit tests pass (`application-flow-audit-test.js`), including concurrent parser requests and session isolation.

## 4c. V153 React-parser JSON schema (v3) — fully supported
The schema the React parser actually produces (`firstNameBn`+`lastNameBn` split, `passport`, city-corporation addresses like `ঢাকা দক্ষিণ সিটি কর্পোরেশন`, ward-only cascade, `area`, `postCode`) is now handled natively:
- childOrder `1` → `01`; ward `৭৩` → `73`
- city-corp: union optional, `WardInCityCorp` used, `LocationId` = city-corp geo ID (e.g. 5689), verified in `geo_data.js`
- `passport` → `fatherPassportNumber`/`motherPassportNumber` (DOM ids verified in content.js)
- `birthPlace` geo: মাদারীপুর(31) → শিবচর(374) → শিরুয়াইল(2003475)
- 7/7 live-flow simulation tests pass (`user-json-flow-test.js`) — real image upload + user-supplied OTP against a realistic mock
- ready-to-run real live script: `live-bdris-test.js` (see LIVE-TEST-GUIDE-BN.md)

## 5. Live-verification requirements ⚠️
- Request/response parameters for `/api/otp/sent`, `/api/otp/verify`, `/admin/doc/upload`, `/br/application` were implemented from the supplied observed evidence and the Extension's own parsing rules. Exact parameter names for the OTP endpoints could not be re-verified without a live authorized session — the parameter set is passed through from the caller, so field-name mismatches (if any) surface as explicit `OTP_SEND_FAILED` / `SUBMIT_REJECTED` errors, never fake successes.
- Unverified candidate endpoints (`/api/br/application/register`, `/api/application/details`, `/api/br/info/status/`) are **not implemented** — see ENDPOINT-VERIFICATION.md.
- Live testing must use a fresh, authorized BDRIS session and explicit user approval.
