$ErrorActionPreference = 'Continue'
$monitorMutex = New-Object System.Threading.Mutex($false, 'Global\BDRISParserTailscaleMonitor')
if (-not $monitorMutex.WaitOne(0)) { exit 0 }
$ParserDir = $PSScriptRoot
$Port = 62829
$FunnelPort = 8443
$LogDir = Join-Path $ParserDir 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'auto-start.log'
function Write-Log([string]$Message) {
    Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}
function Find-Tailscale {
    $cmd = Get-Command tailscale.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @("$env:ProgramFiles\Tailscale\tailscale.exe", "${env:ProgramFiles(x86)}\Tailscale\tailscale.exe")
    foreach ($candidate in $candidates) { if (Test-Path -LiteralPath $candidate) { return $candidate } }
    return $null
}
function Find-Python {
    $cmd = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $launcher = Get-Command py.exe -ErrorAction SilentlyContinue
    if ($launcher) {
        try { $exe = (& $launcher.Source -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1); if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe } } catch {}
    }
    return $null
}
$python = Find-Python
if (-not $python) { Write-Log 'ERROR: Python 3 à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤'; exit 1 }
$tailscale = Find-Tailscale
if (-not $tailscale) { Write-Log 'ERROR: Tailscale CLI à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ Tailscale install à¦•à¦°à§à¦¨à¥¤'; exit 1 }
Write-Log "Auto-start monitor à¦šà¦¾à¦²à§; Python=$python; Tailscale=$tailscale"
$serverProcess = $null
$funnelConfigured = $false
while ($true) {
    try {
        $health = $null
        try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 } catch {}
        if (-not $health -or $health.ok -ne $true) {
            $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($listener) {
                Write-Log "ERROR: Port $Port à¦…à¦¨à§à¦¯ process à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦›à§‡; Parser health à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤"
                Start-Sleep -Seconds 20
                continue
            }
            if ($serverProcess -and -not $serverProcess.HasExited) { try { Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue } catch {} }
            $stdout = Join-Path $LogDir 'parser.stdout.log'
            $stderr = Join-Path $LogDir 'parser.stderr.log'
            try {
                $serverProcess = Start-Process -FilePath $python -ArgumentList @('server.py') -WorkingDirectory $ParserDir -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
                Write-Log "React Parser process start à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡; PID=$($serverProcess.Id)"
            } catch { Write-Log "ERROR: Parser start à¦¬à§à¦¯à¦°à§à¦¥: $($_.Exception.Message)"; Start-Sleep -Seconds 20; continue }
            $ready = $false
            for ($i=0; $i -lt 30; $i++) {
                Start-Sleep -Seconds 2
                try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3; if ($health.ok -eq $true) { $ready = $true; break } } catch {}
                if ($serverProcess.HasExited) { break }
            }
            if (-not $ready) { Write-Log 'ERROR: Parser 60 à¦¸à§‡à¦•à§‡à¦¨à§à¦¡à§‡à¦° à¦®à¦§à§à¦¯à§‡ healthy à¦¹à§Ÿà¦¨à¦¿; 20 à¦¸à§‡à¦•à§‡à¦¨à§à¦¡ à¦ªà¦° retry à¦¹à¦¬à§‡à¥¤'; Start-Sleep -Seconds 20; continue }
            Write-Log "React Parser healthy; version=$($health.version)"
            $funnelConfigured = $false
        }
        # Tailscale service/login must be ready before Funnel configuration.
        try {
            $service = Get-Service -Name 'Tailscale' -ErrorAction SilentlyContinue
            if ($service -and $service.Status -ne 'Running') { Start-Service -Name 'Tailscale' -ErrorAction SilentlyContinue }
            $status = & $tailscale status 2>&1
            if ($LASTEXITCODE -eq 0) {
                $funnelOutput = & $tailscale funnel --bg --https=$FunnelPort "http://127.0.0.1:$Port" 2>&1
                if ($LASTEXITCODE -eq 0) {
                    if (-not $funnelConfigured) { Write-Log "Tailscale Funnel $FunnelPort -> 127.0.0.1:$Port à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤/à¦¸à§‡à¦Ÿ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ $($funnelOutput -join ' ')" }
                    $funnelConfigured = $true
                } else { Write-Log "Funnel setup pending: $($funnelOutput -join ' ')"; $funnelConfigured = $false }
            } else { if ($funnelConfigured) { Write-Log 'Tailscale offline/logged out; Funnel retry à¦¹à¦¬à§‡à¥¤' }; $funnelConfigured = $false }
        } catch { Write-Log "Tailscale check à¦¬à§à¦¯à¦°à§à¦¥: $($_.Exception.Message)"; $funnelConfigured = $false }
    } catch { Write-Log "Monitor error: $($_.Exception.Message)" }
    Start-Sleep -Seconds 20
}


