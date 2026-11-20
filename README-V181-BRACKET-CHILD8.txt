V181 cumulative update on V180

1) Address bracket cleanup
- postOfficeBn/postOfficeEn
- villageBn/villageEn
- houseRoadBn/houseRoadEn
- Removes bracket characters: () [] {} and full-width equivalents.
- Keeps the text inside the brackets; only bracket characters are removed.
- Applied to Birthplace, Permanent and Present address before JSON output and again on Review approval.

2) 2013+ Child Order hard override
- Applicant birth year >= 2013 => person.childOrder = "8"
- This overrides whatever the Format/Gemini/manual parser supplied.
- Birth year < 2013 keeps supplied childOrder; if missing, existing default "4" remains.
- Applied before JSON output and again at Review approval.

All V180 quoted-document and reaction-consent/Ward changes are retained.
