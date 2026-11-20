# Gemini Birthplace Address Delivery Fix
Date: 2026-11-02

## Required behavior
- The original birthplace address parsed from the Gemini/React application JSON is captured by the Bot before any office routing or BDRIS Geo selection can replace the form payload.
- The Bot retains a separate `geminiBirthPlaceSnapshot` for the active application session.
- After BDRIS confirms successful Submit, the Bot sends exactly two address lines: Bengali and English, assembled from the saved Gemini birthplace components.
- The Chrome Extension no longer extracts, stores, or returns address text from BDRIS DOM/Geo selections after Submit.
- The Bot does not fall back to Extension results, BDRIS Geo Data, or submit-page address text. If the Gemini birthplace is missing, the Bot explicitly reports that the AI birthplace address is unavailable.
- The same Bot-side delivery function is used by both the Extension bridge and direct Puppeteer submit paths.

## Preserved behavior
- Extension still fills the BDRIS form using its existing Geo cascade and stabilizes the selected location IDs.
- OTP handling, Submit detection, application number extraction, screenshot capture, profile/session isolation, and office routing remain unchanged.
- Zone-01/Zone-07 text-only office routing and document blocking remain unchanged.

## Validation
- `node --check V153-Engine/src/index.js`
- `node --check V153-Engine/AI-Extension/content.js`
- `node --check V153-Engine/AI-Extension/background.js`
- `node gemini_birthplace_delivery_test.js`
- `node v336-v153-format-test.js`
- `node reaction_office_document_block_test.js`
- `node office_document_block_test.js`
- `node auto_office_routing_test.js`
- `node v333-routing-test.js`

`multi_source_flow_test.js` was also attempted but fails on its pre-existing fixture assertion because `config.js` does not contain required source `120363429732077636@g.us`; this is unrelated to the birthplace delivery changes.

Live WhatsApp and live BDRIS Submit delivery were not available for testing in this environment.
