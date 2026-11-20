V153 — V138 regression restore

1. Format received -> document intake opens immediately, like V138. Images arriving while parser is running are queued for the same application.
2. Parser-pending guard prevents early documents from being consumed before JSON is ready.
3. Preview same-URL DOM redraw now performs a real WAIT_PREVIEW_READY probe after ~2 seconds instead of potentially waiting ~85-90 seconds before OTP Keeper creation.
4. Incoming WhatsApp message IDs are deduplicated so own-message support does not execute the same event twice.
5. V152/V151 and later features retained.
Extension 3.7.94.
