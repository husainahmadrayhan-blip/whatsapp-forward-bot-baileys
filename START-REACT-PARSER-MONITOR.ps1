param(
    [Parameter(Mandatory=$true)][string]$ParserDir,
    [int]$Port = 50315,
    [int]$FunnelPort = 8443
)
$ErrorActionPreference = 'Continue'
$ParserDir = (Resolve-Path -LiteralPath $ParserDir).Path
$LogDir = Join-Path $ParserDir 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'auto-start.log'
function Write-Log([string]$Message) {
    Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}
function Find-Exe([string]$Name, [string[]]$Candidates=@()) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in $Candidates) { if ($p -and (Test-Path -LiteralPath $p)) { return $p } }
    return $null
}
$python = Find-Exe 'python.exe' @("$env:LocalAppData\Programs\Python\Python313\python.exe","$env:LocalAppData\Programs\Python\Python312\python.exe","$env:LocalAppData\Programs\Python\Python311\python.exe")
if (-not $python) {
    $py = Get-Command py.exe -ErrorAction SilentlyContinue
    if ($py) {
        try { $python = (& $py.Source -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1) } catch {}
    }
}
$tailscale = Find-Exe 'tailscale.exe' @("$env:ProgramFiles\Tailscale\tailscale.exe","${env:ProgramFiles(x86)}\Tailscale\tailscale.exe")
Write-Log "Monitor started. ParserDir=$ParserDir Port=$Port FunnelPort=$FunnelPort"
if (-not $python) { Write-Log 'ERROR: Python 3 not found. Install Python 3 and retry.' }
if (-not $tailscale) { Write-Log 'ERROR: Tailscale CLI not found. Install Tailscale and sign in once.' }
$parserProcess = $null
while ($true) {
    try {
        $healthy = $false
        try {
            # This Parser build exposes /api/version; /api/health may not exist.
            $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/version" -TimeoutSec 5
            if ($null -ne $h) { $healthy = $true }
        } catch {}
        if (-not $healthy) {
            $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($listener) {
                Write-Log "ERROR: Port $Port is occupied by PID $($listener.OwningProcess), but it is not this Parser health endpoint. Not killing another process."
            } elseif (-not $python) {
                Write-Log 'ERROR: Python unavailable; cannot start Parser.'
            } else {
                $server = Join-Path $ParserDir 'server.py'
                if (-not (Test-Path -LiteralPath $server)) {
                    Write-Log "ERROR: server.py not found in $ParserDir"
                } else {
                    $stdout = Join-Path $LogDir 'parser.stdout.log'
                    $stderr = Join-Path $LogDir 'parser.stderr.log'
                    try {
                        $env:PORT = "$Port"
                        $env:HOST = '127.0.0.1'
                        $parserProcess = Start-Process -FilePath $python -ArgumentList @('server.py') -WorkingDirectory $ParserDir -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
                        Write-Log "Parser process launched PID=$($parserProcess.Id)"
                    } catch { Write-Log "ERROR launching Parser: $($_.Exception.Message)" }
                    for ($i=0; $i -lt 30; $i++) {
                        Start-Sleep -Seconds 2
                        try {
                            $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/version" -TimeoutSec 5
                            if ($null -ne $h) { $healthy = $true; break }
                        } catch {}
                        if ($parserProcess -and $parserProcess.HasExited) { break }
                    }
                    if ($healthy) { Write-Log "Parser healthy via /api/version: $($h | ConvertTo-Json -Compress -Depth 4)" }
                    else { Write-Log 'Parser did not become healthy; will retry.' }
                }
            }
        }
        if ($healthy -and $tailscale) {
            try {
                $svc = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
                if ($svc -and $svc.Status -ne 'Running') { Start-Service -Name Tailscale -ErrorAction SilentlyContinue }
                & $tailscale status *> $null
                if ($LASTEXITCODE -eq 0) {
                    $f = & $tailscale funnel --bg --https=$FunnelPort "http://127.0.0.1:$Port" 2>&1
                    if ($LASTEXITCODE -eq 0) { Write-Log "Funnel configured: HTTPS $FunnelPort -> 127.0.0.1:$Port" }
                    else { Write-Log "Funnel configuration retry pending: $($f -join ' ')" }
                } else { Write-Log 'Tailscale not ready/authenticated; will retry Funnel setup.' }
            } catch { Write-Log "Tailscale/Funnel error: $($_.Exception.Message)" }
        }
    } catch { Write-Log "Monitor loop error: $($_.Exception.Message)" }
    Start-Sleep -Seconds 20
}
