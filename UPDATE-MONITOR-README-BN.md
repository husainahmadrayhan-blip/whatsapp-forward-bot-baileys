# Visual Update Monitor (Bangla)

এই আপডেটে দুটি পৃথক UI Monitor যোগ করা হয়েছে:

1. **V5 Bot Control Panel**: `index.html`-এ `◈ আপডেট মনিটর` মেনু।
2. **React Parser UI**: React source UI-তে Update Monitor section এবং production `dist/index.html`-এ compact floating monitor।

## কী দেখাবে
- Present: baseline-এ থাকা feature বর্তমান feature inventory-তেও আছে।
- Added: বর্তমান inventory-তে নতুন feature আছে।
- Missing: baseline-এ ছিল, বর্তমান inventory-তে নেই।
- Change History: version বা feature inventory পরিবর্তনের রেকর্ড।

## Baseline কীভাবে কাজ করে
প্রথমবার সংশ্লিষ্ট UI খোলার সময় তার বর্তমান feature inventory browser-এর `localStorage`-এ baseline হিসেবে সংরক্ষিত হয়। React UI ও Bot Control-এর baseline আলাদা। পরবর্তী build-এ version বা feature ID বদলালে UI-তে Added/Missing এবং History দেখা যাবে। ইচ্ছাকৃতভাবে নতুন baseline নিতে সংশ্লিষ্ট UI-র **বর্তমান Version-কে Baseline করুন** বোতাম ব্যবহার করুন।

## নতুন ফিচার যোগ/বাদ দেওয়ার নিয়ম
কোনো feature বাস্তবে যোগ বা বাদ দিলে সংশ্লিষ্ট feature inventory-ও আপডেট করতে হবে:
- React: `V153-Engine/react-parser/main.jsx`-এর `UPDATE_FEATURES`
- Bot: `index.html`-এর `BOT_FEATURES`
- দুই UI-র version string এবং `UPDATE-MONITOR-MANIFEST.json`

## সীমাবদ্ধতা
এই Monitor ঘোষিত feature inventory তুলনা করে। এটি নিজে থেকে arbitrary source-code semantic diff বা live WhatsApp runtime health test করে না। Runtime behavior নিশ্চিত করতে আলাদা automated tests এবং বাস্তব environment check প্রয়োজন।


## Build error repair

`react-parser/main.jsx`-এর `clearData`, `edit`, `toggleNameQuote`, `json` এবং source-line evidence block আগের অক্ষত source থেকে পুনরুদ্ধার করা হয়েছে। `UpdateMonitor`-কে function body থেকে সরিয়ে App-এর JSX render tree-তে component হিসেবে বসানো হয়েছে।
