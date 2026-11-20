@echo off
cd /d "%~dp0"
echo === Hybrid Extraction Lab Setup Check ===
if exist .venv\Scripts\python.exe (
  .venv\Scripts\python.exe -c "import langextract,requests,dotenv; print('Python packages: OK')"
) else (
  echo Python environment: MISSING - run INSTALL.bat
)
where ollama >nul 2>nul
if errorlevel 1 (
  echo Ollama: NOT INSTALLED / NOT IN PATH
) else (
  ollama --version
  ollama list
)
findstr /B "GEMINI_API_KEY=" .env 2>nul
echo If GEMINI_API_KEY is blank, cloud fallback is not configured.
pause
