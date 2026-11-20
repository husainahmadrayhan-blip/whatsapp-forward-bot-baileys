V241 OFFICE DOB MAPPING RESTART-SAFETY

- Keeps the existing 3-day DOB mapping on disk at OFFICE_MATCH_DB_FILE (default: office-match-applications.json).
- Logs the actual database path and record count at startup.
- Reloads the persisted mapping before every Office image match.
- Saves with a temporary file + atomic rename; keeps .bak copy of last valid primary.
- Falls back to backup when primary JSON is unreadable.
- New native application mappings explicitly expire 3 days after creation.
- Existing auth data, React parser, Make server, and V153 engine are unchanged.

IMPORTANT: Keep office-match-applications.json and .bak when extracting updates.
Do not delete the original database when upgrading. If the database was already
lost and no backup exists, older mappings cannot be reconstructed from this patch.
