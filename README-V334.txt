V334 - Customer pair groups and Office personal chats

Back up your existing bot folder, stop the bot, extract this code update over the existing folder, then restart. Existing runtime data, API keys and WhatsApp sessions are not included or overwritten.

Existing configured auto-routing groups retain their existing Office defaults.
New groups are recognized as Customer groups when WhatsApp metadata confirms exactly two participants including the bot. An Office number being the other participant does not make the group an Office chat. New verified group IDs persist in customer-pair-groups.json. Group mapping records use the exact group JID, not the participant phone/LID. Application number and DOB registration uses the existing persistent Office-match database. New groups do not automatically inherit Zon-09; the existing explicit Office/command selection still applies.
Office PERSONAL chats retain Office image matching, ignore ordinary text, and retain supported slash commands.
Unknown or unavailable group metadata does not authorize an unverified group. Previously verified membership is retained during temporary metadata failure.
Recent completed reaction records are rechecked under policy 334 without resending documents. Records which never existed cannot be reconstructed.

Validation: 13 local test suites passed, including actual mapping persistence/reload for a newly verified pair group, self exclusion, Office identity routing, existing two configured groups, reaction repair, admin persistence, document limits and AI provider regressions. JavaScript syntax checks passed. No live WhatsApp/Windows test was performed.

V333 Public Reaction Review API Selection Update (2026-11-02)
- Reaction Public Review URL now opens the existing React Parser UI. Its layout, CSS, form fields, Geo controls, JSON editor, and buttons are preserved; no separate redesigned page is used.
- It lists only API providers configured on the Bot PC. The browser never receives API keys.
- The existing UI adds saved-provider selection in Review mode. Parsing is proxied through the local React Parser and uses the locally saved provider key; users do not need to save the key again.
- Generated JSON can be reviewed/edited. Application processing begins only after the user checks consent and approves the verified JSON.
- Parse is restricted to a valid, pending review token. Existing review expiry and approval validation remain active.
- No Extension files were changed.

- RUN-ALL-WINDOWS.bat rebuilds the existing React UI before Bot startup so public links do not serve a stale dist bundle.
