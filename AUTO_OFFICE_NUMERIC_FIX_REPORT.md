# Auto Office Numeric Zone Fix

The live failure was caused by the short office value `9` being accepted only when the entire incoming message was exactly `9`. A real Application message can place the Zone on its own line after the application number, name, and DOB.

The production office resolver now accepts a bare numeric Zone on its own line for configured auto-office sources.

Examples:
- `9` / `৯` → `ZON_09`
- `8` / `৮` → `ZON_08`
- `7` / `৭` → `ZON_07`
- `3` / `৩` → `ZON_03`
- `6` / `৬` → `ZON_06`

Digits embedded inside an Application Number or Date are not treated as a Zone because matching is limited to a complete line/value.

Verified real case:
`264177190 / MD FOYSAL / 10/05/2008 / 9` → `অঞ্চল-০৯ / Zon-09`
