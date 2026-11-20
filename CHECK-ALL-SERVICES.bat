@echo off
setlocal
echo === V5.6 + V153 Combined Service Check ===
for %%P in (8787 8791 3000 3001) do (
  echo.
  echo [PORT %%P]
  netstat -ano | findstr LISTENING | findstr :%%P
  if errorlevel 1 echo NOT LISTENING
)
echo.
echo Expected: 8787 V5.6 Admin, 8791 V153 Playwright API, 3000 Normal Make, 3001 Original Make.
echo React Parser uses a dynamic free port and is printed in the Bot console.
pause
