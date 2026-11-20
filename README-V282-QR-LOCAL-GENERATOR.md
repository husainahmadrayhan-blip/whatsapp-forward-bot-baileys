# V282 – Existing QR generator reused

- The original `qr_generator.py` now runs first for `/api/qr`, using Python `qrcode`.
- If Python/qrcode is unavailable, the prior QR image service remains as fallback.
- Both BDRIS and Nextsoft PDF generation call the same QR endpoint.
- An authentic record-specific verification URL is still required; this release does **not** invent a BDRIS verification link or encode unverified details as an official certificate QR.
- If Nextsoft returns no record-specific QR URL, PDF QR remains absent. To enable local QR generation on Windows, install `pip install qrcode[pil]` if necessary.
- Live verification was not performed.
