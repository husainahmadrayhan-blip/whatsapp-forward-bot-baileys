# Final OCR Fix

- Rejects OggS/audio bytes before Tesseract instead of treating them as JPG.
- Falls back to English OCR when ben.traineddata is missing.
- Preserves persistent pending/retry flow for real image/PDF files.
- Coerces pending OCR names to strings to prevent type errors during retry matching.
- Existing 1/6 document flow and poll logic preserved.
