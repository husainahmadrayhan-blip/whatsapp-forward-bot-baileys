$ErrorActionPreference = 'Continue'
$monitorMutex = New-Object System.Threading.Mutex($false, 'Global\BDRISParserTailscaleMonitor')
if (-not $monitorMutex.WaitOne(0)) { exit 0 }
$ParserDir = $PSScriptRoot
$Port = 62829
$LogDir = Join-Path $ParserDir 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'auto-start.log'
function Write-Log([string]$Message) {
    Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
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
if (-not $python) { Write-Log 'ERROR: Python 3 Ã Â¦ÂªÃ Â¦Â¾Ã Â¦â€œÃ Â§Å¸Ã Â¦Â¾ Ã Â¦Â¯Ã Â¦Â¾Ã Â§Å¸Ã Â¦Â¨Ã Â¦Â¿Ã Â¥Â¤'; exit 1 }
Write-Log "Auto-start monitor চালু; Python=$python; public access via Unified Gateway."
$serverProcess = $null
$funnelConfigured = $false
while ($true) {
    try {
        $health = $null
        try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 } catch {}
        if (-not $health -or $health.ok -ne $true) {
            $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($listener) {
                Write-Log "ERROR: Port $Port Ã Â¦â€¦Ã Â¦Â¨Ã Â§ÂÃ Â¦Â¯ process Ã Â¦Â¬Ã Â§ÂÃ Â¦Â¯Ã Â¦Â¬Ã Â¦Â¹Ã Â¦Â¾Ã Â¦Â° Ã Â¦â€¢Ã Â¦Â°Ã Â¦â€ºÃ Â§â€¡; Parser health Ã Â¦ÂªÃ Â¦Â¾Ã Â¦â€œÃ Â§Å¸Ã Â¦Â¾ Ã Â¦Â¯Ã Â¦Â¾Ã Â§Å¸Ã Â¦Â¨Ã Â¦Â¿Ã Â¥Â¤"
                Start-Sleep -Seconds 20
                continue
            }
            if ($serverProcess -and -not $serverProcess.HasExited) { try { Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue } catch {} }
            $stdout = Join-Path $LogDir 'parser.stdout.log'
            $stderr = Join-Path $LogDir 'parser.stderr.log'
            $env:HOST = '127.0.0.1'
            $env:PORT = [string]$Port
            $env:DEPLOY_MODE = '0'
            $env:NO_BROWSER = '1'
            $projectRoot = Split-Path (Split-Path $ParserDir -Parent) -Parent
            $platformEnvFile = Join-Path (Split-Path $projectRoot -Parent) 'unified-service-platform\.env'
            $internalKeyLine = Get-Content -LiteralPath $platformEnvFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^PLATFORM_INTERNAL_KEY=' } | Select-Object -First 1
            if ($internalKeyLine) {
                $keyPrefix = 'PLATFORM_INTERNAL_KEY='
                $env:PLATFORM_INTERNAL_KEY = $internalKeyLine.Substring($keyPrefix.Length).Trim().Trim('"').Trim("'")
            }
            $env:PLATFORM_API_ORIGIN = 'http://127.0.0.1:3400'
            # Share the private Bot<->React Parser bearer token without logging it.
            $botEnvFile = Join-Path (Split-Path $projectRoot -Parent) 'whatsapp-forward-bot-baileys\.env'
            $parserTokenLine = Get-Content -LiteralPath $botEnvFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^REACT_PARSER_API_TOKEN=' } | Select-Object -First 1
            if ($parserTokenLine) {
                $tokenPrefix = 'REACT_PARSER_API_TOKEN='
                $parserToken = $parserTokenLine.Substring($tokenPrefix.Length).Trim().Trim('"').Trim("'")
                if ($parserToken.Length -ge 32) { $env:REACT_PARSER_API_TOKEN = $parserToken }
                else { Write-Log 'ERROR: React Parser API token missing/too short in Bot .env.'; continue }
            } else { Write-Log 'ERROR: React Parser API token missing in Bot .env.'; continue }
            try {
                $serverProcess = Start-Process -FilePath $python -ArgumentList @('server.py') -WorkingDirectory $ParserDir -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
                Write-Log "React Parser process start Ã Â¦â€¢Ã Â¦Â°Ã Â¦Â¾ Ã Â¦Â¹Ã Â§Å¸Ã Â§â€¡Ã Â¦â€ºÃ Â§â€¡; PID=$($serverProcess.Id)"
            } catch { Write-Log "ERROR: Parser start Ã Â¦Â¬Ã Â§ÂÃ Â¦Â¯Ã Â¦Â°Ã Â§ÂÃ Â¦Â¥: $($_.Exception.Message)"; Start-Sleep -Seconds 20; continue }
            $ready = $false
            for ($i=0; $i -lt 30; $i++) {
                Start-Sleep -Seconds 2
                try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3; if ($health.ok -eq $true) { $ready = $true; break } } catch {}
                if ($serverProcess.HasExited) { break }
            }
            if (-not $ready) { Write-Log 'ERROR: Parser 60 Ã Â¦Â¸Ã Â§â€¡Ã Â¦â€¢Ã Â§â€¡Ã Â¦Â¨Ã Â§ÂÃ Â¦Â¡Ã Â§â€¡Ã Â¦Â° Ã Â¦Â®Ã Â¦Â§Ã Â§ÂÃ Â¦Â¯Ã Â§â€¡ healthy Ã Â¦Â¹Ã Â§Å¸Ã Â¦Â¨Ã Â¦Â¿; 20 Ã Â¦Â¸Ã Â§â€¡Ã Â¦â€¢Ã Â§â€¡Ã Â¦Â¨Ã Â§ÂÃ Â¦Â¡ Ã Â¦ÂªÃ Â¦Â° retry Ã Â¦Â¹Ã Â¦Â¬Ã Â§â€¡Ã Â¥Â¤'; Start-Sleep -Seconds 20; continue }
            Write-Log "React Parser healthy; version=$($health.version)"
            $funnelConfigured = $false
        }
        if ($false) {
        # Legacy Funnel configuration intentionally disabled; Gateway is the only public service route.
        try {
            $service = Get-Service -Name 'Tailscale' -ErrorAction SilentlyContinue
            if ($service -and $service.Status -ne 'Running') { Start-Service -Name 'Tailscale' -ErrorAction SilentlyContinue }
            $status = & $tailscale status 2>&1
            if ($LASTEXITCODE -eq 0) {
                $funnelOutput = & $tailscale funnel --bg --https=$FunnelPort "http://127.0.0.1:$Port" 2>&1
                if ($LASTEXITCODE -eq 0) {
                    if (-not $funnelConfigured) { Write-Log "Tailscale Funnel $FunnelPort -> 127.0.0.1:$Port Ã Â¦Â¨Ã Â¦Â¿Ã Â¦Â¶Ã Â§ÂÃ Â¦Å¡Ã Â¦Â¿Ã Â¦Â¤/Ã Â¦Â¸Ã Â§â€¡Ã Â¦Å¸ Ã Â¦Â¹Ã Â§Å¸Ã Â§â€¡Ã Â¦â€ºÃ Â§â€¡Ã Â¥Â¤ $($funnelOutput -join ' ')" }
                    $funnelConfigured = $true
                } else { Write-Log "Funnel setup pending: $($funnelOutput -join ' ')"; $funnelConfigured = $false }
            } else { if ($funnelConfigured) { Write-Log 'Tailscale offline/logged out; Funnel retry Ã Â¦Â¹Ã Â¦Â¬Ã Â§â€¡Ã Â¥Â¤' }; $funnelConfigured = $false }
        } catch { Write-Log "Tailscale check Ã Â¦Â¬Ã Â§ÂÃ Â¦Â¯Ã Â¦Â°Ã Â§ÂÃ Â¦Â¥: $($_.Exception.Message)"; $funnelConfigured = $false }
        }
    } catch { Write-Log "Monitor error: $($_.Exception.Message)" }
    Start-Sleep -Seconds 20
}


