V5.5 architecture
- /make -> Make-Server on port 3000. Old hard validation preserved.
- /make Original -> Make-Original-Server on port 3001. Separate eVerify/CAPTCHA session.
- Original complete online record -> skips edit review, asks address directly.
- Original incomplete online record -> shows full personal/parent/birthplace data and allows numbered edits, then reaction confirms.
- Original PDF never selects the configured office Seal/Image.
- Existing auth_info_baileys stays in the root folder.
