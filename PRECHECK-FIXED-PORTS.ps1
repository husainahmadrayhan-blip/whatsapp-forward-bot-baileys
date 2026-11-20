$ErrorActionPreference = 'Stop'
$reactPort = 62529
# The server's installationId is SHA256(normcase(absolute react-parser ROOT)).
# Match the installation path, not the version string: a same-installation update
# must reuse its already healthy server even when VERSION changes.
$reactRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'V153-Engine\react-parser')).TrimEnd('\')
$identityInput = $reactRoot.ToLowerInvariant()
$sha256 = [Security.Cryptography.SHA256]::Create()
try { $expectedInstallationId = ([BitConverter]::ToString($sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($identityInput)))).Replace('-', '').ToLowerInvariant() }
finally { $sha256.Dispose() }
$conflicts = @()
$reactMode = 'START'
$makeMode = 'START'
$originalMode = 'START'
$botMode = 'START'

function Get-Listeners([int]$port) {
  return @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

# React Dashboard: reuse the exact healthy build, or restart only our own stale server
# when it has no established clients.
$reactListeners = Get-Listeners $reactPort
if ($reactListeners.Count) {
  $healthy = $false; $lastVersion = ''; $lastIdentity = ''
  for ($attempt=1; $attempt -le 3; $attempt++) {
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$reactPort/api/health" -TimeoutSec 3
      if ($r.ok -eq $true) {
        $lastVersion = [string]$r.version
        $lastIdentity = [string]$r.installationId
        if ($lastIdentity -and $lastIdentity -eq $expectedInstallationId) { $healthy = $true; break }
      }
    } catch {}
    Start-Sleep -Milliseconds 500
  }
  if ($healthy) {
    $reactMode='REUSE'
    Write-Host "[REACT] Same installation is healthy (version $lastVersion). Reusing PID(s), no duplicate server." -ForegroundColor Green
  }
  else {
    $expectedScript=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'V153-Engine\react-parser\server.py'))
    $owned=@()
    foreach($l in $reactListeners){
      $p=Get-CimInstance Win32_Process -Filter "ProcessId = $($l.OwningProcess)" -ErrorAction SilentlyContinue
      $cmd=[string]$p.CommandLine
      if ($p -and $p.Name -in @('python.exe','pythonw.exe') -and $cmd.IndexOf($expectedScript,[StringComparison]::OrdinalIgnoreCase) -ge 0){$owned += [int]$p.ProcessId}
    }
    $owned=@($owned|Select-Object -Unique)
    if (-not $owned.Count) { $conflicts += "Port 62529 is occupied by an unverified service. It was left untouched." }
    else {
      $active=@(Get-NetTCPConnection -LocalPort $reactPort -State Established -ErrorAction SilentlyContinue | Where-Object {$owned -contains [int]$_.OwningProcess})
      if($active.Count){$conflicts += 'React health check failed but active client connections exist; server was left running.'}
      else {
        foreach($id in $owned){try{Stop-Process -Id $id -ErrorAction Stop}catch{$conflicts += "Could not stop confirmed stale React PID ${id}: $($_.Exception.Message)"}}
        if(-not $conflicts.Count){$reactMode='START'}
      }
    }
  }
}

# Make Server 3000: recognize only its own health response; never kill an unknown listener.
$makeListeners=Get-Listeners 3000
if($makeListeners.Count){
  try{$h=Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 3;if($h.ok -eq $true -and $h.service -eq 'BDRIS AutoFill'){$makeMode='REUSE'}else{$conflicts += 'Port 3000 is occupied by a service that is not the expected BDRIS Make Server.'}}catch{$conflicts += 'Port 3000 is occupied but its BDRIS Make Server health endpoint did not respond.'}
}

# Original Make Server source was not included in the supplied archive. An occupied
# 3001 is therefore reported, never guessed/reused or terminated.
if((Get-Listeners 3001).Count){$conflicts += 'Port 3001 is occupied. Original Make Server identity cannot be verified from this package; process left untouched.'}

# The two Bot bridge listeners must belong to the same process before treating Bot as running.
$l1=Get-Listeners 8791; $l2=Get-Listeners 8792
if($l1.Count -or $l2.Count){
  $p1=@($l1|Select-Object -ExpandProperty OwningProcess -Unique)
  $p2=@($l2|Select-Object -ExpandProperty OwningProcess -Unique)
  if($p1.Count -eq 1 -and $p2.Count -eq 1 -and $p1[0] -eq $p2[0]){$botMode='REUSE'}
  else{$conflicts += 'Bot bridge ports 8791/8792 are partially occupied or owned by different processes. No Bot process was started or stopped.'}
}

if($conflicts.Count){$conflicts|ForEach-Object{Write-Host "[PORT CONFLICT] $_" -ForegroundColor Red};Write-Host 'No unrelated process was killed and no alternate port will be selected.' -ForegroundColor Yellow;exit 2}
Write-Output "REACT_MODE=$reactMode"
Write-Output "MAKE_MODE=$makeMode"
Write-Output "ORIGINAL_MODE=$originalMode"
Write-Output "BOT_MODE=$botMode"
