V207
- Fixes the /make PDF regression: "Node has 0 width".
- Barcode SVG gets an explicit measurable 720x90 box before JsBarcode runs in headless Chromium.
- Barcode rendering failure is now non-fatal and cannot abort the whole /make PDF flow.
- Existing Make verification/CAPTCHA/address/office-image logic is otherwise preserved.
- Adaptive DOB OCR cross-check is intentionally kept for the next isolated patch; this build fixes the PDF blocker first as requested.
