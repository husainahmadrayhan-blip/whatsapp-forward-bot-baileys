V153 MANUAL REACT BROWSER MODE

নতুন পদ্ধতি:
1. WhatsApp Bot স্বাভাবিকভাবে ম্যানুয়ালি চালু করুন (আপনার Bot-এর স্বাভাবিক START BAT/command দিয়ে)।
2. Baileys WhatsApp READY হলে Bot নিজে background-এ local React Parser HTTP service চালু করবে; কোনো React আলাদা BAT চালাতে হবে না।
3. Browser-এ নিজে খুলুন: http://127.0.0.1:62529/index.html?v=337
4. এরপর WhatsApp থেকে BDRIS command দিন। V153 Engine প্রথম BDRIS command এ lazy attach হবে।

গুরুত্বপূর্ণ:
- React Parser server Bot-এর startup-এ background-এ চালু হয়, কিন্তু browser auto-open হয় না।
- Browser link manually খোলার জন্য OPEN-REACT-PARSER-MANUAL.bat প্রয়োজন নেই; ফাইলটি সরানো হয়েছে।
- React server start ব্যর্থ হলেও Baileys Bot READY থাকবে; log-এ [REACT MANUAL START ERROR] দেখা যাবে।
- V153 Playwright worker আলাদা BAT দিয়ে চালু হয় না; BDRIS command এলে attach হয়।
- এই পরিবর্তন source-level; Windows machine-এ live BDRIS run পরীক্ষা করা হয়নি।
