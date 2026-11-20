# V153 API-only ZIP Review & Safety Fix (2026-11-13)

## Source reviewed
`V153-API-ONLY-FINAL.zip` supplied in this conversation.

## Verified locally
- `bdris-api-bridge-test.js`: 13/13 passed.
- `application-flow-audit-test.js`: 15/15 passed.
- `user-json-flow-test.js`: 7/7 passed.
- `node --check live-bdris-test.js`: passed.
- Static no-browser-runtime test in the Bridge suite passed.

These are local/mock tests only. No live BDRIS application was submitted.

## Safety correction made
The previous `live-bdris-test.js` attempted `/api/br/application/upload` first even though the endpoint verification report labels it as a candidate/unverified endpoint. It then fell back to `/admin/doc/upload`, and could continue toward final submission without a confirmed attachment ID.

The runner now:
- Uses only the endpoint documented from the supplied Network evidence: `/admin/doc/upload`.
- Requires explicit `--attachment-type-id` and `--upload-field-name` values from a fresh authorized Network capture instead of guessing them.
- Requires a real image file.
- Stops immediately if upload fails, response is not JSON, or `files[].id` is absent.
- Does not proceed to final submission without a confirmed attachment ID.

## Important limitations
- Exact upload field name and attachment type must be taken from a fresh authorized Network capture. Do not assume the example values in the usage text are correct for every document type.
- Final Submit parameter names still require fresh live verification for the exact application form.
- The ZIP does not contain `V153-Engine/src/index.js`; `index.js` attempts to load it and logs a guarded failure. The standalone API Bridge starts independently via `bdris-bot-entry.js`, but the missing legacy V153 Engine cannot be validated from this ZIP.
- The Chrome Extension ZIP was not supplied in this turn, so Extension v3.8.1 integration was not independently inspected.
- Live BDRIS OTP, upload, and final submission were not tested.

## Security
Do not share session cookies, CSRF tokens, OTP values, or personal identity documents in chat. The live runner accepts credentials on the command line in this version; command-line arguments may be exposed through shell history or process inspection. Prefer a protected local credential handoff in a subsequent security hardening pass.
