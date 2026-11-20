# V272 Full Bot — Nextsoft27 /make Integration

Merged: V256 complete Bot, V267 React Engine, V261 district fix, V270 existing dashboard cards, V271 office LID routing, Make Session Isolation, Nextsoft27 Session API.

## Install
1. Backup your existing Bot directory, especially all data/, account ledgers, office mappings, sessions and .env. This ZIP intentionally does not include private credentials or WhatsApp auth.
2. Extract as a new directory and restore your local data/config/auth from your own backup after reviewing differences.
3. Install dependencies as required by existing RUN-LOCAL-WINDOWS.bat or project setup. Start the main Bot and Make-Server normally.
4. Start Nextsoft login by POST http://127.0.0.1:3000/api/nextsoft/login-start on the SAME Windows PC. Sign in manually to your own authorized Nextsoft27 account in the opened Chrome. Do not share cookies or HAR with tokens.
5. /make now attempts Nextsoft before BDRIS CAPTCHA for normal/verified modes. It falls back to original BDRIS on any error/incomplete response. Disable via MAKE_NEXTSOFT_ENABLED=0.
6. Nextsoft browser profile persists in Make-Server/.private/nextsoft-chrome. Cookies are server-controlled and cannot be forced to remain valid for 24 hours. If login expires, log in again. This patch does not automatically enter your credentials.

## Important caveats
- This is a static code merge; Node syntax checks passed. Real Windows WhatsApp, Nextsoft, BDRIS and PDF flow NOT live tested.
- Changes in versions beyond provided V271 are not included.
- Never overwrite your running Bot without backup and regression test.
- Nextsoft provider authorization and privacy/data access requirements remain applicable.
