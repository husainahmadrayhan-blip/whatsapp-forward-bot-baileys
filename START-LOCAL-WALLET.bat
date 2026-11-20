@echo off
setlocal
set PDF_CHARGE=20
set WALLET_ADMIN_KEY=CHANGE_THIS_TO_A_STRONG_ADMIN_KEY
set BDRIS_AUTOFILL_URL=http://localhost:3000
set USER_WEB_BASE_URL=http://localhost:3030

echo Starting AutoFill...
start "BDRIS AutoFill" cmd /k "cd /d %~dp0autofill && npm install && node index.js"
timeout /t 2 /nobreak >nul

echo Starting Office/User Website...
start "BDRIS Website" cmd /k "cd /d %~dp0 && node office-case-dashboard/server.js"
timeout /t 2 /nobreak >nul

echo Starting WhatsApp Bot...
start "WhatsApp Bot" cmd /k "cd /d %~dp0 && node index.js"

echo.
echo Local services started.
echo User website: http://localhost:3030/user
pause
