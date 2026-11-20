# V155 Preview Name Mapping Integration Fix

## Changes
- Updated `V153-Engine/src/preview-name-fill.js` to use the shared `screenshot/verified-name-resolver.js`.
- Removed the legacy `person.nameBn` / `person.nameEn` full-name split fallback.
- Preserved the old DOM label identification and detached-HTML insertion logic only for detached preview HTML.
- Added field-wise `emptyJson`, `invalidJson`, `missing`, and `valid` reporting.
- Added `V153-Engine/src/preview-name-fill.test.js` covering exact four-field mapping, Unicode cleanup, English case preservation, and refusal to use full-name aliases.
- Added the new test to root and V153 Engine V155 test scripts.
- Kept the V155 screenshot image overlay pipeline and its per-session serialization unchanged.

## Verification
- `npm run test:v155` in `V153-Engine`: PASS.
- `npm run test:v154` in `V153-Engine`: PASS.
- Root `npm run test:v155`: PASS.
- Targeted Node syntax checks: PASS.
- Full ZIP JavaScript syntax scan: one pre-existing failure remains at `V153-Engine/react-parser/testimonial_parser_source.js` due to duplicate declaration of `isEnglishName`; this file was not modified.
- Root `npm test`: BLOCKED because the environment has no installed `pino` package (`MODULE_NOT_FOUND`).
- Live BDRIS, OTP, Upload, and Submit were not tested.
- No verified BDRIS screenshot name coordinates were present in the supplied project. The existing `BDRIS_SCREENSHOT_NAME_COORDINATES` configuration remains required; no coordinates were guessed. The overlay unit test uses synthetic test coordinates only.

## Files changed
- `V153-Engine/src/preview-name-fill.js`
- `V153-Engine/src/preview-name-fill.test.js` (new)
- `V153-Engine/package.json`
- `package.json`
- `V155-PREVIEW-NAME-MAPPING-INTEGRATION-REPORT.md` (new)
