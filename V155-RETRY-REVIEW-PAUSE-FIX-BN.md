# V155 Retry Review Pause Fix

## Behaviour
- `/retry` now creates the React Review from the verified JSON only; it does not request or send a BDRIS page screenshot.
- The old Playwright application page/context is closed immediately after the review token is created.
- The old application row is marked cancelled and its Playwright profile lease is released; the user's saved profile assignment is retained.
- The workflow remains in `retry-await-choice` until the React Review is approved.
- If approved JSON differs from the original user data, the application restarts from the beginning with the edited JSON and cached documents.
- If approved JSON is unchanged, the application restarts from the beginning with the original JSON and cached documents.
- Internal Bot metadata is ignored when comparing the original and reviewed JSON.

## Validation
- `node --check V153-Engine/src/index.js`
- `node V153-Engine/src/retry-review-regression.test.js`
- `npm run test:v155` in `V153-Engine`

All checks passed in the build environment. A live Windows/WhatsApp/BDRIS run remains necessary for end-to-end confirmation.
