V243 FULL MAKE SERVER RESTORE FROM V211

Base: V241 Office DOB persistence Bot.
Replaced: complete Make-Server/ directory from V211 including its HTML, backend, fonts and original office images.
Preserved: V241 root index.js (OCR -> Gemini fallback and CAPTCHA Gemini logic), V153 Engine, other bot modules.
Not packaged: live office-match-applications.json, backups, Gemini settings, wallet.json, auth sessions and .env. KEEP THESE FROM YOUR CURRENT WORKING INSTALLATION.

CAUTION: back up your existing Bot directory. Extract into a NEW folder, then copy your own config and live data, do not delete your existing installation.
No live BDRIS or WhatsApp end-to-end test performed.
