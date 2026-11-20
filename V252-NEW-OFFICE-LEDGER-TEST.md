V252 New Office Ledger Regression
- Dynamic Office ID from Control Center is used as the ledger officeId.
- A successful WhatsApp media send is required before delivered accounting.
- Stable source-media-ID + recipient deduplicates repeated delivered accounting.
- Customer × Office rates remain independent; permanent ledger survives module reload.
- Automated isolated regression: node v252_new_office_ledger_test.js (PASS).
- Syntax: node --check index.js (PASS).
- IMPORTANT: No live WhatsApp/BDRIS network delivery was performed in this environment. The test simulates successful send and tests actual ledger module persistence; it does not assert end-to-end live success.
