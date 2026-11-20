# Format / V153 / DOB update — 2026-10-06

Implemented safely:
- Office-return ownership is DOB based across retained Application + Format records; auto-office/zone mapping no longer filters a DOB match.
- Format recognition is delegated to the V153 React parser when available.
- Strict Format condition: applicant Bangla+English name, DOB, father Bangla+English name, mother Bangla+English name. Address is not required. Missing any required field => not counted as Format.
- Accepted Format DOB is saved in the existing persistent office-match database for the configured 3-day retention and retains the original sender JID.
- Existing FORMAT_OFFICE_NUMBER default 8801747697869 and 3-minute / max-6 document intake are preserved.
- /cancel is now a V153-owned command and cancels the current V153 workflow.
- Replying to an existing Format with `/আবেদন <office...>` passes the quoted Format directly into V153/React; no re-paste is required.
- Existing own-number and Office ordinary-message gates remain closed; only explicit command/session exceptions are allowed.

Intentionally not hard-coded:
- Post-submit emoji reaction -> forward application number + documents to selected Office. V153 currently does not own the Main Bot live Office phone registry. This needs a Main<->V153 registry bridge so Dashboard office-number changes remain authoritative; hard-coding numbers would conflict with existing configuration behavior.
