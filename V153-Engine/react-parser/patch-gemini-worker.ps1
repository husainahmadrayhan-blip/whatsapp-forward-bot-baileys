$path = 'C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\gemini-playwright-worker.cjs'
$s = Get-Content -Raw $path
$s = [regex]::Replace($s, "const PROFILE = '[^']+';\r?\nconst CHROME = '[^']+';\r?\nconst PROFILE_ARGS = \[[^\]]+\];", "const CDP_URL = 'http://127.0.0.1:9222';")
$s = [regex]::Replace($s, "context = await chromium\.launchPersistentContext\(PROFILE, \{ headless: false, executablePath: CHROME, args: PROFILE_ARGS, viewport: \{ width: 1280, height: 900 \} \}\);\r?\n    page = context\.pages\(\)\[0\] \|\| await context\.newPage\(\);", "context = await chromium.connectOverCDP(CDP_URL);`r`n    const pages = context.contexts().flatMap(c => c.pages());`r`n    page = pages.find(p => p.url().startsWith('https://gemini.google.com/')) || pages[0] || await context.contexts()[0].newPage();")
Set-Content -Path $path -Value $s -Encoding UTF8
Get-Content $path -TotalCount 15
