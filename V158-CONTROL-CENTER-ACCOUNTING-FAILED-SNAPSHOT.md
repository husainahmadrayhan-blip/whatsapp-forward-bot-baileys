# V158 fixes
- Accepted Format sender automatically creates/persists a WhatsApp Customer card.
- Dashboard WhatsApp Customer card has a direct `নাম / রেট সেভ` edit action.
- Format/Application/Document work events are timestamped for exact Bangladesh 11:50 -> 11:50 accounting.
- 11:50 report sends customer Format/Application/Document counts and configured rates/total.
- Format documents increment Customer document accounting.
- If Office DOB match exists but WhatsApp media delivery fails, the pending image stores immutable destination snapshots immediately.
- Manual `সরাসরি পাঠান` prefers that saved snapshot and does not require the live 3-day mapping.
- Existing DOB ownership matching, 72-hour retention, dedupe and Office routing were not changed.
