$ErrorActionPreference = 'Stop'
$Port = 10059
$HttpsPort = 10000
$Tailscale = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if (-not $Tailscale) {
  $candidate = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path $candidate) { $Tailscale = $candidate }
}
if (-not $Tailscale) { throw 'tailscale.exe পাওয়া যায়নি। Tailscale install করুন।' }

Write-Host 'Checking local secure Review Proxy...'
$listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $listener) {
  Write-Warning '10059 এখনো LISTEN করছে না। আগে RUN-BOT চালু করুন। Funnel mapping সেট হবে, কিন্তু Bot/Proxy চালু না হওয়া পর্যন্ত Review page খুলবে না।'
}

# Start the Windows service if it is stopped, then wait for BackendState=Running.
try { Start-Service -Name 'Tailscale' -ErrorAction Stop } catch { Write-Host '[INFO] Tailscale service start request:' $_.Exception.Message }
$ready = $false
$state = $null
for ($i = 1; $i -le 36; $i++) {
  try {
    $json = & $Tailscale status --json 2>$null
    if ($LASTEXITCODE -eq 0 -and $json) {
      $state = ($json | ConvertFrom-Json)
      if ($state.BackendState -eq 'Running' -and $state.Self.DNSName) { $ready = $true; break }
    }
  } catch { }
  Write-Host "Waiting for Tailscale service... ($i/36)"
  Start-Sleep -Seconds 5
}
if (-not $ready) { throw "Tailscale Ready হয়নি। BackendState=$($state.BackendState). Tailscale app খুলে sign-in/connection ঠিক করুন।" }

Write-Host "Mapping Tailscale Funnel HTTPS :$HttpsPort -> http://127.0.0.1:$Port"
$configured = $false
for ($attempt = 1; $attempt -le 6; $attempt++) {
  & $Tailscale funnel --bg "--https=$HttpsPort" "http://127.0.0.1:$Port"
  if ($LASTEXITCODE -eq 0) { $configured = $true; break }
  Write-Warning "Funnel attempt $attempt/6 failed. Retrying in 10 seconds..."
  Start-Sleep -Seconds 10
}
if (-not $configured) { throw 'Funnel setup 6 বার চেষ্টা করেও ব্যর্থ। Tailscale Funnel permission/admin approval পরীক্ষা করুন।' }

$state = (& $Tailscale status --json | ConvertFrom-Json)
$dns = ([string]$state.Self.DNSName).TrimEnd('.')
if ($dns) { Write-Host "Review base URL: https://$dns`:$HttpsPort" -ForegroundColor Green }
else { Write-Warning 'Funnel configured, কিন্তু DNSName পাওয়া যায়নি। tailscale status --json পরীক্ষা করুন।' }
Write-Host 'WhatsApp review link হবে: https://HOSTNAME:10000/?review=TOKEN'
Write-Host 'শুধু 10059 Secure Review Proxy public হবে; 8791/8792/React local থাকবে.'
