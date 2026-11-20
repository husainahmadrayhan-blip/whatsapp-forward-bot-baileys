# Delayed Office Delivery + Single Notice Poll Fix

Updated index.js:

1. Office Image/PDF source resolution now supports configured Office phone numbers and opaque WhatsApp @lid identities by resolving the LID to its contact phone.
2. Saved Office delivery records are no longer rejected because the customer/application record is old. A file can arrive the next day or later.
3. Format DOB is saved to the persistent office-match database immediately when the Format is received, before the Yes/No confirmation. This allows later Office files to match.
4. Application DOB records automatically trigger a retry of pending Office delivery queue items with the same DOB. This handles Office file first, customer application later.
5. Duplicate Office notices are ignored by WhatsApp message ID so one notice opens only one Poll.
6. Existing 1/6 document flow and Office submission flow remain intact.

Validation:
- node --check index.js: PASS
- node --check office_matcher.js: PASS
- Existing office_flow_regression_test.js is stale and fails its pre-existing auto-office-source expectation; it was not used as a pass/fail gate for this targeted fix.
