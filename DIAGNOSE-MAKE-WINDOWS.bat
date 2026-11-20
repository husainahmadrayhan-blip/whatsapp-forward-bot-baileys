@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
set "FLAGS_use_mkldnn=0"
set "FLAGS_enable_pir_api=0"
set "OMP_NUM_THREADS=1"
set "MKL_NUM_THREADS=1"
echo === MAKE OCR / CAPTCHA DIAGNOSTIC ===
where py >nul 2>&1
if not errorlevel 1 (
 py -3 diagnose_make.py
) else (
 where python >nul 2>&1
 if not errorlevel 1 (python diagnose_make.py) else (echo Python not found on PATH.))
echo.
echo Output: MAKE-DIAGNOSTIC-RESULT.txt
echo This BAT does NOT start the bot or submit any CAPTCHA.
pause
