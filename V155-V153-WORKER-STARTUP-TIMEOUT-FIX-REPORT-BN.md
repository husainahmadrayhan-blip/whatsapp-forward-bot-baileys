# V155 V153 Isolated Worker Startup Timeout Fix (Bangla)

## Reported error
`V153 attach error: V153 isolated worker ১২০ সেকেন্ডে ready হয়নি`

## Root cause found in source
`v153-engine-worker.js` previously awaited `engine.setOfficeMatchRegistrar(...)` before calling `engine.startEmbedded(...)` and sending the worker `ready` IPC message.

`index.js`'s `setOfficeMatchRegistrar()` installs the registrar immediately, but it can also return a Promise while it rechecks/repairs historical completed Office mappings. That historical maintenance could take longer than the V153 client's 120-second readiness deadline, even though the worker's socket bridge did not need to wait for it.

## Fix
1. Install the Office registrar synchronously.
2. Run historical mapping repair in the background; log success/failure without blocking worker startup.
3. Start the embedded V5.6 socket bridge immediately after registrar installation.
4. Send `ready` only after `engine.startEmbedded(masterTransport)` succeeds.
5. Add startup timing logs and an architecture regression assertion that historical mapping repair is not awaited by the readiness path.

The 120-second timeout remains a guard against a genuinely stuck worker; it was not simply increased.

## Verification
- `npm run test:v155`: PASS
- `npm run test:v154`: PASS
- Worker JavaScript syntax check: PASS (included in `check:v155`)
- ZIP integrity after repack: PASS

## Not tested
No live Windows/server restart or real V5.6 WhatsApp socket attach was performed in this environment. Deploy the ZIP, restart the bot once, and confirm the log:
`[V155 V153 WORKER] attached to V5.6 master socket ... ready in ...ms`

Historical Office mapping repair continues in the background and can log its own failure; it does not block V153 attach readiness.
