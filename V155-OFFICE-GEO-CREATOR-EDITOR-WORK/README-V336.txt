V336 - Save parsed V153 formats to the Office-return database. Includes V334 pair-group routing and V335 Groq diagnostics.

BACK UP existing folder, stop bot, extract this code update over existing folder, restart. Existing runtime data, keys, Office settings and WhatsApp sessions are excluded and must be retained.

Root cause: an active V153 application session claims incoming format messages before the native Format handler. Previous group authorization fixes did not add a database callback to the V153 parsed-format path.
Fix: a dedicated V153-to-main Format registrar writes a Format record after successful parsing, using applicant DOB and exact original chat/group JID. It uses the existing persistent merged/backup Office-match database. It does not submit a BDRIS application, forward a Format to an Office or create a native document session. Confirmation is sent only after persistence succeeds: Format and DOB saved. Same parsed format within the session is idempotent. Missing applicant DOB and storage failure produce an explicit failure notice; parent DOB is never used.

On startup, recent <=3-day authorized V153 sessions that still retain raw Format and parsed applicant DOB are checked for missing mappings. Group membership is verified using the same pair-group policy. Cancelled/failed/error sessions are skipped. Records with no surviving data cannot be reconstructed. Original session time is retained for recovery.

Validation: production Format registrar and V153 callback tested together against an isolated real JSON database, including the group ID from the user's log, disk reload, dedup, missing applicant DOB, disk failure and startup recovery. 13 existing root routing/provider suites passed; modified JavaScript syntax checks passed. No live user WhatsApp or Windows test was performed.

Expected console log: OFFICE FORMAT MATCH SAVED followed by V336 V153 FORMAT MAPPING SAVED.
