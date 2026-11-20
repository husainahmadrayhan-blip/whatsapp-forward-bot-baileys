# BDRIS Cloud UI ↔ Local Bot Backend (বাংলা)

## Architecture

`Vercel React UI → HTTPS Cloudflare Quick Tunnel → 127.0.0.1:8792 Dashboard Gateway → Local Bot process`

V154 Playwright API `127.0.0.1:8791` সরাসরি Tunnel-এ প্রকাশ করা হয় না। Gateway শুধু `/health`, `/api/dashboard/status`, `/api/application-mappings`, `/api/otp/current` এবং authenticated `POST /api/dashboard/bot/start` প্রকাশ করে।

## Local PC setup

1. Bot folder-এ `npm install` সম্পন্ন করুন।
2. `src/index.js` চালু করুন, যেমন `npm start`।
3. প্রথমবার `dashboard-access-token.local` তৈরি হবে। এটি গোপন রাখুন।
4. `cloudflared` binary না থাকলে Dashboard Tunnel module Windows-এ অফিসিয়াল GitHub Release থেকে download করার চেষ্টা করবে।
5. Console-এ `[DASHBOARD TUNNEL] Public HTTPS URL:` দেখালে সেটি কপি করুন।
6. Vercel UI-তে Connection Settings-এ HTTPS URL এবং token বসিয়ে Connect করুন। Token শুধু বর্তমান browser session-এ রাখা হবে।

## Vercel UI repo settings

- Cloud UI repository-তে runtime Connection Settings form ব্যবহার করুন।
- URL অবশ্যই `https://` দিয়ে শুরু হবে। Quick Tunnel URL বদলালে নতুন URL আবার বসাতে হবে।
- `DASHBOARD_ALLOWED_ORIGINS`-এ আপনার প্রকৃত Vercel origin বসান, তারপর Bot restart করুন।
- `DASHBOARD_API_TOKEN` সেট করলে local token file-এর বদলে সেটিই ব্যবহার হবে। Token কমপক্ষে 32 characters হতে হবে। Vite `VITE_` environment variable-এ কখনো secret রাখবেন না।

## Limitations and safety

- Local PC চালু, Bot process চালু এবং Tunnel চালু না থাকলে Vercel UI Local PC-কে জাগাতে বা process চালু করতে পারবে না। UI trigger কেবল আগে থেকেই চলা local Gateway-তে পৌঁছাতে পারে।
- `/api/dashboard/bot/start` শুধু standalone mode-এ WhatsApp start/reconnect request করে। `V153_EMBEDDED=1` হলে দ্বিতীয় Baileys socket তৈরি না করতে action বন্ধ থাকে। Stop action যোগ করা হয়নি, যাতে reconnect/session lock ভেঙে না যায়।
- React Parser remote execution এই change-এ expose করা হয়নি। বিদ্যমান Parser API-র authentication ও allowed actions যাচাই না করে public করা নিরাপদ নয়।
- Cloudflare Quick Tunnel URL ephemeral; production-এর জন্য named Cloudflare Tunnel ও Access policy ব্যবহার করুন।
