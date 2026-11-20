V264 – Office reaction and registry improvements

- Persists successful application message ID -> application/session/documents for up to 3 days in bot-state.json.
- Reads the current main bot office registry through BDRIS_OFFICE_REGISTRY_FILE (absolute runtime-overrides.json path), or BDRIS_MAIN_BOT_DIR. No phone numbers invented.
- Logs application reaction registration, matching and unresolved office identifiers.
- Prevents reacting in a different chat from using another chat's application record.
- Retains V263 changes.

IMPORTANT: This ZIP contains V153-Engine, not the user's separately installed Main Bot dashboard. Set BDRIS_OFFICE_REGISTRY_FILE to the real registry JSON path on the Windows machine; a missing registry or ambiguous match will not send documents. Main Bot must attach setOfficeMatchRegistrar() as before. Back up bot-state.json before replacing. Test with a new successful application message. No live WhatsApp/BDRIS test performed.
