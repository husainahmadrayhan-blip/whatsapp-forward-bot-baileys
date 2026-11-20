# V301 — Office Reaction & Preview CMD Diagnostics

This is a diagnostic build, not a verified live fix.

## Reaction test
1. Start RUN-LOCAL-WINDOWS.bat, submit a test application and react to its final success message.
2. Copy CMD lines prefixed `[V301 OFFICE REGISTRY]`, `[V301 OFFICE REQUEST]`, `[V301 OFFICE MATCH STAGES]`, `[REACTION OFFICE RESOLVE]`, `[REACTION OFFICE PENDING RETRY]`.
3. Phone numbers are logged only by last four digits. Do not publish OTPs or API keys.

## Final screenshot test
1. Run one application until preview screenshot.
2. Copy `[V301 PREVIEW SOURCE]`, `[V301 PREVIEW DOM]`, `[V301 PREVIEW NAME FILL]`, `[V301 PREVIEW RAW IMAGE]` lines.
3. If `[V301 PREVIEW RAW IMAGE]` appears, extension supplied only an image and the HTML field filler did not run. A separate image/extension capture fix will be required.

## Safety
Do not assume an office match if multiple numbers or none match. The code deliberately does not forward to a guessed recipient. Back up session, office registry and accounting before replacing the bot.
