# V200 — Restore V5.5 complete verified-data path

Root cause found by comparing V199 with the user-provided V5.5 Separate Original Server:
V199 had lost V5.5's `hydrateFromAllFields()` final hydration/completeness path, while the optional fast birth-get source could short-circuit with a partial record. That partial record could reach PDF generation with father/mother fields blank.

Fix:
- Restored V5.5 same-page `allFields` hydration for applicant/father/mother and core verified fields.
- Partial fast-source responses are now ignored and flow continues through original BDRIS/eVerify verification.
- Restored hard completeness validation before verified data is returned.
- Added final bot-side PDF gate so a partial record can never be rendered/sent even if another upstream regression occurs.
- No values are invented or filled by Gemini.
- Position/image/tunnel/CAPTCHA changes from later versions remain intact.
