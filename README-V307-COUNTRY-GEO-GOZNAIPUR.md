# V307 Country Geo + Goznaipur preset

- Imported 178 BDRIS country dropdown entries from supplied HTML (preserving their IDs, Bengali and English labels).
- Data in `V153-Engine/react-parser/BDRIS_COUNTRIES.json` and both BDRIS geo JSON snapshots (`countries` key).
- Offline parser `address_geo.py` recognizes country when supplied as `দেশ: ...`, `Country: ...`, or as a standalone country name. It saves the BDRIS country option ID, never a guessed numeric ID. If absent, original Bangladesh default `1` remains.
- Added React reaction office address preset: গজনাইপুর / নবীগঞ্জ / হবিগঞ্জ. Country 1; Sylhet / Habiganj / Nabiganj / Goznaipur union; Ward 04; Deopara-3310; Goznaipur.
- This is an *address preset*, not an Office WhatsApp number. No office number was supplied, so the Bot office sender registry is not modified.
- Existing 64 district tree, office registry, and prior features are preserved.
- BDRIS foreign address cascade can differ from Bangladesh's district/upazila fields. Actual site selection requires testing against the live form.
