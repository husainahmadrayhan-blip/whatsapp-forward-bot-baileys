# V292 — District spelling aliases and window behavior

- District-only fallback aliases: টাংগাইল/টাঙ্গাইল, নেএকোনা/নেএকোণা/নেত্রকোনা/নেত্রকোণা, নারায়নগন্জ/নারায়নগঞ্জ/নারায়ণগন্জ/নারায়ণগঞ্জ.
- Original district spelling from the geo master is used in the proposed address. Other personal fields are not changed.
- Removed the three-second auto-tile/resize timer in START_APPLICATION of V153-Engine/AI-Extension/background.js.
- Node syntax checks and six district-alias lookup checks passed. Live Chrome/BDRIS test not performed.
- Back up existing auth, mappings and accounting data before replacing bot files. Reload the unpacked Chrome extension after updating.
