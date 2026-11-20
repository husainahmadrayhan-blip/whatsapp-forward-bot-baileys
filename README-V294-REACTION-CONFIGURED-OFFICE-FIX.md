# V294 Reaction → Configured Office Forwarding

- Master Baileys transport now reattaches the V153 reaction handler on every socket creation/reconnect, instead of leaving it on the original socket.
- V153 embedded mode no longer adds a second reaction listener to the first socket.
- Office resolver prioritizes the live main-bot office registry over stale JSON/preset duplicates; ambiguous office numbers are still blocked.
- Keeps V293 pending retries, per-document message tracking, office-return mapping and existing accounting.
- Diagnostic log: `[V294 REACTION EVENT]`, `[REACTION APPLICATION MATCH]`, `[REACTION OFFICE RESOLVE]`, `[REACTION OFFICE HANDOFF]` or `[REACTION OFFICE PENDING RETRY]`.
- Live WhatsApp/BDRIS submission was not tested; perform a real application/reaction test after backing up sessions and accounting.
