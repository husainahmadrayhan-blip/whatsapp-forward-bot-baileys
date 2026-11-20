# V204 Full Format Identity Leak Block

Root cause: FULL_FORMAT classification was correct, but the Gemini address extractor was still receiving the entire applicant/father/mother + address payload. On some formats Gemini copied identity lines into Permanent Address.

Fix:
- Before Gemini address extraction, deterministically cut the payload at the first real address boundary (e.g. গ্রাম:, বাড়ি:, Village:, স্থায়ী ঠিকানা:).
- Gemini now receives only the address portion, not applicant/father/mother/DOB lines.
- Added a second guard rejecting address output containing parent/identity labels.
- Legacy two-line address direct-PDF behavior remains unchanged.
- Full-format labeled/plain reaction flow remains unchanged.
