# BDRIS Official Submit Response Capture Fix (V153)

## কী পরিবর্তন হয়েছে
- Final submit-এর প্রথম POST response আলাদাভাবে capture হয়, যেমন HTTP 302।
- প্রতিটি same-origin redirect hop-এর method, path, HTTP status, content type, Location, selected response headers, body length এবং sanitized body snippet রাখা হয়।
- Redirect-এর পর HTTP 200 পেলেই success ধরা হয় না। Official success message বা application number না থাকলে status `UNKNOWN` থাকে এবং submit rejected/confirmation missing হিসেবে ফেরত আসে।
- Diagnostics `GET /bot/api/progress`-এর application entry-তে `submitDiagnostics` হিসেবে দেখা যায় এবং stage event-এও পাঠানো হয়।
- Cookie, CSRF, OTP, session token, phone/mobile ও লম্বা পরিচয় নম্বর diagnostic output থেকে redact করা হয়।
- Cross-origin redirect follow করা হয় না, যাতে session cookie অন্য origin-এ না যায়।

## কীভাবে পরীক্ষা করবেন
1. নতুন ZIP extract করে আগের Server folder-এর backup রাখুন।
2. Server চালু করে একটি test application submit করুন।
3. `GET /bot/api/progress` response-এ সংশ্লিষ্ট application-এর `submitDiagnostics` দেখুন।
4. `redirectChain[0]` হলো original POST response; পরের item-গুলো redirect response।
5. `result` `CONFIRMED` হবে কেবল parser official success message/application number পেলে। অন্যথায় `UNKNOWN`।

## Test ফলাফল
- JavaScript syntax check: PASS
- Submit response capture mock scenarios: PASS (2)
- BDRIS API contract test: PASS
- API bridge test: PASS (14/14)
- V153 API-only integration test: PASS
- Document mapping test: PASS (10 assertions)

**সীমাবদ্ধতা:** এগুলো local/mock tests। BDRIS live server-এ বাস্তব আবেদন submit করে যাচাই করা হয়নি।
