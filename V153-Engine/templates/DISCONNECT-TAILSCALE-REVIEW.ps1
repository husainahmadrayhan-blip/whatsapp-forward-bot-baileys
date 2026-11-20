$ErrorActionPreference = 'Stop'
$Tailscale = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if (-not $Tailscale) {
  $candidate = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path $candidate) { $Tailscale = $candidate }
}
if (-not $Tailscale) { throw 'tailscale.exe পাওয়া যায়নি।' }
& $Tailscale funnel --https=10000 off
if ($LASTEXITCODE -ne 0) { throw 'Funnel port 8443 বন্ধ করা যায়নি।' }
Write-Host 'Tailscale Funnel :10000 বন্ধ করা হয়েছে।' -ForegroundColor Green
