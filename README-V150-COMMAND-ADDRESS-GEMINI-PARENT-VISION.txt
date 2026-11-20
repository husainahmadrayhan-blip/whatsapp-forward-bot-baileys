V150 updates
- Command address authority: /আবেদন parses all 3 addresses; office normal command lets Gemini work only on birthplace text; /৩ lets Gemini modify no address because all 3 are command-selected.
- Address Gemini text fields: post office, village, house/road BN/EN; translation/script correction remains address-only.
- Parent rule: applicant <=2012 clears/ignores parent BRN+DOB and asks no parent image.
- Applicant >=2013 keeps exact parent BRN+DOB from format when present. If father/mother BRN+DOB is missing, Bot asks that parent's certificate image before applicant documents.
- Parent certificate image goes to Gemini Vision; only exact 17-digit BRN + DD/MM/YYYY DOB are accepted. Invalid/unclear output is rejected and a clearer image is requested.
- /প্রোফাইল menu still supports bare 1/2/3 selection.
