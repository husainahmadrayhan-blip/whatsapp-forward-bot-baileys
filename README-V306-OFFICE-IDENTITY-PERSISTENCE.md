# V306 — Office identity / settings persistence

- Base: V305; V304 document queue change NOT included.
- Apply runtime-overrides.json on process startup before handling messages.
- Atomic saves of Control Center settings (temp file + rename).
- Office edit retains existing WhatsApp IDs and extra office configuration.
- Office identity checks include Baileys alternate remote/participant JIDs and author; recognized office LIDs are persisted in office-lid-bindings.json.
- Known office images remain in Office return handler; office ordinary text is ignored unless slash command.
- Existing bot-self guard unchanged.
- NOTICE_RECIPIENTS and other settings saved through All Settings persist in runtime-overrides.json.

**Important:** New unknown @lid without phone/alternate/verified binding cannot safely be identified as Office. Bind its WhatsApp ID in Control Center. Do not guess or classify all unknown LIDs as Office.

**Upgrade:** Preserve runtime-overrides.json, office-lid-bindings.json, and application/customer databases from your running installation. Replacing the entire folder without copying runtime files will erase local configuration. Back up before updating.

**Tests:** Static syntax and ZIP integrity only. Live Baileys session untested.
