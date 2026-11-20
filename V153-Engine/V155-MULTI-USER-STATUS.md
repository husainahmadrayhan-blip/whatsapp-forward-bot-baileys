# V155 Multi-User Playwright Architecture

## Fixed ports
- React Parser: `62529`
- V153 API: `8791`
- V153 Dashboard: `8792`
- Make Server: `3000`
- Original Make Server: `3001`
- Secure Review Proxy: `10059`

## Process architecture
- **V5.6 Main Bot** remains the single Baileys/WhatsApp login owner.
- **V153 Engine** now runs as a separate Node process (`src/v153-engine-worker.js`). The master Bot passes incoming message/reaction data and socket send/media operations over IPC. Active V153 session ownership is mirrored into a local route cache, so the V5.6 router does not wait for V153 IPC just to classify ordinary messages. No second WhatsApp login is created.
- **V153 Playwright Worker** is a separate child process (`src/playwright-worker.js`) and owns the Browser Manager, request queue, BDRIS Page automation, OTP, document upload, submit polling and screenshot capture. A slow Playwright operation no longer occupies the V5.6 main Bot event loop.
- **Playwright Browser Host** remains a separate detached headless Chromium process.
- **Make Server :3000** and **Make Original Server :3001** are started in their own Node processes/windows by the launcher.
- The React parser remains a separate Python process. The V153 service reuses an already-running compatible parser or starts one if the launcher has not started it.

## Multi-user capacity
- Minimum concurrent Playwright application capacity: **8**.
- Adaptive capacity: **8 to 12** active BrowserContexts, based on available RAM and sampled CPU utilization.
- Additional requests enter a FIFO queue instead of receiving a session-limit error. Default waiting queue: **32** requests.
- Profile reservation IDs are independent from active BrowserContexts; default pool: **48**, allowing waiting users to reserve a place without creating a Chrome profile/window.
- Each application keeps its own BrowserContext, Page, session key, OTP state and document state. A completed/cancelled session releases only its own slot and starts the next queued request.

## Preserved BDRIS workflow
- Existing React JSON and 64-district/address mapping path is unchanged.
- Extension-equivalent homepage entry and office-selection flow are unchanged.
- Responsive document upload viewport, attachment verification and upload diagnostics are unchanged.
- Preview, OTP delivery, OTP screenshot, submit-intent protection, BDRIS result verification and final screenshot paths are unchanged.
- The Bot still uses the one V5.6 master Baileys socket; the V153 child communicates with it over IPC.

## Configuration
- `PLAYWRIGHT_MIN_CONCURRENCY=8` guarantees the baseline admission capacity.
- `PLAYWRIGHT_MAX_SESSIONS=12` is the adaptive upper capacity (hard-capped at 12 active contexts).
- `PLAYWRIGHT_PROFILE_COUNT=48` creates enough logical reservation IDs for active and waiting requests. These are not Chrome user-data profiles.
- `PLAYWRIGHT_MAX_QUEUE=32` sets the FIFO waiting queue length.
- `PLAYWRIGHT_HEADLESS=true` is the expected operating mode.
- `BRIDGE_PORT=8791` and `DASHBOARD_PORT=8792` remain fixed.

## Important limitation
Eight simultaneous BDRIS workflows are supported by the scheduler, but actual throughput depends on the PC's RAM/CPU, network and BDRIS response times. Adaptive scaling never exceeds 12 active contexts by default. When all active slots are occupied, new requests wait in the queue; they are not run in parallel beyond the resource limit.

## Verification
- `node src/playwright-session-queue.test.js` tests eight active slots, FIFO overflow, capacity scale-up and slot release.
- `node src/v155-architecture-regression.test.js` checks process isolation and queue wiring.
- `npm run test:v155` runs the V154 workflow regressions plus the new V155 tests.
- Real Windows WhatsApp, live BDRIS document upload, OTP delivery and final Submit still require testing on the user's PC.
