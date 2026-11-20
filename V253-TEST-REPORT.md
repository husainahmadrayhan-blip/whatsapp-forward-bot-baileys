# V253 Failed Office Image Recovery + Paddle DOB Safety

Changes:
- Pending failures shown across all days in Bot Control, with original office source JID and failure reason.
- Existing manual send button and explicit customer selection reused; no automatic send on ambiguous DOB.
- PaddleOCR lines validated against birth labels, excluded issue/registration date labels, and BRN first-four-digit birth year.
- Ambiguous Paddle dates block fallback OCR and are queued for manual review.
- Manual resend ledger deduplicated by pending ID + customer JID.
- Unknown DOB cannot return all customers as candidates.

Local checks: `node v253_failed_image_ocr_test.js` PASS; `node v252_new_office_ledger_test.js` PASS; `node --check index.js` PASS; `node --check admin_server.js` PASS.
Not verified: live Windows PaddleOCR, WhatsApp send, and end-to-end browser interaction.
