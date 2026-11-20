# Office PDF/Image Matching Fix

## Problems fixed

1. Scanned/image PDFs were OCR'd from **page 1 only**. If the customer name/date was on another page, matching failed.
2. `pdftotext` output was treated as successful whenever it was non-empty, even when it contained only PDF noise/headers. The bot now falls back to OCR when useful identity fields are missing.
3. Scanned PDFs are now rendered page-by-page, up to a configurable maximum, at a higher default DPI.
4. Image/PDF OCR now tries multiple Tesseract page segmentation modes and falls back to `eng` if the configured `eng+ben` language pack is unavailable.
5. When an Office message/caption contains the exact Application Number, that number is now the primary customer-owner key. OCR DOB/name are used as additional verification when they are actually readable, rather than blocking delivery just because OCR failed.
6. Office certificate delivery continues to send the original Office media to the matched customer's chat with the existing completion caption.

## New configuration

- `PDF_OCR_DPI: 250`
- `PDF_OCR_MAX_PAGES: 6`

## Resulting Office flow

`Office image/PDF -> download -> text extraction/OCR -> Application Number fallback OR DOB+name matching -> matched customer -> original media delivered`

The existing customer-to-Office document flow is preserved.
