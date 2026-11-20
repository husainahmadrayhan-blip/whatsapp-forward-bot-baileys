# V277 – Missing registrar office and address fix

Nextsoft may return only `registrationOffice`, `registerOfficeLocation`, a district-only birthplace and **no permanent address**. The previous code discarded `registerOfficeLocation` and returned a successful `/api/nextsoft/verify` even when required certificate geography was missing. This could create PDFs with incomplete fields.

## Fix
- Preserve registrar office location, administrative geography and permanent address when they are actually returned by the upstream response.
- Before treating Nextsoft as a certificate-ready source, require verified registrar office, registrar location, upazila/district field, and non-placeholder permanent address in both languages.
- If any field is missing, return `502` with a specific `NEXTSOFT_*_MISSING` reason so existing `/make` BDRIS CAPTCHA/eVerify fallback runs. Never fabricate the missing data.
- Also apply the guard in the legacy `/api/submit-captcha` fast-path.

**Tradeoff:** If Nextsoft does not provide full address data, BDRIS CAPTCHA will be used again. This is intentional to prevent incomplete certificates. No live BDRIS/Nextsoft or concurrent user tests were performed here. Backup your previous bot and test separately.
