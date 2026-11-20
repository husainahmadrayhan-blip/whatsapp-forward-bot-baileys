BDRIS Cascade Wait Fix V5
========================

Changed file: content.js

Fix:
- After selecting Division, the extension now waits up to 25 seconds for BDRIS's native AJAX District options to load.
- It no longer incorrectly treats a selected Division as a successful cascade when the District dropdown still has only the placeholder.
- It logs the cascade state when ready, or the available District options if the AJAX cascade times out.
- Native BDRIS select events are preserved; no direct API or cascade bypass is added.

Install:
1. Back up the current extension content.js.
2. Replace it with this content.js.
3. Open chrome://extensions and click Reload for the extension.
4. Reload the BDRIS tab and test on a draft only.
5. If it still stops, copy the new console lines beginning with:
   [BDRIS AutoFill] division cascade ready
   or
   [BDRIS AutoFill] division selected but district AJAX options did not load


OTP API integration update (V3.7.95)
- Primary provider: https://api.udcsheva.com/sendotp.php (POST form field: phone).
- Requires the provider page/session to be available in the browser; API host permission was added.
- A recognized provider success page is treated as accepted.
- An explicit HTTP/application failure falls back to the existing per-application BDRIS OTP Keeper.
- Timeout/network/CORS or an unknown response is treated as UNKNOWN and does not auto-send through Keeper, to avoid duplicate SMS.
- BDRIS-native OTP verification and existing Keeper session/token flow remain unchanged.
