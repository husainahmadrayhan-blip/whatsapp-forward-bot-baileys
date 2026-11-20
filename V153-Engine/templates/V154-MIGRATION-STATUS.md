# V154 Playwright Migration

## Runtime architecture
- React JSON is passed to the local V153 Node process.
- `src/playwright-browser-manager.js` owns the BDRIS browser.
- Every application receives a separate Playwright `BrowserContext` and `Page`.
- A detached Playwright Browser Host owns those contexts independently from the WhatsApp Bot process. Restarting only the Bot disconnects its client connection but does not close the Browser Host or BDRIS tabs.
- On Bot startup, saved Application IDs are matched against the live page's `sessionStorage` and `window.name` markers, then the Bot reconnects to the exact existing context/page.
- Each recovered page gets a fresh process-specific bridge binding; existing BDRIS page listeners remain active and route events to the new Bot process.
- OTP recovery checks the live BDRIS result before doing anything. A previously clicked Submit is only polled; the Bot will not click Submit twice when the result is uncertain.
- The existing BDRIS page-side fill workflow is injected as a Playwright page bridge. It communicates through `window.__v154BridgeSend` and `window.__v154RegisterListener`; it has no `chrome.runtime` or Extension API dependency.
- Fill continuation after the BDRIS office-selection navigation is handled by Playwright.
- Document upload, upload confirmation, Preview navigation, OTP, submit-result polling, screenshot capture, and session cleanup are routed through Playwright.
- Final screenshots are saved under `V153-Engine/screenshots/`, returned to the Bot as data URLs, and made available in the approved React Review page through a token-protected status/screenshot proxy. The React page polls status every 3 seconds and downloads a new screenshot only when its file timestamp changes.
- The local API has no `/extension` WebSocket, `/next-command`, or Extension profile polling routes.

## Removed runtime
- `AI-Extension/` is excluded from this release.
- Extension background/service-worker command transport is removed.
- Chrome Extension profile leases are replaced by local Playwright session slots.

## Install
From this folder run `INSTALL-V154-PLAYWRIGHT.bat`, or run the root `RUN-ALL-WINDOWS.bat`.
The installer uses `npm ci` and `npx playwright install chromium`. `PLAYWRIGHT_CHROME_PATH` or `CHROME_PATH` may point to an installed Chrome/Edge executable.

## Configuration
- `PLAYWRIGHT_MAX_SESSIONS=8` sets the maximum simultaneous BrowserContexts (1-30).
- `PLAYWRIGHT_HEADLESS=false` shows the browser window; set `true` for headless operation.
- `PLAYWRIGHT_CHROME_PATH` optionally selects a specific Chrome/Edge executable.
- `BRIDGE_PORT=8791` remains the fixed local Playwright Bot API port.

## Validation status
- JavaScript syntax checks: run by `npm run check:v154`.
- Session recovery regression checks: run by `npm run test:v154`; they verify detached host/reconnect wiring, session markers, startup recovery ordering, and duplicate-submit protection.
- ZIP integrity and source-level checks are performed before release.
- React JSX and Python proxy syntax checks pass. A Vite production build could not be run in this offline build environment because npm registry dependencies were unavailable; the Windows startup script installs dependencies and rebuilds React before launch. A real BDRIS application, live OTP delivery, live document upload, and successful final submission cannot be certified here. Test with an authorized application and a real operator before production use.
- CAPTCHA and BDRIS security checks are not bypassed. OTP and final submission remain operator-controlled.
