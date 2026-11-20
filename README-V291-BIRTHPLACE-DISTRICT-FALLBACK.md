# V291 Birthplace District Fallback

- If the parser finds no birthplace district, keep the application session and ask for a district name.
- Accept an exact unique district in Bangla or English from bundled 64-district BDRIS geo tree.
- Select an existing child upazila, union and ward in that same hierarchy; mark as proposed data requiring review.
- Use configured post office and village defaults only where no data exists.
- If district exists but address candidates are absent, recover using the same hierarchy.
- Existing V290 commands and accounting code retained.
- Does not verify that suggested address is the applicant's actual birthplace.
- Test using a copy of your existing data; preserve sessions, accounting, office mapping and auth files.
