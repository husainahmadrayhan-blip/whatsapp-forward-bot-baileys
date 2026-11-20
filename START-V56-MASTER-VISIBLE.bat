@echo off
chcp 65001 >nul
cd /d C:\projacts\whatsapp-forward-bot-baileys
set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000
set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001
set BRIDGE_PORT=8791
set DASHBOARD_PORT=8792
set TAILSCALE_REVIEW_HTTPS_PORT=10000
echo ==========================================
echo V5.6 MASTER WHATSAPP BOT
echo ==========================================
echo Existing auth_info_baileys session will be used.
node index.js
echo.
echo V5.6 Master Bot stopped. Review the error above.
pause
