# TEST-REPORT.md — BDRIS API-ONLY Bridge & Workflow

Test file: `bdris-api-bridge-test.js` in the V153 Bot Server project.
Run: `node bdris-api-bridge-test.js` (uses `BRIDGE_PORT` env, e.g. 8799 when 8791 is occupied).
**No real BDRIS application was submitted.** All BDRIS responses are served by a local mock server.

## Result: 13 / 13 PASSED (exit code 0)

## v2 application-flow audit: `application-flow-audit-test.js` — 15 / 15 PASSED (exit 0)
Fixture: the supplied তানজিলা আক্তার birth-registration information (`test-fixture-text.js`, verbatim).

| # | Requirement | Test | Result |
|---|---|---|---|
| 1 | Formatted text parsing | `text_to_json.convert` end-to-end; no blank markers leak into schema | ✔ |
| 2 | Bangla/English name extraction | child/father/mother bn+en names exact | ✔ |
| 3 | Date extraction | `29/07/2008`; parent blanks stay blank | ✔ |
| 4 | Father/mother separation | NIDs, BRNs, nationalities correct | ✔ |
| 5 | Address extraction | division→village for all 3 address groups, ward `06`, gender `FEMALE`, order `01` | ✔ |
| 6 | JSON schema validation | report categories; mandatory blanks block with exact field; optional blanks don't block; the 6 requested blank fields reported | ✔ |
| 7 | Geo data validation | geoIds 31/374/2003475 resolved by name; wrong union NOT guessed | ✔ |
| 8 | React→Extension→Bridge | `POST /bot/api/application` (text) → report + session; invalid input rejected with field names; Extension `START_APPLICATION` now emits `application-received` event | ✔ |
| 9 | App/Session ID isolation | 4 concurrent parser requests, isolated sessions and appJson | ✔ |
| 10 | OTP request formatting | mobile from JSON in `/api/otp/sent` | ✔ |
| 11 | OTP verification parsing | `isVerified:true/false`, wrong OTP → error | ✔ |
| 12 | Multipart upload | bytes preserved, `files[].id` mapped to THIS session only | ✔ |
| 13 | Final Submit payload | multipart with mapped 65 fields incl. `_csrf`, geo IDs, attachment id; success confirmed by official Application Number | ✔ |
| 14 | Official HTML parsing | success/number/error patterns; bare HTTP 200 ≠ success | ✔ |
| 15 | Concurrent parser requests | `Promise.all` × 4 isolated sessions | ✔ |

All BDRIS responses were **mocked**. No real application was submitted. **Live BDRIS-verified: none.**

## v1 bridge tests (unchanged, still passing)

## v3 user-supplied JSON live-flow simulation: `user-json-flow-test.js` — 7/7 PASSED (exit 0)
Fixture: the user-supplied V153 React-parser JSON (verbatim; mobile added from the user's own contact `01797546040` for OTP delivery).
Fixes required by this schema and now implemented: childOrder `1`→`01` normalization, city-corporation addresses (union optional, `WardInCityCorp` cascade, `permAddrLocationId=5689`), `division` suffix cleanup (`ঢাকা বিভাগ`→`ঢাকা`), `passport` field mapping (`fatherPassportNumber`/`motherPassportNumber`, ids verified in content.js).

| Stage | Result (mocked BDRIS) |
|---|---|
| A validation + session init | ✔ isolated cookie jar + CSRF |
| B OTP send | ✔ to 01797546040 |
| C OTP verify | ✔ wrong OTP fails; user-supplied `427913` → `isVerified:true` |
| D image upload | ✔ real PNG bytes multipart; `files[].id=555001` |
| E final submit | ✔ mapped fields + attachment + `_csrf`; official number only |
| Dashboard | ✔ 8/8 stages done, no secrets |

**A real live BDRIS test could NOT be executed from this environment** (no authorized BDRIS session exists outside the user's browser). A ready-to-run live script `live-bdris-test.js` is included: it performs real Stage A→E with the user's own cookies/CSRF, waits for the user's OTP, accepts any image file, and requires typing `CONFIRM-SUBMIT` before any real submission. See LIVE-TEST-GUIDE-BN.md.

## v1 bridge tests (unchanged, still passing)

| # | Requirement (master spec §10) | Test | Result |
|---|---|---|---|
| 1 | Extension Bridge health check | T1 `/health` returns `name='new-extension-bridge-bot'`, `browserRuntime:'none (API-only)'` | ✔ |
| 2 | Extension-to-Bot event delivery | T2 `POST /extension` batch → per-event ACKs | ✔ |
| 3 | Bot-to-Extension command delivery | T3 enqueue → `/next-command` → `/command-result` | ✔ |
| 4 | Multiple concurrent application sessions | T4 three apps initialized concurrently via `/bot/api/initialize` | ✔ |
| 5 | Session isolation | T5 duplicate init → `DUPLICATE_REQUEST`; unknown app → `SESSION_MISMATCH`; 3 isolated sessions | ✔ |
| 6 | Duplicate-event handling | T6 same `requestId` twice → second ACK `duplicate:true` | ✔ |
| 7 | OTP request formatting (mocked) | T7 `POST /api/otp/sent` JSON with exact params, no OTP value | ✔ |
| 8 | OTP verification response parsing | T8 wrong OTP → `OTP_VERIFY_FAILED` (never fake success); `isVerified:true` → success; control-API path | ✔ |
| 9 | Multipart upload formatting (mocked) | T9 real multipart boundary; original bytes preserved; `attachmentTypeId` sent | ✔ |
| 10 | Attachment ID mapping | T10 `files[].id` captured (`777`); empty `files` → `MISSING_ATTACHMENT_ID` | ✔ |
| 11 | Final Submit formatting (mocked) | T11 `POST /br/application` multipart (not JSON), `_csrf` + attachment bytes preserved; Application Number only on confirmed success; HTTP 200 + failure text → `SUBMIT_REJECTED` | ✔ |
| 12 | HTML success/error response parsing | T12 `meta`/`input` CSRF extraction; Bengali success/error patterns | ✔ |
| 13 | Reconnection and timeout handling | T13 in-flight command not redelivered (no dupes) + T13b malformed request → 400, bridge alive, no restart | ✔ |
| 14 | No browser runtime launched by Bot Server | T14 static scan of API modules (no puppeteer/playwright/child_process) + dynamic check that no puppeteer/playwright module was loaded; PDF browser is opt-in (`ENABLE_PDF_BROWSER=1`) | ✔ |

## What each category covers
- **Locally tested (real HTTP over 127.0.0.1):** bridge endpoints, event ACK/dedupe, command queue/in-flight/retry semantics, session isolation, dashboard APIs, error taxonomy, crash resilience.
- **Mock-tested (mock BDRIS server):** full Stage A→E request formatting, response parsing, multipart byte preservation, attachment mapping, success/failure determination, HTML parsing.
- **Live BDRIS-verified:** **none** — live testing requires a fresh authorized session and explicit user approval (per master spec).
- **Blocked by missing evidence:** candidate endpoints `/api/br/application/register`, `/api/application/details`, `/api/br/info/status/` (not implemented, see ENDPOINT-VERIFICATION.md); exact canonical OTP/submit field names require one live authorized capture.

## Not covered / honest notes
- WebSocket frames (`WS /extension`) are implemented per the Extension's exact protocol but the test suite exercises the HTTP path (the `ws` package was not installed in this workspace); the HELLO/PING/COMMAND frame format matches background.js verbatim.
- The supplied V153 zip does not contain `V153-Engine/src/index.js`, so that engine's own behavior is outside the test scope; the new modules are load-guarded so they cannot affect it.
