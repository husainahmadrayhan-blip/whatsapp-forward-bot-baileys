$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\\')
$ports = @(62529,8787,8791,8792,3000,3001,10059)
$failed = $false
foreach ($port in $ports) {
  $rows = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
  foreach ($row in $rows) {
    $pidValue = [int]$row.OwningProcess
    if ($pidValue -eq $PID) { continue }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
    $cmd = [string]$proc.CommandLine
    $exe = [string]$proc.Name
    $isNode = $exe -ieq 'node.exe'
    $isKnownOldBot = $isNode -and ($cmd -like "*$root*" -or $cmd -match 'BDRIS-BOT-V61|whatsapp-forward-bot-baileys|Make-Server|Make-Original-Server')
    if ($isKnownOldBot) {
      Write-Host "Stopping stale project process on port $port (PID $pidValue)"
      Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 500
    } else {
      Write-Host "ERROR: Port $port is used by another program: $exe PID=$pidValue" -ForegroundColor Red
      Write-Host "Command: $cmd"
      $failed = $true
    }
  }
}
if ($failed) { exit 2 }
exit 0
