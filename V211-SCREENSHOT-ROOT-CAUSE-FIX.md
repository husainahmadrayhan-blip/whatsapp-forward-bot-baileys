# V211 Screenshot regression guard

Compared original LOCAL-DIRECT-FINAL-VERSION/index.js with V210 Make-Server/index.js. Original CAPTCHA used image load + layout checks then element.screenshot. V210 additionally has canvas fallback.

Found additional unguarded element screenshots in V153-Engine/src/index.js (review preview and certificate print). Those can raise `Node has 0 width` independently of Make CAPTCHA. V211 logs dimensions, retries after layout frames and fonts, and falls back to page screenshot instead of retrying a zero-size element.

Make-Server logs full stack traces for CAPTCHA fallback and eVerify screenshot.

Live BDRIS verification was not run; logs are needed to confirm the exact failing path on user's machine.
