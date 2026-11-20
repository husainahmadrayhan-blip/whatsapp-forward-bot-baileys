# V183 /make quoted intake update
- Existing /make direct flow preserved.
- During active brn_dob step: reply/quote a BRC image and type any Bangla or English letter/word; quoted image is used for OCR, Gemini only fallback.
- During active address step: reply/quote a full-format or BN+EN two-line address and type any Bangla or English letter/word; quoted text is used as the address payload.
- Trigger text is not mixed into OCR/address data.
- CMD on Make Original port 3001 prints: MAKE Gemini Settings -> http://127.0.0.1:3001/make-settings
