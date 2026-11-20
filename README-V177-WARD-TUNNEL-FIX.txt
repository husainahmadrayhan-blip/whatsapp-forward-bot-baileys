V177 cumulative fix - 2026-10-07
1) Fixed broken React runtime reference: dist/index.html now loads the compiled JS that actually exists in dist/assets.
2) Ward runtime trace remains active (WARD_TRACE via /api/health query).
3) Address GEO fallback: if supplied Union is not a child of selected Upazila, choose a valid Union that has Wards instead of blanking Union/Ward; preserve/validate supplied Ward where possible.
4) Ward extraction/runtime source updated for future builds; approve step forces selected Ward into birthPlace.ward.
5) Public Review tunnel: existing public URL is health-checked before reuse. Dead/unverified trycloudflare candidate is not sent; tunnel is restarted/retried.
6) No changes to normal application/document/accounting logic.
