# V155 Preview/OTP Screenshot Failure Handling Fix

## Root cause
The BDRIS Preview was successfully opened. However, when `BDRIS_SCREENSHOT_NAME_COORDINATES` was not configured, the name-overlay pipeline correctly withheld the final screenshot. The caller (`openPreviewAndSendScreenshot`) then threw an exception for the missing screenshot, and the document workflow incorrectly changed the application to `preview-error`. This coupled screenshot delivery failure to the independent OTP workflow.

## Fix
- Added `V153-Engine/src/screenshot/preview-screenshot-policy.js`.
- Added regression test `V153-Engine/src/screenshot/preview-screenshot-policy.test.js`.
- Updated `V153-Engine/src/index.js` so:
  - A real Preview-open failure still follows the Preview error path.
  - If Preview is open but no safe final screenshot exists, no original screenshot is sent as a fallback.
  - The application proceeds to `awaiting-phone`, registers the OTP session, and prompts for the mobile number.
  - A screenshot warning is sent separately; failure to send that warning does not prevent the OTP prompt.
  - A successfully produced final screenshot is sent as before.
- Added policy checks to V155 package scripts.

## Verification
- Targeted syntax check: PASS.
- V155 regression suite: PASS.
- V154 regression suite: PASS.
- Policy regression covers: Preview opened + screenshot missing => no throw, no unsafe image fallback, OTP-ready result; Preview not opened => still throws.
- Live BDRIS, WhatsApp delivery, OTP API, Upload, and Submit were not tested.

## Remaining screenshot configuration
`BDRIS_SCREENSHOT_NAME_COORDINATES` is still required to render the four names at the verified BDRIS positions. No coordinates were invented. Until the correct coordinates are supplied/configured, the final name-overlay screenshot remains withheld, but the Preview/OTP workflow is no longer blocked by that missing screenshot.
