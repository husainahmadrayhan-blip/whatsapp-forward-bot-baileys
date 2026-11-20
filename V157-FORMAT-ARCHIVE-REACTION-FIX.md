V157 targeted fixes
1. Format candidate from master classifier is always sent through V153/React strict validation even if a stale/active application exists.
2. Only React strict pass (applicant BN+EN, DOB, father BN+EN, mother BN+EN) enters Format archive flow.
3. Existing sendFormatToOffice remains authoritative: 01747697869, 3-minute window, max 6 linked documents, Format DOB ownership retention.
4. Submitted-application emoji reaction now binds by the reacted final message ID, not remoteJid equality. This fixes self-account/LID mismatch while preserving exact selected-office resolution.
5. Application+DOB office return matching logic was not changed.
