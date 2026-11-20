# V254 tests
- PASS: node --check admin_server.js and V153-Engine/src/index.js
- PASS: v254_group_collage_test.js static regression checks
- Not run: live WhatsApp group, real quoted-media download, actual React/Gemini parse, Chrome BDRIS submission.
- Group IDs are managed in Bot Control Center > Settings. Only fromMe=true messages in configured groups are accepted by V153. Existing sessions use per-group JID.
- For safety, this is a testable build, not a live-verified final release.
