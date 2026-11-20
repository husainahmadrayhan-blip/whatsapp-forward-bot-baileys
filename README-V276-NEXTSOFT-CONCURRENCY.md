# V276 Nextsoft concurrency and session startup

- Nextsoft verification requests now use up to 3 independent Chrome tabs in parallel.
- Auto login and scheduled refresh run exclusively between batches of verification calls, preventing cookie/session updates mid-verification.
- The scheduler reports activeVerifies, queuedRequests, and maxConcurrentVerifies via /api/nextsoft/status.
- Saved credentials remain in the existing Windows user profile store, not in this ZIP.
- On server startup, the existing startRefresh() attempts login if credentials exist.
- Every 105 minutes a login/session renewal attempt runs.
- If Nextsoft verification fails, the existing /make BDRIS fallback remains unchanged.

Important: Nextsoft login form and live parallel PDF delivery have NOT been tested on the user's PC. Login requiring CAPTCHA/MFA may require user interaction. The 3-tab limit is a conservative initial setting.
