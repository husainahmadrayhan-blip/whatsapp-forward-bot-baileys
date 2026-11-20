# V156 Final Recheck

- Rechecked V153/V154/V155 merged features in the actual final source.
- Fixed hard 72-hour DOB retention ceiling.
- Stored expiresAt can no longer extend automatic matching beyond createdAt/updatedAt + 72 hours.
- Format save is capped to 72 hours.
- DB load, automatic Office DOB matching, and legacy manual live-map candidate lookup all enforce the ceiling.
- Manual pending destinationSnapshots remain intentionally independent of automatic DOB matching.
- V155 same-customer DOB duplicate delivery collapse retained.
- V154 dynamic office registry and pending destination snapshot retained.
- V153 submitted-application reaction handoff retained.
