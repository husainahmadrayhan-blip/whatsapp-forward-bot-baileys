V155 ONE-CLICK HEADLESS START

ব্যবহার:
1. ZIP Extract করুন।
2. প্রথমবার ইন্টারনেট চালু রাখুন; প্রয়োজনীয় npm dependency এবং Chromium runtime install হবে।
3. RUN-ALL-HEADLESS.bat ডাবল-ক্লিক করুন।
4. V5 Main Bot window-তে WhatsApp QR/connection status দেখুন। আগে link করা auth থাকলে একই session ব্যবহার হবে।
5. WhatsApp connected হলে V5 Bot নিজে V153 Engine-কে IPC দিয়ে attach করবে এবং Playwright Chromium headless-এ চালিয়ে প্রস্তুত করবে। এই warmup শেষ না হওয়া পর্যন্ত V153 READY দেখাবে না।

কোন সার্ভারগুলো চালু হয়:
- Make-Server: 127.0.0.1:3000
- Make-Original-Server: 127.0.0.1:3001
- V153 React Parser API/UI: 127.0.0.1:62529
- V5 Main WhatsApp Bot: index.js
- V153 Engine + Playwright Worker: WhatsApp connected হওয়ার পর V5 Bot-এর child process হিসেবে pre-attach; প্রথম BDRIS command-এর আগেই Chromium warmup সম্পন্ন

Browser policy:
- কোনো visible Chrome window বা dashboard auto-open হবে না।
- React Parser NO_BROWSER=1 দিয়ে চলে।
- Make Server Puppeteer headless mode ব্যবহার করে।
- V153 Playwright Chromium headless mode-এ Bot startup-এর সময়ই launch ও connect হয়।
- গুরুত্বপূর্ণ: BDRIS ওয়েব অটোমেশনের জন্য Chromium browser engine runtime প্রয়োজন; কিন্তু Chrome GUI/browser window খুলে রাখতে হয় না।

নিরাপত্তা:
- Existing auth_info_baileys বা WhatsApp session reset/delete করা হয় না।
- Fixed port conflict হলে launcher থেমে যায়; অন্য port নেয় না এবং unknown process kill করে না।
- V5 Main Bot-ই একমাত্র Baileys WhatsApp login owner; V153 দ্বিতীয় login করে না।
- একসঙ্গে একবারই RUN-ALL-HEADLESS.bat চালাবেন।
