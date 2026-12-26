# LID / Group ID-wise Office Delivery Summary — 2026-12-15

## Bot Control update
A new “ডেলিভারি রিপোর্ট” tab is available in the live Bot Control panel (port 8787).

### Report behavior
- User selects a start date and end date.
- Both dates are inclusive and interpreted as Bangladesh local dates (Asia/Dhaka, UTC+06:00).
- Only persisted accounting events with type `delivered` are counted.
- Report is grouped by exact `customerJid` (WhatsApp LID or Group JID), then by Zone.
- Shows total successful deliveries per Zone, per-ID Zone breakdown, per-ID total, number of distinct IDs, and overall total.
- Bengali and English zone digits are normalized (e.g. অঞ্চল - ০১ / ZON-01 -> ZONE_01).
- Invalid dates and reversed ranges are rejected.

### Data integrity / scope
- Reads the existing `office-delivery-accounting.json` event ledger; no old events are rewritten or deleted.
- Does not count `received`, `matched`, `failed`, or work-intake events.
- Per-ID means the exact delivery target saved as `customerJid` in each successful delivery event. Existing events missing a customerJid are excluded.
- Does not alter office return serial counters, the 03:00 serial reset, V5 submission serial, BDRIS/OCR flow, or delivery routing.

### Files changed
- `delivery_accounting.js`: added `targetDeliveryReport(fromDate,toDate)`.
- `admin_server.js`: added GET `/api/office-delivery-report?from=YYYY-MM-DD&to=YYYY-MM-DD` and the visible Bot Control tab.
- `current_dashboard.html` was restored unchanged; the live panel is served from `admin_server.js`.

### Backups
- `delivery_accounting.js.before-lid-delivery-report-20261215.bak`
- `admin_server.js.before-lid-delivery-report-20261215.bak`
- `admin_server.js.before-lid-delivery-report-ui-20261215.bak`

### Validation
- `node --check delivery_accounting.js` and `node --check admin_server.js`: PASS.
- Live dashboard HTTP 200 and embedded JavaScript syntax: PASS.
- Live report API: PASS. Test range 2026-12-01 through 2026-12-31 returned 70 delivered events, 14 distinct LID/Group IDs, and zone totals ZONE_01=2, ZONE_07=68.
- The test above reads existing ledger data; it does not create or modify delivery events.
