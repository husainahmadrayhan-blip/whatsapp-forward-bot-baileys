# V205 — Gemini full-format address separation fix

- FULL_FORMAT input is now sent to Gemini in full; it is no longer pre-cut at the first address line.
- Prompt explicitly tells Gemini to understand Name/DOB/Father/Mother labels and exclude those identity values from addressBn/addressEn.
- Bangla-only address may still be translated/transliterated to English without inventing components.
- Existing post-Gemini identity-leak validator remains as a final safety guard.
- Legacy two-line address flow is unchanged and still generates PDF directly without reaction.
