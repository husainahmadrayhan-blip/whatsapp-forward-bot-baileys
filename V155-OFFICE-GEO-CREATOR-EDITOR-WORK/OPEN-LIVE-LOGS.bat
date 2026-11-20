@echo off
setlocal
cd /d "%~dp0"
start "" "http://127.0.0.1:8792/logs"
if exist "%~dp0V153-Engine\dashboard-access-token.local" (
  echo Dashboard Token file is opening. Copy its full content into the Live Logs page.
  notepad.exe "%~dp0V153-Engine\dashboard-access-token.local"
) else (
  echo Token file not found yet. Start the Bot first, then run this file again.
  pause
)
