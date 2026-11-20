# V228 vs V233: CAPTCHA diagnosis

- **V228:** `tryAutoSolveMakeCaptcha` calls `officeMatcher.analyzeMedia` first. `office_matcher.js` invokes local Tesseract (`tesseract.exe`) with several PSM/language configurations. Only when no arithmetic expression is found does V228 call Gemini Vision. The code proves **order**, not which provider solved an individual historical CAPTCHA; for that check historical logs (`OCR fallback=Gemini` when Gemini returned a usable expression).
- **V233:** `tryAutoSolveMakeCaptcha` uses `makePaddleRead(media,'captcha')` only. It logs `[MAKE CAPTCHA PADDLE TIMING]` and `[MAKE CAPTCHA PADDLE]`.
- **Observed V233:** CAPTCHA OCR takes 197–467 ms on the supplied examples, so a long network wait is not indicated by these OCR timings. Successful `/api/submit-captcha` response appears for two examples. For failures, one error is Windows `charmap` Unicode minus encoding; other errors report missing parent name fields in the verified BDRIS result. These are separate from CAPTCHA OCR.
- **Expression ambiguity:** OCR lines like `55-32-9`, `63-41=2`, `40+3�2` are partially matched by a permissive regex. A match does not prove the full CAPTCHA was read correctly. The screenshot and server-side CAPTCHA rejection would be needed to classify misreads.
- **Testing:** run `DIAGNOSE-MAKE-WINDOWS.bat` from the actual bot directory, then inspect `MAKE-DIAGNOSTIC-RESULT.txt`. Do not send API keys, tokens, BRNs or customer details from that file. It does not call Gemini or submit CAPTCHAs.

## Recommended targeted fixes after collecting diagnostics

1. Set `PYTHONIOENCODING=utf-8` and `PYTHONUTF8=1` for the Make server's Python subprocess, or configure its `sys.stdout` and `sys.stderr` to UTF-8. Find the actual subprocess raising `charmap` before editing.
2. On missing parent fields, save **redacted** stage markers: BDRIS response received, extracted field presence, and whether the values exist in DOM vs API. Do not automatically re-submit a CAPTCHA simply because parent fields are empty.
3. Validate CAPTCHA expression against the **entire** cleaned OCR output, not just the first regex match, and reject ambiguous OCR rather than submit guessed answers.
4. Keep the fast persistent PaddleOCR worker for BRN/DOB.
