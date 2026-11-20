# V164 FINAL — Persistent mapping manual recovery

- Customer Application Number + DOB mapping saved at Office routing remains the authoritative 3-day ownership map.
- Control Center manual failed-image candidate lookup refreshes the persistent office-match database from disk before matching.
- Restart/in-memory-map loss no longer makes a still-valid persisted mapping disappear from manual recovery.
- Exact full DOB matching and hard 72-hour expiry are preserved.
- Failed-image destination snapshot remains a secondary immutable recovery source.
- Same DOB can return multiple candidates for manual selection; no unsafe automatic choice.
