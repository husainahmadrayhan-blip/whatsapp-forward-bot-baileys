$worker = 'C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\gemini-playwright-worker.cjs'
$log = 'C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\gemini-worker-supervisor.log'
while ($true) {
  Add-Content $log "[$(Get-Date -Format s)] Starting Gemini worker..."
  node $worker 2>&1 | ForEach-Object { Add-Content $log $_; Write-Output $_ }
  Add-Content $log "[$(Get-Date -Format s)] Worker exited; restarting in 3s."
  Start-Sleep -Seconds 3
}
