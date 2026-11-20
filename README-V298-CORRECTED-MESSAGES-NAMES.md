V298 — corrected requirements

1. All WhatsApp status notifications remain enabled, but verbose strings are shortened. Document N/6, format accepted, review URL, review reaction, OTP messages still send at their original trigger points.
2. Birthplace delivery contains both `বাংলা:` and `English:` labels with their respective full addresses; permanent and present address logic is unchanged.
3. The screenshot snapshot renderer fills only empty first/last name cells (Bangla and English) from the verified application JSON, without overwriting any nonempty cell. This modifies only the screenshot copy, not the government form.
4. Other V297/V296 functionality preserved.

Tests: Node syntax check and ZIP integrity. Live WhatsApp and BDRIS rendering not tested. If BDRIS uses an unexpected DOM layout, empty name cells may still need a targeted selector update based on actual snapshot HTML.
