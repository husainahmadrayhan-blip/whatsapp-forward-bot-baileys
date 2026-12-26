# Office Return Image Serial Persistence Fix — 2026-12-15

## উদ্দেশ্য
অফিস থেকে একই কাস্টমারের কাছে একই অফিসের একাধিক ছবি/সার্টিফিকেট ফেরত গেলে সিরিয়াল যেন ১, ২, ৩, ৪ ... ধারাবাহিকভাবে বাড়ে। আগে ২-তে আটকে যাওয়ার সমস্যাটি ঠিক করা হয়েছে।

## নিশ্চিত Root Cause
`nextTargetDeliverySerial()` নতুন কাউন্ট Map-এ সেট করার পর `saveTargetDeliverySerials()` কল করত। Save-এর শুরুতে `loadTargetDeliverySerials()` ডিস্কের পুরোনো কাউন্ট আবার Map-এ বসিয়ে দিত। ফলে মেমরির নতুন কাউন্ট ২ পুরোনো ১ দিয়ে overwrite হয়ে যেত এবং পরেরবারও ২ তৈরি হতো।

## স্থায়ী সংশোধন
`loadTargetDeliverySerials()` এখন ডিস্কের কাউন্ট ও চলমান মেমরির কাউন্টের মধ্যে সর্বোচ্চ মানটি রাখে:

```js
officeTargetDeliveryCounts.set(
    key,
    Math.max(
        Number(officeTargetDeliveryCounts.get(key) || 0),
        Math.floor(num)
    )
);
```

এর ফলে:
- Save করার সময় নতুন in-memory serial আর পুরোনো disk value দিয়ে কমে যাবে না।
- একই অফিস + একই কাস্টমারের সিরিয়াল ধারাবাহিকভাবে বাড়বে।
- আলাদা অফিস/কাস্টমারের আলাদা counter key আগের মতোই থাকবে।
- JSON ফাইলে persistence এবং restart-এর পর load করার নিয়ম বজায় থাকবে।
- বাংলাদেশ সময়ভিত্তিক business-date key এবং 03:00 reset logic অপরিবর্তিত।
- V5 application/submission serial, BDRIS flow, OCR, office matching, delivery routing বা অন্য কোনো serial logic পরিবর্তন করা যাবে না।

## পরিবর্তন-নিষেধ (IMPORTANT — DO NOT MODIFY)
এই fix-এর উদ্দেশ্য ও counter semantics না বুঝে `loadTargetDeliverySerials()`, `saveTargetDeliverySerials()`, `nextTargetDeliverySerial()` বা `officeDeliveryCounterScope()` পরিবর্তন/রিফ্যাক্টর করবেন না। বিশেষ করে load করার সময় Map-এর বর্তমান বড় কাউন্টকে disk-এর ছোট কাউন্ট দিয়ে overwrite করা যাবে না। ভবিষ্যৎ পরিবর্তনের আগে regression test করতে হবে।

## Verification
- `node --check index.js` সফল হয়েছে।
- মূল `index.js` পরিবর্তনের আগে timestamp-সহ backup রাখা হয়েছে: `index.js.backup-20261215-233703`।
- Runtime restart ও live office-image sequence test আলাদাভাবে যাচাই করতে হবে; শুধু syntax check-কে live delivery test হিসেবে ধরা যাবে না।
