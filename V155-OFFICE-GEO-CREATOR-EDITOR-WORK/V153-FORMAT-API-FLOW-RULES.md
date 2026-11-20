# V153 Format → API → JSON Flow Rules

এই নথিটি `v333-entry-test-ALL-CHAT-UPDATES-FIXED.zip`-এর বিদ্যমান Format Parsing flow
সংরক্ষণের জন্য। এটি কোনো runtime configuration পরিবর্তন করে না।

## 1–8: Format Parsing-এর নিয়ম

1. WhatsApp-এর Baileys `messages.upsert` event Format message গ্রহণ করবে।
2. Session-এর state `react-format` হলে মূল message text অপরিবর্তিতভাবে `session.raw`-তে রাখা হবে।
3. Format গ্রহণের সঙ্গে সঙ্গে document intake চালু হবে: `preReviewDocuments=true`,
   `collageEligible=true`, `state='collecting-documents'` এবং `parserPending=true`।
   Parse চলার সময় আসা Document এই application session-এর জন্য গ্রহণ/queue করা যাবে।
4. Bot `V153-Engine/src/react-application.js`-এর `requestParser(session.raw, ...)` কল করবে।
5. `requestParser()` প্রথমে `localOrigin()` দিয়ে সঠিক Local React Parser-এর Health/Version/
   installation identity যাচাই করে। এরপর `ai_provider_gateway.js`-এর `runTask({task:'format'})`
   live AI settings অনুযায়ী নির্বাচিত Provider এবং configured fallback order নির্ধারণ করে।
   **এই ZIP-এর requestParser সরাসরি `/api/local-ai-config` পড়ে না।**
6. Bot `POST <local-parser-origin>/api/parse`-এ মূল `raw` Format, `provider`, `apiKey`,
   `traceId` এবং `addressMode` পাঠাবে।
7. `V153-Engine/react-parser/server.py`-এর Python Parser Request গ্রহণ করে নির্বাচিত
   AI Provider-এর মাধ্যমে JSON তৈরি ও যাচাই করবে। AI Provider ব্যর্থ হলে বিদ্যমান
   source-anchored Local Rules fallback চলবে; উৎসে নেই এমন personal data অনুমান করা যাবে না।
8. Bot response যাচাই করে `session.parserResult`, `session.parserOrigin`,
   `session.parserCookie` এবং `session.data` সংরক্ষণ করবে; `parserPending=false` করে
   পরবর্তী document/review flow চালাবে। Parse ব্যর্থ হলে pending flag পরিষ্কার করে error জানাবে।

## Performance এবং Tab সংক্রান্ত সংরক্ষণনীতি

- এই ZIP-এর বর্তমান CPU/RAM ব্যবহার বা concurrency আচরণ কমানোর জন্য কোনো নতুন limit যোগ করা হবে না।
- Verify Worker-এর বর্তমান সর্বোচ্চ ৬ এবং Verify Tab-এর বর্তমান default ৬ অপরিবর্তিত থাকবে।
- Chrome Tab সংখ্যা কমানো, Global Parser Queue দিয়ে throughput কমানো, অথবা AI Provider-কে
  অপ্রয়োজনীয়ভাবে serial করা হবে না।
- CPU/RAM বেশি ব্যবহার হলেও যদি বর্তমান কাজ দ্রুত সম্পন্ন হয়, সেই performance আচরণ সংরক্ষণ করতে হবে।
- বিদ্যমান `uploadLocks`, `readyQueues`, `activeDocuments`, Chrome profile lease এবং
  `ThreadingHTTPServer` আচরণ অপরিবর্তিত থাকবে।
- এই নথি যোগ করার ফলে কোনো API route, session state, provider selection, timeout, worker,
  tab, Chrome profile বা application logic পরিবর্তিত হয় না।

## Version

এই ZIP-এর Bot ও Parser-এর বিদ্যমান version যেমন আছে তেমনই থাকবে। শুধু এই নিয়ম সংরক্ষণের
জন্য v337/v340 version পরিবর্তন বা মিশ্রণ করা হচ্ছে না।
