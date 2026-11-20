# V299 Office Reaction and Preview Name Fill
- Fix office ID mismatch: React `v20-2` / `অঞ্চল - ০৯` now resolves by same zone to Main Bot `ZON_09` if exactly one valid configured number exists. Never guess numbers or send to ambiguous offices.
- Preview snapshot now checks all four first/last name fields (BN/EN), and fills only blank rendered cells using values from approved JSON. No change to original BDRIS form.
- Console `[V299 PREVIEW NAME FILL]` shows filled/alreadyFilled/notFound/noJsonValue to diagnose differing live BDRIS HTML.
- If Extension supplies only a raster screenshot rather than HTML snapshot, field-level correction is unavailable; the existing name header remains, and a live test is needed.
- Keep V298 status messages, birthplace labels and previous features.
- Syntax and ZIP integrity checked. Live WhatsApp/BDRIS not tested.
