# V198 Make old position + permanent export fix

- Existing Make Server PDF image placement UI is preserved.
- Existing “পজিশন সেভ করুন” now persists the exact image ID position to `data/pdf-images/library.json`.
- Old placement defaults preserved: x=105, y=247, zoom=100, width=24, height=10.
- `/make` receives the saved position from `/api/bot/pdf-image-match`.
- Existing “Prepare for GitHub” button now works through `/api/pdf-images/export` and downloads `MAKE-Permanent-Office-Images.zip`.
- `/api/pdf-images/export.zip` remains available.
- Backup ZIP contains `pdf-images/library.json` plus all uploaded image binaries.
- Replace image preserves its image record/position. Permanent-slot delete removes binary only, retaining position.
- Restored the original Make Server HTML/admin assets that were missing from the prior package.
