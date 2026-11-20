# V250 targeted extension fixes

Implemented:
- For 2026 BDRIS document options, upload index 1 (address evidence) can use option 21, index 2 (birth/medical evidence) option 20, while retaining older 41/31 and 40/30 choices. Selection is based on actual dropdown options.
- Parent verification checks now recognize 180-day and child-order messages as failures, and stage reporting includes the native BDRIS error plus context where present.
- Save actual BDRIS form's Bengali/English address values after cascade, use as fallback if the final result page omits address labels. No reconstruction from unverified input JSON.
- OTP Keeper creation retries once on failure, cleaning up the failed clone.

Not implemented / needs a separate integration pass:
- Interactive WhatsApp child-order prompt (1–11) and resume in the same BDRIS tab. Current legacy automatic child-order recovery remains and should not be relied on to choose a factually correct child order.
- Full live BDRIS / WhatsApp end-to-end test; only JavaScript syntax validation performed.

Note: A document type option's presence does not prove that a particular uploaded file satisfies BDRIS evidence requirements. Users must supply the corresponding real document.
