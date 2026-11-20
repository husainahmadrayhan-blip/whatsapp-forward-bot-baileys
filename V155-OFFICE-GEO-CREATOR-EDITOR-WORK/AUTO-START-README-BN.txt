BDRIS V337 / V153 - PC BOOT AUTO START
=====================================

আপনার Windows PC-তে যদি চালু করার পর কোনো Username/Password না চেয়ে সরাসরি Desktop আসে,
তাহলে Windows-এর Auto sign-in ইতিমধ্যে কাজ করছে। এই প্যাকেজের Scheduled Task Desktop session
শুরু হওয়ার পর Bot চালু করবে। আলাদা Windows Password তৈরি বা BAT-এ Password সংরক্ষণ করা হয় না।

সেটআপ:
1. ZIP Extract করে সম্পূর্ণ প্রজেক্ট Root Folder-এ রাখুন।
2. SETUP-PC-BOOT-AUTO-START.bat চালান।
3. Windows UAC অনুমতি চাইলে Yes দিন। কোনো Password সেট করতে বলা হবে না, যদি আপনার Windows
   অ্যাকাউন্টে Administrator অনুমতি থাকে এবং UAC কেবল সম্মতি চায়।
4. Task Scheduler-এ BDRIS-V153-AutoStart নামে Task তৈরি হবে।
5. এটি বর্তমান Windows User-এর AtLogOn trigger-এ চলবে। PC-তে Auto sign-in থাকলে Desktop-এ
   ঢোকার পর নিজে থেকে Bot চালু হবে।

কী চালু হবে:
- AUTO-START-BDRIS.bat Internet প্রস্তুত হওয়া পর্যন্ত অপেক্ষা করবে।
- তারপর RUN-ALL-WINDOWS.bat চালাবে।
- বিদ্যমান নির্দিষ্ট Port ব্যবহার করবে; বিকল্প Port নির্বাচন করবে না।
- লগ: logs\windows-autostart.log

Windows যদি এখনও Sign-in স্ক্রিন দেখায়:
- Win+R চাপুন, netplwiz লিখে Enter দিন।
- আপনার Windows account-এর জন্য automatic sign-in অপশন Windows-এ উপলব্ধ থাকলে সেটি চালু করুন।
- Windows Hello / policy কারণে অপশন না থাকলে Windows Settings-এ সংশ্লিষ্ট sign-in requirement দেখুন।
- নিরাপত্তার কারণে এই BAT স্বয়ংক্রিয়ভাবে Registry-তে Password লিখবে না বা Windows security bypass করবে না।

আনইনস্টল:
INSTALL-AUTO-START.bat --uninstall

সীমাবদ্ধতা:
- PC বন্ধ বা Sleep-এ থাকলে Bot চলবে না।
- PC চালু হওয়ার পর Windows Desktop session শুরু হতে হবে।
- প্রথমবার WhatsApp QR চাইলে একবার scan করে Session সংরক্ষণ করতে হবে।
- Port conflict হলে অন্য Port নেওয়া হবে না; logs দেখুন।
- Windows/PC-তে সরাসরি পরীক্ষা করে নিতে হবে।
