# V281 – Nextsoft office / PDF QR diagnosis / original WhatsApp wording

- WhatsApp message no longer names Nextsoft or prints registered-office line; previous generic verified prompt remains.
- The PDF Registration Office field uses the exact Nextsoft `নিবন্ধন অফিস ঠিকানা` (`registerOfficeLocation`) before a separate office-name field.
- Upazila/District are populated only when the registered-office location explicitly contains parseable components; no permanent address is synthesized.
- QR generation only accepts an actual BDRIS record-specific verification URL provided by the upstream source. No QR is invented if Nextsoft returns none. If the PDF lacks QR, inspect whether the Nextsoft verification response contains an actual `certificate/verify?key=` link; this release cannot guarantee a QR without it.
- Existing 6 persistent workers, queue, BDRIS fallback and PDF flow are retained.
- Static syntax and ZIP integrity checks do not prove live verification.
