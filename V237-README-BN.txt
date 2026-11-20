V237 /make CAPTCHA: PaddleOCR first, Gemini Vision fallback on incomplete/unparseable expression. Tesseract removed from CAPTCHA path.
Existing key: V153-Engine/react-parser/gemini-key.local reused and migrated to %APPDATA%\BDRIS-Bot\make-gemini-settings.json on first fallback.
Optional new key: run SET-MAKE-GEMINI-KEY-ONCE.ps1 in PowerShell once, then restart bot.
Gemini model: gemini-3.5-flash-lite by default, configurable via MAKE_GEMINI_MODEL or saved settings model.
No Gemini key printed in logs. Never upload API key to public repositories. Do not expose AppData settings file publicly.
IMPORTANT: OCR output can still be wrong even if mathematically valid. Manual CAPTCHA is retained when both OCR methods fail.
Windows runtime test not yet performed.
