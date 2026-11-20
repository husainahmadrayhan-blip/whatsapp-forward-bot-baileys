# V202 /Verified flow

- Reply/quote any BRC image with `/Verified`.
- Uses existing local OCR first; Gemini image extraction only when BRN/DOB are not reliably found.
- Starts the existing live BDRIS eVerify session and existing CAPTCHA OCR/Gemini arithmetic solver.
- For `/Verified`, the Make Server deliberately bypasses the fast local/API verification shortcut so the output is captured from the actual eVerify result page.
- After successful verification, the server captures the live BDRIS result page before closing Chromium and returns it as a PNG screenshot.
- Bot sends that verified online screenshot to WhatsApp with BRN/DOB/Registered Office caption and closes the `/Verified` session.
- `/Verified` does not enter address/PDF generation.
- Existing `/make`, `/mak`, `/make Original`, V200 complete-data protection, V201 address flows, image library/position/export remain unchanged.
