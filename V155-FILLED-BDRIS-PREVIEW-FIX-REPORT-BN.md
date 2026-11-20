# V155 Filled BDRIS Preview Screenshot Fix Report

## User-visible issue
The bot was sending a BDRIS Preview screenshot with the four applicant-name values blank. The supplied filled reference screenshot uses a wide desktop layout (1779 x 1601), while the bot's blank screenshot used a narrower layout (1380 x 1754). The narrower viewport causes the identity panel to reflow, so fixed coordinates from the filled reference cannot be reused at that width.

## Changes made
1. Added `src/screenshot/preview-screenshot-layout.js`.
   - Uses a built-in desktop reference layout at 1779 CSS pixels wide.
   - Uses the four explicit verified JSON fields only: `firstNameBn`, `lastNameBn`, `firstNameEn`, `lastNameEn`.
   - Keeps `BDRIS_SCREENSHOT_NAME_COORDINATES` as an optional override, rather than a mandatory setting.
2. Updated `src/playwright-browser-manager.js`.
   - Temporarily switches the Preview page to the reference desktop width before taking the full-page original screenshot.
   - Restores the prior viewport immediately after capture so the OTP interaction page keeps its original viewport.
   - Applies the four verified names to the original screenshot using the existing SVG overlay and preserves the original screenshot separately.
3. Added `preview-screenshot-layout.test.js` and included it in V155 checks/tests.

## Built-in reference positions
- `firstBn`: x=678, y=355
- `lastBn`: x=1242, y=355
- `firstEn`: x=678, y=390
- `lastEn`: x=1242, y=390

These positions are calibrated against the user-supplied filled reference screenshot at 1779px width. They are not inferred from the narrower blank screenshot.

## Verification
- ZIP integrity: PASS
- `npm run test:v155` in `V153-Engine`: PASS
- `npm run test:v154` in `V153-Engine`: PASS
- `node --check src/playwright-browser-manager.js`: PASS
- `node src/screenshot/preview-screenshot-layout.test.js`: PASS

## Not tested
A live BDRIS Preview session, live browser rendering, OTP delivery, and final application submission were not run in this offline package verification. The coordinates are calibrated from the supplied reference image and should be confirmed against one live Preview screenshot after deployment.
