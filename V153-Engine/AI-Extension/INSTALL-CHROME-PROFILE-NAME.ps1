$ErrorActionPreference = 'Stop'
$hostName = 'com.rt.bdris_profile_name'
$extensionId = Read-Host 'Chrome Extensions page থেকে AI Extension ID দিন'
if ($extensionId -notmatch '^[a-p]{32}$') { throw 'ভুল Extension ID। chrome://extensions থেকে ৩২ অক্ষরের ID কপি করুন।' }
$base = Split-Path -Parent $MyInvocation.MyCommand.Path
$source = Join-Path $base 'native-profile-host.cs'
$install = Join-Path $env:LOCALAPPDATA 'BDRIS-AutoFill\NativeProfileHost'
New-Item -ItemType Directory -Force -Path $install | Out-Null
$exe = Join-Path $install 'bdris-profile-host.exe'
Add-Type -TypeDefinition (Get-Content -Raw -Encoding UTF8 $source) -Language CSharp -ReferencedAssemblies 'System.Management.dll','System.Web.Extensions.dll' -OutputAssembly $exe -OutputType ConsoleApplication
$manifest = [ordered]@{ name=$hostName; description='BDRIS Chrome profile display name bridge'; path=$exe; type='stdio'; allowed_origins=@("chrome-extension://$extensionId/") }
$manifestPath = Join-Path $install 'com.rt.bdris_profile_name.json'
$manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding ASCII $manifestPath
$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Force -Path $regPath | Out-Null
Set-Item -Path $regPath -Value $manifestPath
Write-Host "Native Profile Name Host installed: $manifestPath" -ForegroundColor Green
Write-Host 'এখন Chrome Extension Reload করুন এবং Bot Restart করুন।'
