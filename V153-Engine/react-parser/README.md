
## V133 targeted fixes
- Geo hierarchy is parent-locked: District -> Upazila -> Union -> Ward; a supplied union can no longer cross into another upazila or silently fall back after a parent mismatch.
- Rule-parser name extraction preserves terminal periods/punctuation (for example `MD. ALI.`).
- WhatsApp review screenshot renderer now uses a BDRIS-inspired light-blue preview layout generated locally from Verified JSON; the normal React UI is unchanged.
