V185 /make PDF safety fix
- Restores required verified-data gate before PDF generation.
- Normal /make refuses PDF when verified name/father/mother/place-of-birth BN/EN, BRN or DOB are missing.
- Full-format Gemini extraction cannot fall through as raw address.
- Bengali address must contain Bengali script.
- English address must contain Latin script and may not contain Bengali script.
- Gemini address candidates failing BN/EN language separation are rejected.
- Existing /make Original review/edit behavior remains available.
