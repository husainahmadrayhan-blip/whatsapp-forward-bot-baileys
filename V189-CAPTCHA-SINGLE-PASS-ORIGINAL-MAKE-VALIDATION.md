# V189 CAPTCHA single-pass + original Make validation/session fix

- Restores the original Make-server result acceptance rule: Father/Mother/Place-of-Birth are no longer newly mandatory at the bot layer.
- A successful Auto CAPTCHA result proceeds directly to address instead of falling back to the already-consumed CAPTCHA session.
- If a CAPTCHA submit genuinely returns no usable BDRIS result, the bot re-runs `/api/init-search` and sends a fresh CAPTCHA while keeping the WhatsApp `/make` session alive.
- Manual CAPTCHA unusable-result recovery also creates a fresh server session instead of deleting the `/make` session.
- Existing V188 address/reaction/Gemini/tunnel features are preserved.
- `node --check index.js` passed.
