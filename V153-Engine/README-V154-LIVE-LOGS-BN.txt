V154 LIVE LOGS - বাংলা নির্দেশনা

১) RUN-ALL-WINDOWS.bat দিয়ে সিস্টেম চালালে আলাদা V154 LIVE LOGS Terminal Window খুলবে। এখানে Bot, WhatsApp, Review এবং Playwright-এর লগ চলতে থাকবে।
২) ব্রাউজারে http://127.0.0.1:8792/logs খুললে Live Logs Viewer পাওয়া যাবে।
৩) প্রথমবার Token চাইলে V153-Engine\dashboard-access-token.local ফাইলের সম্পূর্ণ লেখা কপি করে Token ঘরে দিন। Token কাউকে দেবেন না।
৪) Refresh চাপুন অথবা Auto: ON করলে প্রতি ২ সেকেন্ডে লগ আপডেট হবে। Filter ঘরে ERROR, PLAYWRIGHT, REVIEW, REACTION লিখে নির্দিষ্ট লগ খুঁজতে পারবেন।
৫) Copy বা Download দিয়ে লগ আমাকে পাঠাতে পারবেন।
৬) মূল লগ ফাইল: V153-Engine\logs\v154-runtime.log
৭) Detached Headless Playwright Host-ও একই লগ ফাইলে লিখবে।

নিরাপত্তা: Dashboard API token-protected এবং Gateway কেবল 127.0.0.1-এ bind করা। Token বা log file পাবলিকভাবে শেয়ার করবেন না; লগে ব্যক্তিগত তথ্য থাকতে পারে।
