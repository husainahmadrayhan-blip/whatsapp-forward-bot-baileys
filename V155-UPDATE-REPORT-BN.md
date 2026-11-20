# V155 আপডেট রিপোর্ট

## কী পরিবর্তন হয়েছে

1. V5.6 Main Bot-ই একমাত্র Baileys/WhatsApp login owner। V153 Engine এখন আলাদা Node process-এ চলে এবং incoming message, reaction, outgoing message ও media operation IPC দিয়ে master Bot-এর socket ব্যবহার করে। দ্বিতীয় WhatsApp login চালু হয় না।
2. V153 Engine-এর Playwright কাজ আরেকটি আলাদা child process-এ চলে। BDRIS-এর দীর্ঘ navigation, fill, upload, OTP বা screenshot operation V5.6 Main Bot-এর event loop-এ চলে না।
3. Playwright Browser Host আলাদা detached Headless Chromium process। প্রতিটি application-এর আলাদা BrowserContext এবং Page থাকে।
4. Make Server `3000` এবং Original Make Server `3001` আলাদা process/window-এ চলে। React Parser `62529` আলাদা Python process; parser-এর জন্য আর random/dynamic port fallback নেই।
5. Main Bot-এর V153 route decision এখন local synchronous cache থেকে হয়। V153 process ধীর হলেও সাধারণ V5.6 message routing শুধু route-check-এর জন্য IPC অপেক্ষা করে না। Active V153 session state child থেকে master-এ mirror হয়।
6. Session admission-এর জন্য FIFO queue যুক্ত হয়েছে। অন্তত ৮টি active slot; RAM/CPU headroom থাকলে ১০ বা ১২টি পর্যন্ত scale করে। অতিরিক্ত request default ৩২টি পর্যন্ত queue-তে অপেক্ষা করে।
7. Logical profile reservation pool ৪৮টি। এগুলো আলাদা Chrome user-data profile নয়, তাই প্রতিটি User-এর জন্য নতুন Chrome window চালু হয় না।
8. Queue থেকে cancel করা এবং startup চলাকালে cancel করা হলে stale BrowserContext/Page তৈরি হতে দেওয়া হয় না।
9. V153 Engine আলাদা করে চালালে দ্বিতীয় WhatsApp login তৈরি হতে পারে, তাই standalone start default-এ block করা হয়েছে। Root V5.6 launcher থেকেই V153 worker auto-start হয়।

## অক্ষত রাখা হয়েছে

- React JSON parsing ও ৬৪ জেলা/ঠিকানা flow
- BDRIS homepage এবং office-selection flow
- Extension-equivalent second `ALL` fill
- Responsive document upload viewport এবং attachment verification
- Preview screenshot
- OTP send, OTP entry ও OTP screenshot
- Submit guard, result verification ও final screenshot
- Single master Baileys socket
- Fixed ports: React `62529`, V153 API `8791`, Dashboard `8792`, Make `3000`, Original Make `3001`

## নতুন/পরিবর্তিত গুরুত্বপূর্ণ ফাইল

- `V153-Engine/src/v153-engine-client.js`
- `V153-Engine/src/v153-engine-worker.js`
- `V153-Engine/src/playwright-worker-client.js`
- `V153-Engine/src/playwright-worker.js`
- `V153-Engine/src/playwright-session-queue.js`
- `V153-Engine/src/playwright-browser-manager.js`
- `V153-Engine/src/v155-ipc-client.test.js`
- `V153-Engine/src/playwright-session-queue.test.js`
- `V153-Engine/src/v155-architecture-regression.test.js`
- `V155-MULTI-USER-ARCHITECTURE-BN.md`

## যাচাই

- JavaScript syntax check: সফল
- V155 queue test: ৮ active slot, FIFO overflow, adaptive scale-up ও release: সফল
- IPC client test: V153 socket proxy, advanced message transport, local route cache, Playwright RPC/event forwarding: সফল
- V154 fresh-session regression: সফল
- Review consent/document regression: সফল
- Dashboard log regression: সফল
- V333/V336/V337 office mapping ও routing regressions: সফল
- ZIP integrity: build শেষে পুনরায় পরীক্ষা করা হবে

## সীমাবদ্ধতা

এই build environment-এ Windows, বাস্তব Baileys session এবং live BDRIS/OTP সংযোগ নেই। তাই ৮টি live BDRIS application একসঙ্গে চালানো, বাস্তব document upload এবং final Submit এখানে পরীক্ষা করা সম্ভব হয়নি। PC-এর RAM/CPU, network এবং BDRIS response time অনুযায়ী বাস্তব concurrency পরিবর্তিত হতে পারে।
