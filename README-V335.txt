V335 Groq setup and diagnostics (includes V334 pair-group/Office routing fixes).

Back up existing folder. Stop the bot, extract over existing bot folder, restart the bot and reopen Local React Parser. Select Groq, save key, press Groq key test. Test now performs models listing + a small real JSON-generation request using the configured Groq model. Test consumes a small request/token allowance.

Fixed endpoints: https://api.groq.com/openai/v1/models and https://api.groq.com/openai/v1/chat/completions. Model is shared with the parser: openai/gpt-oss-20b. Model missing is reported explicitly; no silent success. Python Groq requests include JSON Accept and an application User-Agent.
Failures retain HTTP status, safe provider reason, model-list/JSON-test stage, response Content-Type and available request ID/Retry-After. 401/403/404/429/5xx have actionable hints. API keys and active HTML/script content are removed from diagnostic text. Main Bot Groq gateway also retains safe error reasons rather than status only. External blocks and quotas are not bypassed; no claim that an upstream 403/404 can never occur.

Validation: 17 Python regression tests passed (6 new Groq tests), 13 existing root routing/provider suites passed, and new JS Groq diagnostic suite passed for 401/403/404/429/503, key redaction, HTML removal and exact endpoint. Syntax checks passed. Tests use mock upstream responses; no live user key, Windows PC or WhatsApp test was performed.

Existing keys, runtime databases, Office configuration and WhatsApp sessions are excluded from this CODE UPDATE and must remain in your current bot directory.
