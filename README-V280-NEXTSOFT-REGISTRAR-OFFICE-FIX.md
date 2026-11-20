# V280 – Nextsoft Registrar Office Fix

- Based on complete V279 bot; keeps its six persistent Nextsoft tabs, queue/concurrency and BDRIS fallback.
- Restores V275-style handling of omitted BRN/DOB fields from a successful authenticated upstream verification, but rejects any explicitly returned mismatching identity.
- Maps Nextsoft `registerOfficeLocation` (নিবন্ধন অফিস ঠিকানা) as the primary `registrationOffice` for PDF, with `registrationOffice` fallback.
- Requires only a non-empty registrar office for Nextsoft certificate readiness. No mandatory district/upazila or Bengali/English permanent address.
- Does not fabricate missing permanent-address values.
- Adds redacted server-side failure reason logs.
- Offline syntax/ZIP tests only; live Nextsoft verification not performed.
