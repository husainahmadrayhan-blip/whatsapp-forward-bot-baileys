# V153 Playwright Runner (Migration Preview)

এই প্যাকেজে V153-এর বর্তমান API/WhatsApp/React ফাইল অক্ষত রেখে আলাদা Playwright runner যোগ করা হয়েছে। প্রতি `applicationId`-এর জন্য আলাদা Chromium BrowserContext এবং Page তৈরি হয়। একই Browser process একাধিক isolated application session চালাতে পারে।

## চালু করা

1. Node.js 20 বা তার পরের LTS ব্যবহার করুন।
2. Project folder-এ `npm install` চালান।
3. `npx playwright install chromium` চালান।
4. `.env`-এ প্রয়োজনে লিখুন:
   - `PLAYWRIGHT_PORT=3033`
   - `BDRIS_APPLICATION_URL=https://bdris.gov.bd/br/application`
   - `PW_HEADLESS=false`
   - `PW_MAX_SESSIONS=4`
5. `npm run start:playwright` চালান।
6. Health check: `http://127.0.0.1:3033/health`

## API

- `POST /sessions` body: `{ "applicationId":"...", "profileId":"...", "sessionId":"...", "data":{...}, "addressType":"BIRTHPLACE" }`
- `GET /sessions`
- `POST /sessions/:id/action` body: content-script action message
- `POST /sessions/:id/upload` body: `{ "filePath":"C:/.../document.jpg", "index":"1", "name":"document.jpg", "mime":"image/jpeg" }`
- `DELETE /sessions/:id`

React JSON object অপরিবর্তিতভাবে `data`-তে পাঠানো হয়। `__botSessionKey`, `__botJid` ইত্যাদি metadata-ও মূল object-এ রেখে দেওয়া হয়।

## গুরুত্বপূর্ণ সীমাবদ্ধতা

এটি **সম্পূর্ণ production migration হিসেবে যাচাইকৃত নয়**। পুরোনো Extension-এর content script Playwright page-এ runtime shim দিয়ে চালানো হয়, কিন্তু Chrome Extension-এর background worker পুরোপুরি প্রতিস্থাপিত হয়নি। `BDRIS_DOCUMENT_READY` এখনও পুরোনো V153 document-request queue-এর সঙ্গে সংযুক্ত নয়। তাই WhatsApp document dispatch, end-to-end OTP, দুই-ডকুমেন্ট upload এবং official final-submit success এই runner দিয়ে live BDRIS-এ যাচাই করা হয়নি। এই কারণে final submit স্বয়ংক্রিয়ভাবে trigger করা হয়নি।

Production-এ পুরোনো Extension বন্ধ করে এই runner-কে একমাত্র automation path হিসেবে ব্যবহার করবেন না, যতক্ষণ না document queue ও full application regression test সংযুক্ত/পাস করে। OTP বা ব্যক্তিগত তথ্য log-এ দেবেন না।
