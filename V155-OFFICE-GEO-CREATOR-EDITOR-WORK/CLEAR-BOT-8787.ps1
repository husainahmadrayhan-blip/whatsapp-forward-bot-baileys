$ErrorActionPreference = 'Stop'
$port = 8787
$connections = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
if ($connections.Count -eq 0) {
  Write-Host "Port $port is free."
  exit 0
}
$pids = @($connections | Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($pidValue in $pids) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
  if (-not $proc) {
    Write-Host "Port $port is occupied by PID $pidValue, but process details could not be read."
    exit 20
  }
  $name = [string]$proc.Name
  $cmd  = [string]$proc.CommandLine
  $looksLikeThisBot = ($name -ieq 'node.exe') -and ($cmd -match '(?i)(^|[\\/\s\"])(index\.js|admin_server\.js)([\s\"]|$)')
  if (-not $looksLikeThisBot) {
    Write-Host "SAFETY STOP: port $port belongs to another process."
    Write-Host "PID: $pidValue  Process: $name"
    Write-Host "It was NOT killed."
    exit 21
  }
  Write-Host "Stopping previous WhatsApp Bot/bridge on port $port (PID $pidValue)..."
  Stop-Process -Id $pidValue -Force
}
Start-Sleep -Milliseconds 700
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
  Write-Host "ERROR: port $port is still busy."
  exit 22
}
Write-Host "Old Bot/bridge cleared. Port $port is ready."
exit 0
