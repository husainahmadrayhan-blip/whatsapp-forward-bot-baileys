ব্যবহার:
1. এই BAT ফাইলটি আপনার WhatsApp bot project folder-এ রাখুন, যেখানে index.js ও package.json আছে।
2. BAT-এ double-click করুন।
3. Bot চালু হলে WhatsApp থেকে শুধু একটি /make পাঠান।
4. 20-30 সেকেন্ড অপেক্ষা করুন।
5. CMD-তে CTRL+C চাপুন।
6. BAT নিজে diagnostic TXT খুলবে।
7. সেই TXT ফাইলটি আমাকে দিন।

এই BAT কোনো source code পরিবর্তন করে না। এটি শুধু:
- Node/npm version
- whatsapp-web.js version
- client.initialize() কতবার আছে
- message/message_create listener কতগুলো আছে
- ready/disconnected/change_state/authenticated listener
- LocalAuth/session folder
- Chrome/Chromium process
- সম্পূর্ণ startup/runtime log
সংগ্রহ করে।

গুরুত্বপূর্ণ: BAT অবশ্যই project folder-এর ভিতরে রাখতে হবে।
