# Poll / LID Fix

## সমস্যা
Format/Notice Poll পাঠানোর সময় কিছু WhatsApp `@lid` source-এ `message.getChat()`/chat lookup ব্যর্থ হয়ে `FORMAT CONFIRM POLL SEND FAILED` দেখা যাচ্ছিল।

## পরিবর্তন
- Poll পাঠানোর primary path এখন `client.sendMessage(target, poll)`।
- Poll পাঠানোর আগে `message.getChat()` বাধ্যতামূলক নয়।
- `@lid` customer ID থাকলে configured phone mapping বা WhatsApp contact থেকে phone resolve করার চেষ্টা করে।
- Chat object থাকলে fallback হিসেবে ব্যবহার করা হয়।
- শেষ fallback হিসেবে `message.reply(poll)` রাখা হয়েছে।
- Poll error-এ বিস্তারিত কারণ log হবে।
- Poll vote-এর `parentMsgKey` এখন `$1/_serialized` দুই ধরনের WA Web ID ধরতে পারে।
- Format Poll retry-তেও `getChatById()` বাধ্যতামূলক নয়।
- Existing Yes/No Poll এবং destination Poll rules অপরিবর্তিত রাখা হয়েছে।
- Existing DONE/Application/Document rules পরিবর্তন করা হয়নি।

## Regression test
`poll_lid_regression_test.js` এবং `done_poll_update_test.js` PASS করেছে।
