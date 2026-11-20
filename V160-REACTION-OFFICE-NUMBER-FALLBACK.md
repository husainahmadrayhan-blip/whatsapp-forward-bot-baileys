# V160 Reaction Office Number Fallback

- Reaction handoff still resolves the selected Office only.
- Dashboard/live Office number has first priority.
- If that exact Office ID has an empty live number, the bot uses the immutable built-in configured number for that same Office ID.
- It never borrows another Office's number.
- Newly-created Dashboard offices with no configured number still fail safely and must be assigned a number.
- Existing DOB/Format/Document/Ward/accounting behavior is unchanged.
