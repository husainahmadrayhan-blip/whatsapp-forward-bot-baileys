# V193 — Make Registrar Office Image Restore

Root cause found by comparing the standalone Make Server with the integrated bot:

- The standalone Make Server already owns `/api/bot/pdf-image-match`.
- That endpoint matches the official eVerify `registrationOffice` against the saved `pdf-images/library.json`, using the original normalized office-name / zone logic.
- The integrated bot had later added a second, separate `findMakePDFImage()` matcher and fetched `/api/pdf-images` directly.
- That duplicated matcher changed the old selection behavior and could miss an image that the original Make Server would select.

Fix:
- `findMakePDFImage()` now delegates selection back to the original Make Server endpoint `/api/bot/pdf-image-match?registeredOffice=...`.
- Only verified Registrar/Registration Office is sent; applicant address is never used for image selection.
- The returned original image metadata (including saved position) is passed into the existing PDF generation flow.
- V192 CAPTCHA verify/scope fix and V190 name-cleanup restore are retained.

Added runtime logs:
- `[MAKE PDF IMAGE] matched by original server: ...`
- `[MAKE PDF IMAGE] no original-server match: ...`
- `[MAKE PDF IMAGE] original-server matcher failed: ...`
