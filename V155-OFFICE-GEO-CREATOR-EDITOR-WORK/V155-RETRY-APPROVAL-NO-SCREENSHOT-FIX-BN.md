# V155 Retry Review / Approve Integration Fix

## কী পরিবর্তন হয়েছে

- `/retry` আর BDRIS Application page-এর screenshot নেয় না এবং screenshot পাওয়া বাধ্যতামূলক নয়।
- `/retry` চালালে Verified JSON ও মূল Format থেকে token-based React Review তৈরি হয়।
- Review তৈরি হওয়ার পর পুরোনো Playwright tab বন্ধ করে application pause করা হয়; OTP/document intake map ও profile lease release করা হয়, কিন্তু prepared/retry documents মুছে ফেলা হয় না।
- React Review-তে explicit Approve না করা পর্যন্ত V153 আবেদন restart করে না।
- Approve হলে server-side Review record-এ final JSON ও মূল Format সংরক্ষিত হয়; V153 poller approved record পেয়ে office-address rules পুনরায় প্রয়োগ করে এবং একই Documents রেখে আবেদন শুরু করে।
- কোনো field পরিবর্তন না করলেও Review-এর original JSON-ই ফেরত আসে এবং Approve-এর পর সেটি ব্যবহার হয়।
- Duplicate Submit এড়াতে completed/application-number/OTP-submit-clicked অবস্থায় `/retry` প্রত্যাখ্যান করা হয়।
- Retry Review আর screenshot reaction-এর ওপর নির্ভর করে না।
- React Approve UI-র client-side বাধ্যতামূলক Birthplace Ward check সরানো হয়েছে; প্রকৃত প্রয়োজনীয় field validation server-এর `review_application_missing()` ও `mandatory_core_missing()`-এ থাকে। Source JSX ও shipped `dist` bundle—দুটিই আপডেট।
- Review store-এর approve/update operation এখন database rowcount দেখে; একই token দ্বিতীয়বার approve করলে সফল বলে ফেরত দেয় না।

## পরিবর্তিত ফাইল

- `V153-Engine/src/index.js`
- `V153-Engine/src/react-application.js`
- `V153-Engine/src/retry-review-regression.test.js`
- `V153-Engine/react-parser/main.jsx`
- `V153-Engine/react-parser/dist/assets/index-Bl4z7SIz.js`
- `V153-Engine/react-parser/review_store.py`

## যাচাই

- Node syntax checks: PASS
- Retry review/approval/restart regression: PASS
- V155 Playwright session queue tests: PASS
- V154 session recovery regression: PASS
- Remote React API regression: PASS
- Manual React startup regression: PASS
- V155 architecture regression: PASS
- Python compile checks for parser/review store: PASS
- Review store create/update/approve/idempotency test: PASS

## সীমাবদ্ধতা

এই পরিবেশে Windows-এর live BDRIS, WhatsApp, Tailscale Funnel ও বাস্তব Playwright profile দিয়ে end-to-end আবেদন চালানো সম্ভব হয়নি। React Parser-এর Vite dependencies ZIP-এ node_modules হিসেবে ছিল না, তাই source JSX ও বর্তমান shipped bundle একই approval guard-এ হাতে sync করা হয়েছে; ব্যবহারকারীর PC-তে স্বাভাবিক dependency install/build workflow দিয়ে পূর্ণ build চালানো যেতে পারে।
