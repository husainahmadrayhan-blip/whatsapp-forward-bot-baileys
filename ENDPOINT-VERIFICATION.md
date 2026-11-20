# ENDPOINT-VERIFICATION.md — BDRIS API evidence table

Sources inspected: BDRIS-AutoFill-V3.7.99 extension source (background.js submit-result parser, content.js CSRF extraction, network-capture.js / http-response-bridge.js display relays), the supplied Network logs description (Final Submit is multipart), and the V153 Bot Server code (AUTO-START-INSTRUCTIONS-BN.zip — note: the supplied Bot zip contains **no pre-existing bridge server**; `BRIDGE_PORT=8791` was set in index.js but nothing listened on it, which is why the Extension could not connect).

## Confirmed (implemented + locally/mock tested)

| Endpoint | Method | Content-Type | Auth/Security | Response handling | Evidence |
|---|---|---|---|---|---|
| `GET /health` | GET | JSON | local-only | `{ok:true,name:'new-extension-bridge-bot',…}` | Extension background.js `discoverBridgePort()` requires `name==='new-extension-bridge-bot'` |
| `WS /extension` | WS upgrade | JSON frames | 127.0.0.1 only | HELLO/HELLO_ACK, PING/PONG, PROFILE_ID_CONFLICT, COMMAND, COMMAND_RESULT, BDRIS_HTTP_RESPONSE, BDRIS_FLOW_TRACE | Extension background.js `connectBridgeSocket()` message protocol |
| `GET /next-command` | GET | JSON | profileId query | `{ok:true,command}`; one in-flight command per profile | Extension polling contract |
| `POST /command-result` | POST | JSON | profileId+id | dedupe of duplicate results | Extension `pollExtensionBridge()` |
| `POST /extension` (events) | POST | JSON | 127.0.0.1, size limit | per-event ACKs incl. duplicate flag | New API-ONLY bridge (envelope per master spec) |
| `POST /document-request` | POST | JSON | 127.0.0.1 | recorded + `{ok,…}` | Extension background.js `BDRIS_DOCUMENT_READY` handler |
| `POST /api/otp/sent` | POST | JSON (form fallback) | session cookies + CSRF header | 2xx + no `error` = sent | 🧪 mock-verified formatting; parameter names passed through from caller |
| `POST /api/otp/verify` | POST | JSON (form fallback) | session cookies + CSRF header | `isVerified:true` = success; else `OTP_VERIFY_FAILED` | 🧪 mock-verified parsing; `isVerified` field per supplied observation |
| `POST /admin/doc/upload` | POST | multipart/form-data | session cookies + `_csrf` | `files[].id`, `files[].url` captured | 🧪 mock-verified; response shape `files[].id` per supplied example |
| `POST /br/application` | POST | multipart/form-data (NOT JSON) | session cookies + `_csrf` | success only via official message/Application Number regexes | 🧪 mock-verified; multipart + Bengali/English success & error patterns match Extension's observed parser (background.js lines ~900-907) |

## v2 — REAL live capture evidence (user-supplied, 2026-11-12) — now CONFIRMED

Sources: a real GET `/br/application` HTML page capture + DevTools Network headers from the user's own logged-in Chrome session.

| Item | Confirmed value | Evidence |
|---|---|---|
| `GET /br/application` | 200 OK, `text/html;charset=UTF-8`, issues session cookies | DevTools Network log |
| Main session cookie | `APP_SESSION=<uuid>; Max-Age=1800; Secure; HttpOnly; SameSite=Lax` — **30-minute TTL** | `Set-Cookie` header |
| F5/BotShield cookies | `TS0108b707` (Domain=.bdris.gov.bd), `TS734dcca1027` + `TSe25a3f03029`, `TS00000000076`, `TSPD_101_DID`, `bdris_persist` | `Set-Cookie` / `Cookie` headers |
| CSRF meta format | `<meta name="_csrf" content="...">` + `<meta name="_csrf_headerName" content="X-CSRF-TOKEN">` | HTML `<head>` |
| CSRF transmission | header `X-CSRF-TOKEN` (XHR) **and** `_csrf` field (form/multipart body) | CSP + observed patterns |
| OTP endpoints | form-encoded POST with `phone`, `otp`, `_csrf` + `X-Requested-With: XMLHttpRequest`, `Referer: /br/application` | user draft built from live observation |
| Submit field names | `personInfoForBirth.personNameBn/En`, `personFirstNameBn/LastNameBn(En)`, `personBirthDate`, `thChild`, `gender`, nested `personInfoForBirth.father.person*` / `mother.person*`, `phone` (`+88` prefix), `otp` (re-sent at submit), `relationWithApplicant=SELF`, `declaration=on`, `copyPermAddrToPrsntAddr=yes`, `attachments` | live form mapping (values observed, single sample — structure considered HIGH-CONFIDENCE, exact parameter list still UNVERIFIED for edge fields) |
| Geo wire values | numeric IDs: `permAddrCityCorpCantOrUpazila=5689` (matches Geo Data ✅); birth-place IDs in the sample (`dist=35/upazila=428/union=3965`) conflict with Geo Data (`31/374/2003475`) — sample person differs; **CLI overrides supported** (`--birth-dist-id` etc.) | cross-check vs `geo_data.js` |

Note: the capture contained a different person's data (হাসনা আক্তার) — treated as template/example only; no person data was copied from it. Captured cookies/CSRF were **never written to any file** (they expire in 30 min anyway; a fresh copy is required at run time).

Implementation update: `live-bdris-test.js` now uses the confirmed endpoints/headers/field names, tries `/api/br/application/upload` first with `/admin/doc/upload` as fallback, parses OTP verify via `isVerified` JSON, requires `CONFIRM-SUBMIT`, and confirms success only via the official Bengali/English application-number regexes.

## Candidate endpoints — NOT implemented ⚠️

| Endpoint | Status | Reason |
|---|---|---|
| `/api/br/application/register` | ⚠️ unverified | No request/response evidence in the supplied Extension capture or Network logs. Not invented; excluded from the workflow. |
| `/api/application/details` | ⚠️ unverified | No evidence found. Not used. |
| `/api/br/info/status/` | ⚠️ unverified | No evidence found. Not used. |

## BDRIS-side parameters — evidence state ⚠️
- Final Submit field names: preserved from caller (`/bot/api/submit` fields) and Network-log description of multipart body; the exact canonical field list must be confirmed with one live authorized capture before production use. `_csrf` + cookies are enforced from the live session.
- OTP endpoint parameter names (`/api/otp/sent`, `/api/otp/verify`): the client passes through caller-supplied params verbatim (with a JSON→form fallback), so live captures only need to supply the correct fields. Cannot be confirmed without a fresh authorized session.
- No endpoint requires unreproducible browser-generated security state in the observed set: CSRF is extracted from the server-rendered HTML and cookies come from the user's own live session relayed by the Extension. **No CAPTCHA, OTP, or CSRF control is bypassed.**

## Honest limitations
1. Live BDRIS responses have not been exercised (automated tests are fully mocked; no real application was submitted).
2. If BDRIS enforces signed/one-time tokens issued only inside a browser context beyond cookies+CSRF, that stage will fail with explicit errors (`CSRF_MISMATCH`, `SESSION_EXPIRED`) rather than fake success — the workflow will then require the Extension to relay that token during the user's own session.
3. The supplied V153 Bot Server zip lacks `V153-Engine/src/index.js`; the bridge + API modules are self-contained and load regardless (guarded `try/catch` in index.js), but full WhatsApp-bot behavior of that engine could not be re-verified in this environment.
