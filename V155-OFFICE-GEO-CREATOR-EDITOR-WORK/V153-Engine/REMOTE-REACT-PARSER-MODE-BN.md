# Remote React Parser Mode (Tailscale Funnel :10000)

## Architecture
- V155 Main Bot ও Baileys socket Bot PC-তেই থাকে।
- Format Classification/JSON Parsing সরাসরি Remote React Parser API-তে যায়।
- V153 Playwright/BDRIS command engine Bot PC-তে আলাদা IPC worker হিসেবে থাকে; এটি Remote React Parser UI-এর কাজ নয়।
- Bot startup V153 worker Ready হওয়ার জন্য অপেক্ষা করে না। V153 command এলে lazy attach/retry হয়।
- Remote Parser বন্ধ থাকলে parsing request fail/retry হবে; WhatsApp Bot চলতে থাকবে।

## Bot PC `.env`
```env
REACT_PARSER_URL=https://desktop-18jqpvf.tail3c7dea.ts.net:10000
USE_REMOTE_REACT=1
REACT_PARSER_API_TOKEN=একই-দীর্ঘ-random-secret
```

## Remote Parser host environment
Remote React Parser-এর `server.py` চালানোর environment-এ একই token দিতে হবে এবং server-কে Funnel-এর জন্য listen করাতে হবে:
```powershell
$env:DEPLOY_MODE='1'
$env:HOST='0.0.0.0'
$env:PORT='10000'
$env:REACT_PARSER_API_TOKEN='একই-দীর্ঘ-random-secret'
py -3 server.py
```
Tailscale Funnel-কে ওই host-এর TCP port 10000-এ forward করতে হবে। Token ছাড়া `/api/parse` এবং `/api/local-ai-config` remote থেকে ব্যবহার করা যাবে না। Admin, API-key management ও Review-store mutation endpoints loopback-only থাকবে।

## Expected logs
- `[REACT PARSER CLIENT] mode=REMOTE origin=https://desktop-18jqpvf.tail3c7dea.ts.net:10000`
- V153 worker: `[V155 V153 WORKER] ...` এবং ready PID log।

## Important limitation
Remote React Parser শুধু parse/classify API দেয়। Playwright/BDRIS automation এবং WhatsApp socket proxy Bot PC-র V153 engine-এ থাকে; এগুলোকে remote React UI URL একা প্রতিস্থাপন করে না।
