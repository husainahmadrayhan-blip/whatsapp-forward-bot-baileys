$ErrorActionPreference = 'Stop'
$reactRoot = $PSScriptRoot
$dist = Join-Path $reactRoot 'dist'
$stage = Join-Path $reactRoot 'dist.__staging'
$pending = Join-Path $reactRoot 'dist.pending'
$backup = Join-Path $reactRoot 'dist.previous'
$hashFile = Join-Path $reactRoot '.react-build-source.sha256'
$pendingHashFile = Join-Path $reactRoot '.react-pending-source.sha256'
$sourceFiles = @('main.jsx','style.css','index.html','vite.config.js','package.json','package-lock.json')

try {
  $parts = foreach ($name in $sourceFiles) {
    $path = Join-Path $reactRoot $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required React source missing: $name" }
    $h = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    "$name`:$h"
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hashBytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($parts -join "`n"))) } finally { $sha.Dispose() }
  $sourceHash = ([BitConverter]::ToString($hashBytes)).Replace('-', '')
  $hasGoodDist = Test-Path -LiteralPath (Join-Path $dist 'index.html') -PathType Leaf

  if ($hasGoodDist -and (Test-Path -LiteralPath $hashFile) -and ((Get-Content -LiteralPath $hashFile -Raw).Trim() -eq $sourceHash)) {
    Write-Output 'UNCHANGED'
    exit 0
  }

  # Reuse a previously built pending release if its source hash still matches.
  $usePending = (Test-Path -LiteralPath (Join-Path $pending 'index.html') -PathType Leaf) -and
                (Test-Path -LiteralPath $pendingHashFile) -and
                ((Get-Content -LiteralPath $pendingHashFile -Raw).Trim() -eq $sourceHash)

  if (-not $usePending) {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    if (-not (Test-Path -LiteralPath (Join-Path $reactRoot 'node_modules/vite/bin/vite.js'))) {
      Write-Host '[REACT] Installing locked React dependencies (npm ci)...' -ForegroundColor Cyan
      Push-Location $reactRoot
      try { & npm.cmd ci; if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE" } }
      finally { Pop-Location }
    }
    Write-Host '[REACT] Building into an isolated staging folder...' -ForegroundColor Cyan
    Push-Location $reactRoot
    try { & npm.cmd run build -- --outDir dist.__staging --emptyOutDir; if ($LASTEXITCODE -ne 0) { throw "Vite build failed with exit code $LASTEXITCODE" } }
    finally { Pop-Location }
    if (-not (Test-Path -LiteralPath (Join-Path $stage 'index.html') -PathType Leaf)) { throw 'Staged dist/index.html was not produced.' }
    # Validate local assets referenced by the staged HTML before publishing.
    $html = Get-Content -LiteralPath (Join-Path $stage 'index.html') -Raw
    foreach ($match in [regex]::Matches($html, '(?:src|href)=["'']([^"'']+)["'']')) {
      $asset = $match.Groups[1].Value
      if ($asset -match '^(https?:|data:|#|//)') { continue }
      $relative = $asset.Split('?')[0].TrimStart('/')
      if ($relative -and -not (Test-Path -LiteralPath (Join-Path $stage $relative) -PathType Leaf)) {
        throw "Staged asset is missing: $asset"
      }
    }
    if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending -Recurse -Force }
    Move-Item -LiteralPath $stage -Destination $pending
    Set-Content -LiteralPath $pendingHashFile -Value $sourceHash -Encoding ASCII
  }

  # Never replace static assets while a client has an established connection to the Dashboard.
  $connections = @()
  try { $connections = @(Get-NetTCPConnection -LocalPort 62529 -State Established -ErrorAction SilentlyContinue) } catch {}
  if ($connections.Count -gt 0 -and $hasGoodDist) {
    Write-Host '[REACT] Active Dashboard connection detected. Keeping the current UI live; the verified update is staged for the next idle startup.' -ForegroundColor Yellow
    Write-Output 'DEFERRED'
    exit 0
  }

  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  $hadDist = Test-Path -LiteralPath $dist
  if ($hadDist) { Move-Item -LiteralPath $dist -Destination $backup }
  try {
    Move-Item -LiteralPath $pending -Destination $dist
    Set-Content -LiteralPath ($hashFile + '.tmp') -Value $sourceHash -Encoding ASCII
    Move-Item -LiteralPath ($hashFile + '.tmp') -Destination $hashFile -Force
    if (Test-Path -LiteralPath $pendingHashFile) { Remove-Item -LiteralPath $pendingHashFile -Force }
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  } catch {
    if (Test-Path -LiteralPath $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
    if ($hadDist -and (Test-Path -LiteralPath $backup)) { Move-Item -LiteralPath $backup -Destination $dist }
    throw
  }
  Write-Host '[REACT] New verified UI published. Fixed Dashboard process and port were not restarted.' -ForegroundColor Green
  Write-Output 'PUBLISHED'
  exit 0
} catch {
  Write-Host "[REACT BUILD] $($_.Exception.Message)" -ForegroundColor Red
  if (Test-Path -LiteralPath $stage) { try { Remove-Item -LiteralPath $stage -Recurse -Force } catch {} }
  if ((Test-Path -LiteralPath $dist -PathType Container) -and (Test-Path -LiteralPath (Join-Path $dist 'index.html') -PathType Leaf)) {
    Write-Host '[REACT BUILD] Last known-good Dashboard UI is preserved. Continuing with it.' -ForegroundColor Yellow
    Write-Output 'FALLBACK'
    exit 0
  }
  Write-Output 'FAILED'
  exit 1
}
