# V155: Multi-User Service Architecture

## স্থায়ী Port

- React Parser: `62529`
- V153 API: `8791`
- V153 Dashboard: `8792`
- Make Server: `3000`
- Original Make Server: `3001`
- Secure Review Proxy: `10059`

## আলাদা Process

| সার্ভিস | Process | কাজ |
|---|---|---|
| V5.6 Main Bot | `node index.js` | একমাত্র WhatsApp/Baileys login, incoming routing, Make/V5 workflow |
| V153 Engine | `V153-Engine/src/v153-engine-worker.js` | BDRIS command state, ৬৪ জেলা/ঠিকানা workflow, OTP/document/submit orchestration |
| V153 Playwright Worker | `V153-Engine/src/playwright-worker.js` | Browser Manager, session queue, BDRIS page actions, upload, OTP, screenshot |
| Playwright Browser Host | detached child | Headless Chromium এবং isolated BrowserContext/Page |
| Make Server | `Make-Server/index.js` | Port 3000, আলাদা Make workflow |
| Make Original Server | `Make-Original-Server/index.js` | Port 3001, আলাদা Original Make workflow |
| React Parser | Python child process | React UI থেকে JSON তৈরি |

V153 আলাদা Process হলেও নতুন WhatsApp login নেয় না। V5.6 Main Bot-এর live Baileys socket-এর `sendMessage`, `updateMediaMessage` এবং incoming message/reaction payload IPC দিয়ে আদান-প্রদান হয়। তাই WhatsApp session একটিই থাকে।

## ৮+ User Capacity

- একসঙ্গে অন্তত ৮টি BrowserContext-এর admission slot রাখা হয়েছে।
- PC-তে RAM/CPU headroom থাকলে scheduler ১০ বা ১২টি active context-এ উঠতে পারে।
- ১২টির বেশি বা capacity পূর্ণ হলে Request FIFO Queue-তে থাকবে, Error দিয়ে বাদ যাবে না।
- Default waiting queue ৩২টি; logical profile reservation pool ৪৮টি।
- Queue-তে থাকা User-কে WhatsApp-এ অবস্থান জানানো হয়।
- Slot খালি হলে পরের User স্বয়ংক্রিয়ভাবে শুরু হবে।
- `/cancel` বা cleanup এলে queued request বাদ যাবে; startup চলাকালে cancel হলেও stale page তৈরি হতে দেওয়া হবে না।

## Adaptive Resource Policy

- RAM free ৮ GB বা বেশি এবং CPU load ৮০% এর নিচে হলে ১০টি পর্যন্ত active context।
- RAM free ১২ GB বা বেশি এবং CPU load ৬৫% এর নিচে হলে ১২টি পর্যন্ত active context।
- অন্য অবস্থায় ৮টি active slot বজায় থাকবে এবং অতিরিক্ত request অপেক্ষা করবে।
- CPU utilization OS CPU time থেকে sample করা হয়; Windows-এ `os.loadavg()`-এর ওপর নির্ভর করা হয়নি।
- বাস্তব throughput PC hardware, internet এবং BDRIS latency-এর ওপর নির্ভরশীল।

## Folder Separation

- `V153-Engine/`: V153 workflow, Playwright manager/worker, React parser, templates, tests এবং runtime.
- `Make-Server/`: Port 3000 Make service ও তার assets.
- `Make-Original-Server/`: Port 3001 Original Make service ও তার assets.
- Root `index.js` ও root-level legacy modules: V5.6 Main Bot. এগুলো root-এ রাখা হয়েছে কারণ পুরোনো auth, config, persistent state ও relative file path এই project root-এর সঙ্গে যুক্ত; শুধু folder সাজানোর জন্য সরালে WhatsApp login/state path ভেঙে যাওয়ার ঝুঁকি আছে। নতুন V153 ও Playwright code আলাদা service folder-এ রাখা হয়েছে।

## Preserved Workflow

React JSON, office selection, BDRIS homepage entry, ৬৪ জেলার address logic, document responsive viewport, upload confirmation, Preview, OTP, submit-intent guard, final result verification এবং screenshot code path অক্ষত রাখা হয়েছে। পরিবর্তন করা হয়েছে process boundary, queue admission, resource sampling এবং IPC routing।
