BDRIS MAKE COMBINED - ORIGINAL MODE

RUN: double-click RUN-ALL-WINDOWS.bat

/make
- Existing behavior preserved.
- Server still rejects incomplete required online records.
- Existing zone/image selection remains unchanged.

/make Original
- Uses the same eVerify/CAPTCHA session, but sends mode=original to the server.
- Server returns exact partial online record instead of rejecting it only because parent/core optional review fields are blank.
- Bot shows father/mother BN+EN and, when the online birthplace contains more than one word, birthplace BN+EN for review/edit.
- User can edit numbered fields; reaction confirms.
- No PDF image is selected or used in Original mode.
- Normal /make behavior is not changed by Original mode.
