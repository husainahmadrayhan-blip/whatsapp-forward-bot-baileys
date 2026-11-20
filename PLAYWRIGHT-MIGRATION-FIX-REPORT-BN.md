# V153 Playwright Migration Fix Pack

## এই প্যাচে যা ঠিক হয়েছে
- Playwright server-এর `/` route যোগ করা হয়েছে, তাই root-এ `Cannot GET /` আর দেখানোর কথা নয়।
- BrowserContext প্রতি Application আলাদা রাখা হয়েছে।
- `BDRIS_DOCUMENT_READY` event আর drop হয় না; session event log-এ থাকে এবং callback-এ পাঠানো হয়।
- Document input-এ Playwright `setInputFiles()` ব্যবহার করা হয়েছে।
- Navigation-এর পরে content script reinjection-এর ব্যবস্থা যোগ করা হয়েছে।
- CORS preflight support যোগ করা হয়েছে।
- Fixed applicant identity বাদ; আবেদনকারীর প্রকৃত তথ্য JSON থেকে নিতে হবে।

## চালানো
1. `npm install`
2. `npx playwright install chromium`
3. `npm run test:playwright-safety`
4. `npm run start:playwright`
5. `http://127.0.0.1:3033/` অথবা `/health` খুলুন।

## API
- `POST /sessions`
- `GET /sessions`
- `GET /sessions/:id/events`
- `POST /sessions/:id/action`
- `POST /sessions/:id/upload`
- `DELETE /sessions/:id`

## স্পষ্ট সীমাবদ্ধতা
এই প্যাচটি Playwright Runner-এর lifecycle/runtime bridge ঠিক করে। কিন্তু React application-এর বর্তমান production flow-কে সম্পূর্ণভাবে API-only Orchestrator থেকে Playwright endpoint-এ switch করা এবং WhatsApp-এর পুরোনো document-request queue-এর পূর্ণ end-to-end replacement এখানে যাচাই করা হয়নি। Live BDRIS submission test করা হয়নি। তাই এই ZIP-কে verified production migration বলা যাবে না। BDRIS-এর আসল Location ID dropdown cascade থেকেই আসতে হবে; কোনো ID অনুমান করে বসানো হয় না। OTP/Submit-এর আগে ব্যবহারকারীর অনুমোদন বজায় রাখুন।
