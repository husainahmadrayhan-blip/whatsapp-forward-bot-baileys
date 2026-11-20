# V308 Foreign Country Review Fix
- In birthplace-district-required state, a foreign country name (e.g. ইটালি / ইতালি / Italy) is accepted via bundled BDRIS country ID list.
- A foreign-country address candidate is created with country=5876 for Italy, and empty Bangladesh-only district/upazila/union/ward fields. User must verify and complete remaining address in Public Review.
- Existing 64-district fallback remains first and unchanged; V307 office preset and country list preserved.
- Do not overwrite your existing runtime-overrides.json, office binding files or databases during installation.
- Syntax and helper lookup tested. Live BDRIS cascade not verified.
