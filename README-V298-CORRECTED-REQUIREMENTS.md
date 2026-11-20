# V298 – Corrected chat text and birthplace labels

- All WhatsApp status events remain enabled; only text shortened.
- Document counts 1/6, 2/6, etc. still sent separately.
- Public review link and reaction consent messages still sent.
- Birthplace delivery now includes `বাংলা:` and `English:` lines; permanent and present address untouched.
- Original BDRIS screenshot is not retouched to make missing government form fields appear filled. Existing JSON-derived name header remains. The actual empty first/last-name fields require a separate verified form-data correction before submission, not falsification of a screenshot.
- Existing V297 reaction, office routing, and /make functionality left unchanged.

Tested: node --check V153-Engine/src/index.js; ZIP integrity.
Not tested: live WhatsApp/BDRIS.
