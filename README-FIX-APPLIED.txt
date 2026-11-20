FIX APPLIED

1. Tesseract OCR is now auto-detected instead of relying only on PATH.
   Windows checks the normal Tesseract-OCR locations and TESSERACT_PATH.

2. PDF text extraction/rendering now auto-detects Poppler executables and
   supports PDFTOTEXT_PATH / PDFTOPPM_PATH environment variables.

3. Incoming WhatsApp LID office chats are resolved through WhatsApp contact
   information before office image matching.

4. Office matching uses the full normalized DOB (YYYY-MM-DD). If multiple
   customers have the same DOB, OCR name similarity is used and ambiguous
   matches are not auto-delivered.

5. Pending Office Image/PDF records remain persistent and retry every 60s.
   OCR failures no longer make the file disappear.

Existing 1/6 document flow and Notice Poll system are otherwise preserved.
