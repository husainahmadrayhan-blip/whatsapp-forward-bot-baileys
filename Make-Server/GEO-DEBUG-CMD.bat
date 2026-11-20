@echo off
setlocal
cd /d "%~dp0"
set GEO_DEBUG=1
if not exist package.json (
  echo [ERROR] package.json পাওয়া যায়নি। এই BAT ফাইলটি project folder-এর ভিতরে রাখুন।
  pause
  exit /b 1
)
echo.
echo ================================================
echo   BDRIS GEO DEBUG MODE
necho   District / Upazila AutoFill diagnostic
necho ================================================
echo.
echo এই CMD window বন্ধ করবেন না। Auto Fill করুন।
echo [GEO] লগগুলো এখানে দেখা যাবে।
echo.
node index.js
pause
