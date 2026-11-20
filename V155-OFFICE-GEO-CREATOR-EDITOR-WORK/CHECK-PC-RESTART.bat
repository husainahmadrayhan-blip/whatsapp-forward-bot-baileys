@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -Command "$ErrorActionPreference='Continue'; 'Recent restart / crash events'; Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,1074,1001; StartTime=(Get-Date).AddDays(-3)} -MaxEvents 25 | Format-List TimeCreated,Id,ProviderName,Message; 'Memory'; Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory | Format-List; 'Largest processes'; Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 12 ProcessName,Id,WorkingSet64 | Format-Table -AutoSize" > "pc-restart-report.txt" 2>&1
echo Saved: pc-restart-report.txt
pause
