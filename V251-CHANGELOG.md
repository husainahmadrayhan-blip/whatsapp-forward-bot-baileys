# V251: Office image delivery accounting / OCR

- Permanent delivery events (removed 10-day pruning), atomic JSON writes.
- Customer name and Customer x Office rates stored in `office-delivery-accounting.json`.
- New daily, weekly, monthly and all-time report API `/api/delivery-ledger?period=day|week|month|all` and dashboard UI.
- Each delivery stores rate snapshot. Rate assigned later fills previously unpriced deliveries for that customer/office; already-priced historical events retain their price.
- PaddleOCR attempted first on office images, with existing OCR and Gemini fallbacks on failure. PDF handling retains original matcher.
- DOB matching uses existing `office_matcher.normalizeBirthDate()` canonical ISO `YYYY-MM-DD` internally, accepting common DD/MM/YYYY and textual input formats. Display may use DD/MM/YYYY; canonical internal value is ISO.
- Legacy manual and automatic deliveries feed the same ledger. Deduplication is supported for events with a `deliveryKey`; pre-existing delivery calls do not always provide a stable media key, so universal duplicate protection is NOT guaranteed.

## Tests
- JS syntax checks: PASS (`index.js`, `admin_server.js`, `delivery_accounting.js`).
- Ledger unit simulation: PASS (separate office rates, persistent storage, history, day/week/month reports, names, key-based deduplication).
- Existing DOB normalization and strict full DOB tests: PASS.
- Full live WhatsApp, PaddleOCR engine inference, BDRIS and end-to-end office delivery: NOT TESTED in this environment.
- Some unrelated existing regression tests fail or require missing fixtures; this build is NOT fully regression-certified.

## Run
Use the existing Windows run script and dependencies. Back up `office-delivery-accounting.json` before upgrading. Rate changes apply to future deliveries and to earlier *unpriced* deliveries only.
