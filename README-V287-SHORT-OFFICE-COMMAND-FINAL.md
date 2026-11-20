# V287 short office commands — tested

Numeric shortcuts: /১ through /৯, /1 through /9, subject to an actual matching office preset.
Named shortcuts: /মুহাম্মদপুর (alias of configured মোহাম্মদপুর), /মোহাম্মদপুর, and any uniquely matched configured office.
Suffixes: /৩, /' , /' F, /হাইড, /হাইড F, /হাইড M (same V153 parser).
/৩ alone means office 03; /৯/৩ means office 09 with 3 addresses.
No guessed office JID or new office record. Missing/ambiguous offices return the parser error.
Old /আবেদন commands, reactions, documents, Nextsoft-disabled V285 flow unchanged.
Offline parser + syntax + archive integrity tested; live WhatsApp and BDRIS not tested.

Offline tests: 56 configured shortcut/modifier combinations passed. Six cases for office /৪ could not resolve because Zone 04 is not present in the bundled V153 office presets/custom registry; configure office 04 in React before using it.
