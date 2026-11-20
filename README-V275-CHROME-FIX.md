# V275 – Nextsoft Chrome Detection Fix

- Make Server now searches Google Chrome in Program Files, Program Files (x86), LocalAppData and PATH, followed by Microsoft Edge and Puppeteer browser.
- Optional override: set NEXTSOFT_CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe before launching RUN-ALL-WINDOWS.bat.
- Dedicated persistent Chrome profile and existing encrypted saved credentials remain unchanged.
- On startup, saved credentials trigger an automatic login attempt; the existing refresh interval remains 105 minutes.
- Existing BDRIS fallback is preserved.
- Real Nextsoft login and PDF flow were NOT live-tested. Authentication form changes, 2FA, or server-side expiry may require manual action.
- Never send credentials/cookies to anyone; keep the local settings page private.
