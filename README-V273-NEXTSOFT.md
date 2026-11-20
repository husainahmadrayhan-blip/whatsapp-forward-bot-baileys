# V273 Nextsoft Login Settings (experimental)

Run the Make Server as usual, then on the SAME Windows PC open http://127.0.0.1:3000/nextsoft-settings . Save credentials and select Login/Refresh Now. Credentials are encrypted with a per-user local key stored in ~/.bdris-nextsoft; protect both files and your Windows account. They are not stored in the distributed ZIP.

Auto-login on Make Server startup and every 105 minutes is attempted. It is not guaranteed to succeed: Nextsoft27 form selectors and login completion need a live test with the account holder. CAPTCHA/2FA must be completed manually if presented. `/make` attempts authenticated Nextsoft lookup before the original CAPTCHA flow; Nextsoft failures fall back to the old BDRIS path.

This ZIP is based on the existing V272 working tree. It is NOT a verified reconciliation of every separate V257-V271 ZIP, and no live Nextsoft/WhatsApp verification was performed.
