# V155 Preview Name Mapping + Screenshot Overlay Fix Report

## Implemented
- Added `V153-Engine/src/screenshot/verified-name-resolver.js`.
- Resolver reads only `person.firstNameBn`, `person.lastNameBn`, `person.firstNameEn`, and `person.lastNameEn` and maps them to `firstBn`, `lastBn`, `firstEn`, `lastEn`.
- Added NFC normalization, zero-width cleanup, whitespace normalization, per-field validation, missing/invalid reporting. It never reads or splits `person.nameBn` or `person.nameEn`.
- Added `V153-Engine/src/screenshot/screenshot-name-overlay.js`, which SVG-composites the names with Sharp into a separate PNG. It refuses to overwrite the original and verifies the source SHA-256 and final resolution.
- Integrated the image overlay into `PlaywrightBrowserManager.finalizePreview()`. Each capture has a unique per-session original/final path; application ID, session key, resolved names and paths remain on the application session object.
- Screenshot overlay work is serialized per session while different application sessions can run concurrently.
- Overlay/name validation errors withhold image delivery and are logged; Preview/OTP workflow continues.
- Kept `preview-name-fill.js` detached-preview DOM logic separate from the new image overlay path.

## Coordinate limitation — action required
The supplied V155 ZIP contains no previous `screenshot-name-overlay.js` and no verified BDRIS screenshot pixel-coordinate map. Therefore no coordinate values were guessed. `BDRIS_SCREENSHOT_NAME_COORDINATES` is blank in `V153-Engine/.env.example`. The four verified positions (`firstBn`, `lastBn`, `firstEn`, `lastEn`) must be supplied from the earlier working overlay/coordinate source before a live BDRIS screenshot can be positioned and delivered. Until configured, screenshot image delivery is fail-closed; Preview and OTP/Upload/Submit code paths are not deliberately blocked.

Coordinate object shape expected by the overlay:
- each of `firstBn`, `lastBn`, `firstEn`, `lastEn` has numeric `x`, `y` (SVG text baseline coordinates) and positive `fontSize`;
- optional `fontFamily`, `fontWeight`, `color`, `anchor`, `maxWidth`.

## Tests run
- `node V153-Engine/src/screenshot/verified-name-resolver.test.js` — PASS (exact fields, NFC/zero-width/whitespace, empty/missing/type-invalid fields, no full-name fallback, SVG output, original hash unchanged, resolution unchanged, separate users, per-session serialization).
- `cd V153-Engine && npm run test:v155` — PASS.
- `cd V153-Engine && npm run test:v154` — PASS.
- Root `npm test` — BLOCKED because this extracted environment does not have the root dependency `pino` installed.
- Root all-JavaScript syntax scan — one pre-existing syntax error in `V153-Engine/react-parser/testimonial_parser_source.js` (`isEnglishName` declared twice); this file was not changed by this fix.
- No live BDRIS, OTP delivery, upload or submit was performed.
