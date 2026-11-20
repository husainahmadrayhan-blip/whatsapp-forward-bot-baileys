# V273 Source Audit — 2026-10-11

This package is a V272 candidate with a source-comparison report. It does NOT certify that every historic behavioral fix survived later changes.

## Verified exact comparisons
- V270 admin_server.js and delivery_accounting.js match V272 byte-for-byte.
- V271 office-lid-bindings.json matches V272 byte-for-byte.
- V271 index.js differs only by a 25-line Nextsoft-first integration addition.
- V267 React Engine differs only in address_geo.py, where a 14-line birthplace-district improvement was added.

## Important
- V259–V267 are partial React Engine snapshots; do not overwrite the latest engine with an older snapshot.
- Earlier versions V257–V266 include superseded changes; identical hash checks cannot establish semantic preservation of all fixes.
- Never ship session cookies, .env, API keys or WhatsApp auth directories.
- Live WhatsApp, BDRIS and Nextsoft verification was not run.

## Source ZIP audit (same-name files compared against candidate)
| ZIP | Files | Identical | Different | Not in candidate |
|---|---:|---:|---:|---:|
| V250-EXTENSION-DOCUMENT-ERROR-OTP-ADDRESS-PARTIAL.zip | 382 | 373 | 8 | 1 |
| V251-PERMANENT-DELIVERY-LEDGER-PADDLE-OCR.zip | 383 | 374 | 8 | 1 |
| V252-NEW-OFFICE-LEDGER-REGRESSION.zip | 385 | 376 | 8 | 1 |
| V253-FAILED-OFFICE-IMAGE-RECOVERY-PADDLE-DOB.zip | 388 | 379 | 8 | 1 |
| V254-GROUP-AUTO-APPLICATION-COLLAGE.zip | 390 | 381 | 8 | 1 |
| V255-MAKE-MENTION-GEMINI-ONLY.zip | 390 | 381 | 8 | 1 |
| V256-MAKE-VERIFIED-NAME-TRAILING-ONLY.zip | 390 | 381 | 8 | 1 |
| V257-PROFILE-REACTION-RETRY.zip | 390 | 381 | 8 | 1 |
| V258-CHILD-ORDER-WHATSAPP-RECOVERY.zip | 391 | 381 | 8 | 2 |
| V259-FULL-WINDOW-AFTER-DOCUMENTS.zip | 65 | 60 | 4 | 1 |
| V260-WINDOW-AND-CHILD-ORDER-RECOVERY.zip | 65 | 60 | 4 | 1 |
| V261-BIRTHPLACE-DISTRICT-FIX.zip | 66 | 62 | 2 | 2 |
| V261-OFFICE-ADDRESS-CHILD-RECOVERY(1).zip | 66 | 61 | 3 | 2 |
| V261-OFFICE-ADDRESS-CHILD-RECOVERY.zip | 66 | 61 | 3 | 2 |
| V262-CHILD-NEXT-TIMEOUT-FIX.zip | 67 | 62 | 2 | 3 |
| V263-ADDRESS-EN-COMPLETION.zip | 68 | 62 | 2 | 4 |
| V264-OFFICE-REACTION-REGISTRY-FIX.zip | 66 | 62 | 2 | 2 |
| V265-WINDOWS-STATE-EPERM-FIX.zip | 67 | 62 | 2 | 3 |
| V266-OFFICE-NUMBERS-CONNECTED.zip | 67 | 64 | 2 | 1 |
| V267-BIRTHPLACE-TWO-LINES.zip | 67 | 65 | 1 | 1 |
| V268-NEW-LEDGER-FAILED-CARD-UI-PATCH.zip | 2 | 0 | 1 | 1 |
| V269-CUSTOMER-LEDGER-CARD-PATCH.zip | 2 | 0 | 1 | 1 |
| V270-INTEGRATED-OLD-CARDS-PATCH.zip | 2 | 2 | 0 | 0 |
| V271-ZON08-OFFICE-LID-ROUTING-PATCH.zip | 2 | 1 | 1 | 0 |

## Remaining validation
1. Diff conflicting main index.js and Make-Server/index.js versions and run command regressions.
2. Verify /make Nextsoft response → PDF end-to-end with test account and valid data.
3. Verify V153 OTP, office routing, child order, review consent, and dashboard history against live services.
