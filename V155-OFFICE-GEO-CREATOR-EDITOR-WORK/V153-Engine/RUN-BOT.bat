@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==========================================================
echo V153 Engine is now started automatically by the V5.6 Main Bot.
echo This script is disabled to prevent a second WhatsApp login.
echo Run the project root RUN-ALL-WINDOWS.bat instead.
echo For intentional standalone testing only, use V153_ALLOW_STANDALONE_LOGIN=1.
echo ==========================================================
pause
exit /b 1
