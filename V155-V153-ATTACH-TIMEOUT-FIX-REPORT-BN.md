# V155 V153 Attach Timeout - Second Root Cause Fix (Bangla)

## Reported log
`V153 attach error: V153 isolated worker ১২০ সেকেন্ডে ready হয়নি`
followed by
`[V155 V153 CLIENT] V153 isolated process stopped (code=null, signal=SIGTERM)`

## Second root cause found
The previous fix removed the historical Office mapping repair from the readiness critical path, but `engine.startEmbedded()` still awaited `abandonPersistedPlaywrightSessions()` before attaching the master WhatsApp socket bridge. That cleanup calls Playwright/CDP host discovery and may close contexts or stop an old browser host; those operations can stall. The V153 client then reaches its 120-second guard and kills the child with SIGTERM, which explains the second log line.

## Change
- Attach the embedded V153 message handler to the V5.6 master socket first.
- Enable route-state publishing.
- Report worker READY after the socket bridge attach succeeds.
- Run stale Playwright session cleanup asynchronously after attach, so browser cleanup cannot hold IPC readiness hostage.
- Keep the previous background Office mapping repair fix.
- Add a regression assertion enforcing socket attach before stale browser cleanup.

## Verification
- ZIP extraction/integrity: PASS
- `npm run test:v155`: PASS
- `npm run test:v154`: PASS
- JavaScript syntax checks: PASS (included in test:v155)

## Deployment note
Replace the existing V155 files with this ZIP and restart only one Bot instance. Confirm the logs show:
`[V155 V153 WORKER] attached to V5.6 master socket ... ready in ...ms`

After READY, stale Playwright cleanup may continue and log its own progress/failure. Live Windows/WhatsApp socket attachment was not available for testing here.
