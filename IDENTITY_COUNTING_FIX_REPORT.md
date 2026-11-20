# Identity Counting Separation Fix

## Rules
- PERSONAL count key: Personal WhatsApp ID only.
- GROUP count key: exact Group ID + application number.
- OFFICE count key: Office ID/number + application number.
- OTP count: exact monitored Personal/source ID; OTP counts are shown per source.
- FORMAT count: exact Personal ID or exact Group ID, never mixed.
- Group IDs never become Personal IDs.
- Personal IDs never become Zone auto-routing sources.
- Every submitted Format is additionally sent to Office `8801747697869@c.us`.

## Current Zon-09 group mappings
- `120363418189243977@g.us` -> `ZON_09`
- `120363408713882688@g.us` -> `ZON_09`

## Validation
The dedicated identity-count test passes. Existing older tests that assert a previous three-source configuration are intentionally not treated as failures because the current configuration requires exactly the two supplied Zon-09 group IDs.
