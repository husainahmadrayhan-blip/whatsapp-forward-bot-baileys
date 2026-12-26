# Unified Service Platform — Phase 1

A separate central account and wallet service. Existing Make Server, React Parser, WhatsApp bot and current billing dashboard are not modified by this initial scaffold.

## Current local endpoints discovered
- Make Server: http://127.0.0.1:8787
- React Parser (V59): http://127.0.0.1:62829
- Existing Data Store / billing dashboard candidate: http://127.0.0.1:8080 (underlying API still needs inspection)
- New platform: http://127.0.0.1:3400

## Phase 1 implemented
- Phone-based login and registration API; Bangladesh numbers normalized to +880 format.
- OTP verification records and an internal WhatsApp delivery outbox.
- One unique account per verified phone number.
- User/Admin roles, session tokens, wallet balance in integer paisa, immutable transaction ledger.
- Wallet hold / settle / release endpoints for success-only service charging.
- Admin service pricing and user balance credit endpoints.
- Service registry for Make Server, React Parser and Data Store.

## Important integration status
The OTP outbox is prepared, but the active Baileys bot has not yet been modified to deliver queued OTPs. Until that adapter is connected, registration/login OTPs will remain queued and cannot be delivered. Do not expose the platform publicly until the bot adapter, internal key, rate limits and deployment configuration are completed.

Payment gateway credentials are not configured or assumed. Top-up currently supports Admin credit only; bKash/Nagad integration is a later step after merchant credentials and callback verification are available.

## Run locally
1. Run run-local.bat.
2. Open http://127.0.0.1:3400.
3. The app creates data/platform.sqlite3 on first start.
4. Configure .env with a strong PLATFORM_INTERNAL_KEY before connecting the bot.
5. Bootstrap the first admin using the internal bootstrap endpoint once the key is configured.

## API highlights
- POST /api/auth/request-otp and POST /api/auth/verify-otp
- GET /api/me, GET /api/services, GET /api/wallet/ledger
- POST /api/internal/bot/resolve-user
- POST /api/internal/bot/hold and POST /api/internal/bot/settle
- GET /api/internal/otp/queue and POST /api/internal/bot/otp-sent

Internal routes require X-Platform-Key. Keep that key private.
