# /make concurrent session safety patch

Source baseline: V256-MAKE-VERIFIED-NAME-TRAILING-ONLY.zip, `Make-Server/index.js`.

Confirmed code defects addressed:
- `submit-captcha` previously closed the **shared Chromium browser** on any error, detaching other live sessions. Now only the failing session page is closed.
- Two overlapping `submit-captcha` requests for the same session could race. Now the second receives HTTP 409 without disturbing the first.
- The 3-minute cleanup timer could close a page during a long verification. Now it does not close active submissions.
- Frame detach during selector search is reported explicitly rather than silently reported as a missing field.

BDRIS result incomplete: the existing strict complete-data guard remains. This patch prevents cross-session browser shutdown, a potential cause of blank result pages. It **does not guarantee** BDRIS will return all fields. No fabricated parent/name data is used.

Installation: Back up current `Make-Server/index.js`; compare this file against your current version before replacing (this is based on V256). Restart Make Server and Bot. Do not overwrite a newer customized index.js without merging changes.

Validation: `node --check` passed. No live BDRIS/WhatsApp integration test performed.
