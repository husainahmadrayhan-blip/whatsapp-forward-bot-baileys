@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -Command \"Unregister-ScheduledTask -TaskName ''BDRIS-V153-AutoStart'' -Confirm:$false -ErrorAction SilentlyContinue\"'"
echo [INFO] Auto Start task removed if it existed. Running Bot processes were not stopped.
pause
