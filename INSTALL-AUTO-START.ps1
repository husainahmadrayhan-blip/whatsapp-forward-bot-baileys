$ErrorActionPreference = 'Stop'
$taskName = 'BDRIS-V153-AutoStart'
$projectRoot = $PSScriptRoot
$runner = Join-Path $projectRoot 'AUTO-START-BDRIS.bat'
$launcher = Join-Path $projectRoot 'RUN-ALL-WINDOWS.bat'

if (!(Test-Path -LiteralPath $runner) -or !(Test-Path -LiteralPath $launcher)) {
    throw 'Required startup files are missing. Keep this installer in the BDRIS project root.'
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principalCheck = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principalCheck.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (!$isAdmin) {
    Write-Host '[INFO] Requesting Administrator permission once to register the Windows startup task...'
    $args = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    Start-Process -FilePath 'powershell.exe' -ArgumentList $args -Verb RunAs -Wait
    exit 0
}

$user = $identity.Name
$actionArgs = '/d /c ""' + $runner + '" --run"'
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\cmd.exe" -Argument $actionArgs -WorkingDirectory $projectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Delay = 'PT30S'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$description = 'Starts BDRIS V153 after this Windows account automatically signs in. Uses the existing project folder, WhatsApp session and fixed ports.'
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $taskPrincipal -Description $description -Force | Out-Null

$task = Get-ScheduledTask -TaskName $taskName
if (!$task -or $task.State -eq 'Disabled') { throw 'Scheduled Task was not registered correctly.' }
Write-Host "[OK] Task registered: $taskName"
Write-Host "[OK] Trigger: At logon for $user (Windows auto-sign-in loads Desktop first)."
Write-Host '[OK] Startup delay: 30 seconds.'
Write-Host '[INFO] Starting the task now for an immediate test...'
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 3
$info = Get-ScheduledTaskInfo -TaskName $taskName
Write-Host ('[INFO] Last task result: 0x{0:X8}' -f ([uint32]$info.LastTaskResult))
Write-Host "[INFO] Project: $projectRoot"
Write-Host '[INFO] Detailed startup log: logs\windows-autostart.log'
