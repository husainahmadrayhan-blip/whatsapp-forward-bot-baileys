# V302 — Zone-10 direction and preview name fields

- Explicit উত্তর / North / Northern / DNCC -> NORTH office only.
- Bare Zon-10 / অঞ্চল-১০ and ward 61 -> SOUTH office only.
- Explicit দক্ষিণ / South / DSCC -> SOUTH office only.
- Screenshot uses existing JSON person.firstNameBn/lastNameBn/firstNameEn/lastNameEn; the Bengali field labels now accept both বাংলায় and বাংলায়.
- Preserves existing populated fields and does not alter the BDRIS application data.
- Check [V302 ZONE10 DIRECTION] and [V301 PREVIEW NAME FILL] logs.
- Live BDRIS/WhatsApp testing not performed.
