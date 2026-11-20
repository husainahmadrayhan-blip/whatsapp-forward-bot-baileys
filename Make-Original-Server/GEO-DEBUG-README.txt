GEO DEBUG TOOL
==============

উদ্দেশ্য: শুধু District / Upazila AutoFill কেন ব্যর্থ হচ্ছে তা বের করা।

1) GEO-DEBUG-CMD.bat project folder-এর ভিতরে রাখুন।
2) GEO-DEBUG-CMD.bat চালান।
3) CMD window খোলা রাখুন।
4) Browser-এ BDRIS AutoFill চালান।
5) Auto Fill হওয়ার পর CMD-তে "GEO DEBUG" অংশের পুরো লেখা কপি করে আমাকে দিন।

CMD-তে বিশেষভাবে দেখা যাবে:
- কোন source থেকে data এসেছে
- Registration Office / Register Office Location
- eVerify-এর permanent address
- verifyGeo পাওয়া গেছে কি না
- backend-এর upazilaPouroshavaUnion value
- HTML target field আছে কি না
- AutoFill-এর আগে/পরে DOM value
- eVerify allFields-এ District/Upazila/Union/Pouroshava/City সম্পর্কিত rows
- শেষ লাইনে [GEO][FAIL] বা [GEO][OK]

এই tool কোনো existing AutoFill logic পরিবর্তন করে না; শুধু diagnostic report CMD-তে পাঠায়।
