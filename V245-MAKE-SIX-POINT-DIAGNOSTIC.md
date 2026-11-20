# V245 Make Verification Synchronization Diagnostics

Base: V244. Modified only root `index.js` and `Make-Server/index.js`.

1. Navigation diagnostics: timestamp, current URL, timeout reason, fresh-page retry logging.
2. Single CAPTCHA submit: guard against overlapping automatic submissions for the same in-memory session.
3. Result readiness: wait for parent-name text or explicit CAPTCHA error, rather than any generic table/result container.
4. Missing fields: re-extract from the live DOM every 500ms for up to 20s; never invent names or generate incomplete PDFs.
5. Session/navigation tracing: submit/session markers, current URL, result readiness and elapsed-time diagnostics. Existing session cleanup unchanged.
6. Manual/auto comparison support: logs at submit, result wait, polling and final readiness; run both modes and compare markers.

Note: No live BDRIS integration test was possible in this environment. A persistent missing-field error may indicate different HTML labels or BDRIS returning partial data rather than timing.
