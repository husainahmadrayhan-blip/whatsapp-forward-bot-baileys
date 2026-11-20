# Web Control Center v4

## চালু
```bash
node index.js
```

Admin dashboard:
```text
http://127.0.0.1:8787
```

## v4 পরিবর্তন
- ছবির মতো sidebar + top header + statistic cards + recent work table + zone chart layout
- সব menu সহজ বাংলায়
- Office/Zone add/edit
- Global Auto Mapping ID/LID/Group -> Zone add/edit
- Customer Personal ID ও Group ID আলাদা রেখে customer rate edit
- Zone rate edit
- Order list number/name/key/rate/destination/enabled edit/add/delete
- Notice add/edit/delete
- Personal/Group/Format/Application/Document/OTP আলাদা হিসাব
- Zone-wise এবং Customer ID-wise কাজ দেখা
- Runtime Rules edit/test
- সব config key-এর জন্য "সব সেটিংস" editor, যাতে কোড না বদলে configuration পরিবর্তন করা যায়
- Address preset JSON editor
- Configuration backup/restore

## গুরুত্বপূর্ণ
`সব সেটিংস` অংশে একটি config value বদলালে সেটি runtime-overrides.json-এ সংরক্ষিত হয়। Bot restart করলে override আবার load হবে।
