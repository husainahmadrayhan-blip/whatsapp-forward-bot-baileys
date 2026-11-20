# V155 Queue Monitor & Manual Clear Fix

## নতুন সুবিধা
- React Parser-এর একই localhost UI থেকে `V153 Queue Monitor` খুলবে।
- Queue Monitor প্রতি ৩ সেকেন্ডে Active, Waiting, Capacity ও Free RAM দেখায়।
- Running/Starting session এবং FIFO Waiting Queue আলাদা তালিকায় দেখায়।
- UI-এর `সব Waiting Queue Clear` শুধু pending FIFO entries মুছে দেয়। Active Set, Running BrowserContext বা Running application বন্ধ করে না।
- WhatsApp Bot-এর `/clear` command কেবল নিজের WhatsApp account থেকে পাঠানো Owner message হলে কাজ করে। অন্য ব্যবহারকারীর `/clear` উপেক্ষা করা হয়।
- `/clear` একই pending-only clear function ব্যবহার করে; Running application অপরিবর্তিত থাকে।

## ব্যবহার
1. V155-এর স্বাভাবিক `RUN-ALL-HEADLESS.bat` দিয়ে Bot ও V153 চালু করুন।
2. React Parser খুলুন: `http://127.0.0.1:62529/index.html?v=337`
3. নিচের ডান পাশে `V153 Queue Monitor` লিংক চাপুন; অথবা সরাসরি `http://127.0.0.1:62529/queue-monitor` খুলুন।
4. WhatsApp Owner account থেকে `/clear` পাঠালে সব Waiting Queue মুছে যাবে।

## নিরাপত্তা ও আচরণ
- Queue clear করলে queued requests আর স্বয়ংক্রিয়ভাবে শুরু হবে না; এগুলো বাতিল হবে। সংশ্লিষ্ট V153 workflow audit record-এ `cancelled` হবে, profile lease ছেড়ে দেবে, এবং user-কে পুনরায় ঠিকানা নির্বাচন করে শুরু করতে বলা হবে।
- Active/Running/Starting sessions clear করা হয় না।
- Shutdown-এর সময়ই `clearAll()` ব্যবহৃত হয়; manual clear-এ `clearPending()` ব্যবহৃত হয়।
- Queue API `127.0.0.1`-এ সীমাবদ্ধ; React UI-এর queue status/clear endpoint-ও শুধু local PC client-কে অনুমতি দেয়।
- এই আপডেটে Queue control ও visibility যোগ হয়েছে; Windows-এ live WhatsApp/BDRIS run আলাদাভাবে যাচাই করতে হবে।
