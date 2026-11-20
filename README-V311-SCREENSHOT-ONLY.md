# V311 — Screenshot-only name enrichment

Base: V309 (not V310).

At final OTP-before screenshot, detached BDRIS DOM snapshot is rendered with empty applicant first/last Bangla/English name values from the exact application JSON. Existing nonempty fields remain unchanged. Real BDRIS form, OTP flow, and submitted data are not modified.

If the DOM snapshot is unavailable, the raw screenshot fallback remains unchanged. No unsupported claim of successful live verification.
