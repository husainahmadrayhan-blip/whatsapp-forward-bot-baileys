# V283 Permanent Address mapping fix

- Nextsoft: reads explicitly returned permanent-address aliases and nested address objects in Bangla/English.
- PDF form: falls back from addrBn/addrEn to permanentAddressBn/permanentAddressEn, then verified labeled rows.
- No office address used as permanent address; no translation or guessed address.
- Other bot flows unchanged.
- If Nextsoft returns no permanent address, the field remains empty pending actual verified data.
