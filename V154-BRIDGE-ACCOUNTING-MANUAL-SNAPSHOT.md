# V154 Bridge + Accounting + Manual Snapshot Update

- Main Bot -> embedded V153 live Office registry bridge (no TCP port, no EADDRINUSE).
- Final successful application-number message: any emoji reaction sends application number + retained prepared documents to the selected Office's current non-empty Dashboard number.
- Office numbers are resolved live; no June/Zon phone number is hard-coded.
- Prepared application documents are retained until the final reaction handoff, then removed.
- Existing Customer card name + Format/Application/Document rates are preserved; Format counts contribute to total estimated value.
- Existing Bangladesh accounting boundary remains 11:50 AM -> next day 11:50 AM.
- New unmatched Office media stores destinationSnapshots at receive time whenever DOB-owned customer records are available.
- Manual Direct Send prefers the saved snapshot and does not require the live 3-day map later.
- Legacy failed records created before this version cannot be retroactively assigned a destination if no historical JID was stored.
- Existing Application+DOB and Format+DOB retention and auto-map-is-not-ownership behavior remain unchanged.
