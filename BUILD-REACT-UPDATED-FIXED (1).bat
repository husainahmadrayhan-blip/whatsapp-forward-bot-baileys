@echo off
setlocal EnableExtensions

rem This script can be run either from the project root or from react-parser itself.
set "SCRIPT_DIR=%~dp0"
if exist "%SCRIPT_DIR%package.json" (
  findstr /C:"\"name\": \"offline-bdris-react-parser\"" "%SCRIPT_DIR%package.json" >nul 2>&1
  if not errorlevel 1 set "PARSER_DIR=%SCRIPT_DIR%"
)
if not defined PARSER_DIR if exist "%SCRIPT_DIR%V153-Engine\react-parser\package.json" set "PARSER_DIR=%SCRIPT_DIR%V153-Engine\react-parser"
if not defined PARSER_DIR if exist "%SCRIPT_DIR%..\react-parser\package.json" set "PARSER_DIR=%SCRIPT_DIR%..\react-parser"

if not defined PARSER_DIR (
  echo ERROR: Could not find V153-Engine\react-parser\package.json.
  echo Put this BAT in the project root or inside V153-Engine\react-parser.
  pause
  exit /b 1
)

cd /d "%PARSER_DIR%"
echo React parser folder: %CD%
if not exist package.json (
  echo ERROR: package.json not found in parser folder.
  pause
  exit /b 1
)

echo.
echo [1/2] Installing React parser dependencies...
call npm ci --no-audit --no-fund
if errorlevel 1 (
  echo ERROR: npm ci failed. Check internet connection and Node.js/npm installation.
  pause
  exit /b 1
)

echo.
echo [2/2] Building React UI from Vite project...
call npm run build
if errorlevel 1 (
  echo ERROR: React build failed. See the npm error above.
  pause
  exit /b 1
)

if not exist dist\index.html (
  echo ERROR: Build command ended but dist\index.html was not created.
  pause
  exit /b 1
)

echo.
echo SUCCESS: React UI build completed.
echo Output: %PARSER_DIR%\dist\index.html
pause
exit /b 0
