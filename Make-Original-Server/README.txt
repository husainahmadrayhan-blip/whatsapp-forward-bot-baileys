BDRIS Office Image + Invisible Character Fix

Files:
- index.js   Bot server file. Replace the bot's index/server file with this file.
- content.js Chrome extension content script. Replace only the matching content.js.

Changes:
1. Removes soft-hyphen, zero-width, BOM and bidi-control characters from eVerify/extension data.
2. PDF/image matching uses only the official eVerify Registration Office value.
3. Exact office-name match is preferred. Zone name is used only as a fallback.
4. User address (district/upazila/birthPlace text) is never used to choose the office image.

Bot image-match request:
GET /api/bot/pdf-image-match?registeredOffice=<official eVerify Registration Office>

The bot must pass the eVerify field named Registration Office as registeredOffice.
Do not pass birthPlace, district, upazila, or user-entered address in this parameter.

Validation:
- node --check index.js
- node --check content.js
