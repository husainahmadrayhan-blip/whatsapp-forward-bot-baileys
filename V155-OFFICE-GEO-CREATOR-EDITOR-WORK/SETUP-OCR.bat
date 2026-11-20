@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo WhatsApp Bot OCR Setup
echo ==========================================
echo.

echo [1/3] Checking Tesseract...
where tesseract >nul 2>&1
if %errorlevel%==0 (
  echo Tesseract already available.
) else (
  echo Installing Tesseract OCR...
  winget install --id UB-Mannheim.TesseractOCR -e --accept-source-agreements --accept-package-agreements
)

echo.
echo [2/3] Checking Poppler (pdftotext/pdftoppm)...
where pdftotext >nul 2>&1
if %errorlevel%==0 (
  echo Poppler already available.
) else (
  echo Installing Poppler...
  winget install --id oschwartz10612.Poppler -e --accept-source-agreements --accept-package-agreements
)

echo.
echo [3/3] Verification
where tesseract
if %errorlevel% neq 0 echo WARNING: Tesseract is not in PATH. The bot will also check common Windows install paths.
where pdftotext
if %errorlevel% neq 0 echo WARNING: pdftotext is not in PATH. Install Poppler if scanned PDFs need OCR.
where pdftoppm
if %errorlevel% neq 0 echo WARNING: pdftoppm is not in PATH. Install Poppler if scanned PDFs need OCR.

echo.
echo Setup finished. Close this CMD, open a new CMD, and restart node index.js.
pause
endlocal
