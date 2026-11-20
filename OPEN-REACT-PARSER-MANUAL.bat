@echo off
setlocal
cd /d "%~dp0"
set "REACT_URL=https://desktop-18jqpvf.tail3c7dea.ts.net:10000"
if exist ".env" for /f "tokens=1,* delims==" %%A in ('findstr /b /i "REACT_PARSER_URL=" ".env"') do set "REACT_URL=%%B"
echo Opening React Parser: %REACT_URL%
start "React Parser" "%REACT_URL%"
echo.
echo React Parser browser tab opened.
echo Keep the page available, then send your normal BDRIS application command in WhatsApp.
echo V153 will attach only when the first BDRIS command arrives; WhatsApp startup will not wait for V153.
pause
