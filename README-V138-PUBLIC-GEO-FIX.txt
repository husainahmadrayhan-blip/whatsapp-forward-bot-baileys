V138 PUBLIC GEO CASCADE FIX

Base: BDRIS-BOT-V61-PREVIEW-RECEIVER-RECOVERY-V138
Only targeted changes:
1. Public proxy allows GET /api/geo/districts and /api/geo/tree.
2. Added /api/geo/districts from existing BDRIS_MASTER_GEO.json.
3. Public Review auto-loads the current district Geo tree.
4. Birthplace district can be changed; district -> upazila -> union -> ward cascades from the existing local Geo dataset.
5. Cloudflare tunnel/recovery flow otherwise unchanged.

First use: run INSTALL-FIRST-TIME.bat once to create react-parser\dist, then RUN-BOT.bat.
A trycloudflare URL is temporary: use the newest URL printed by the currently running Bot. Error 1033 on an old URL means that old tunnel is no longer live.
