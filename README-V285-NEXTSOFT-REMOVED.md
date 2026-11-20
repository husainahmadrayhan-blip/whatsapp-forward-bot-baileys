# V285 — Nextsoft integration removed

- Removed Nextsoft verification call from WhatsApp /make flow.
- Removed Nextsoft six-tab session import, startup refresh, settings/login/verify/status endpoints, and optional lookup during CAPTCHA submission.
- Removed Nextsoft session and settings UI files.
- Verification now starts at the existing BDRIS `/api/init-search` endpoint and follows its original CAPTCHA flow.
- Existing user-provided permanent-address step and PDF flow are preserved.
- Offline syntax/ZIP integrity checks only; no live BDRIS/WhatsApp test.
