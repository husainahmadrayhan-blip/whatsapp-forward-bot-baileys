# V274 Nextsoft auto-start changes
- Save credentials on local settings page starts a login attempt immediately.
- Starting Make Server through RUN-ALL-WINDOWS.bat starts login attempt using saved credentials.
- Credentials are AES-GCM encrypted and stored in the Windows user home folder (~/.bdris-nextsoft), not in this ZIP. Keep local.key private; never share it.
- Refresh attempts repeat every 105 minutes while Make Server is running. A server-side expiry or additional verification may still require intervention.
- Status now shows lastAttemptAt, lastLoginAt, lastVerifiedAt, loginInProgress, lastLoginError.
- Login success requires access to a protected page, not merely leaving /login.
- The existing /make Nextsoft-first and BDRIS fallback logic remains unchanged.
- Real Nextsoft27 credentials/login page have NOT been tested. Login selectors might need adapting to the live website.
- Other earlier version ZIPs have NOT been exhaustively compared or merged. Do not overwrite a working installation without backup.
