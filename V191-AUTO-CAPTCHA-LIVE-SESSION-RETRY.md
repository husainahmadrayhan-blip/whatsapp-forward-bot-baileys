# V191 Auto CAPTCHA live-session retry fix
- V190 original Make name-cleanup remains unchanged.
- Auto CAPTCHA OCR/calculation still runs first.
- If an automatic submit fails after consuming a CAPTCHA session, Bot now obtains a fresh BDRIS CAPTCHA and retries automatically once.
- If the second automatic submit also fails, Bot obtains another fresh LIVE CAPTCHA before asking for manual input, preventing the old `session expired` loop.
- Manual fallback is not shown for a consumed/expired CAPTCHA.
