# V155 React Dashboard Startup Fix রিপোর্ট

## শনাক্ত সমস্যা

আগের Windows launcher React server চালুর সময় সরাসরি `py -3 server.py` ব্যবহার করত। যেসব Windows PC-তে Python ইনস্টল আছে কিন্তু Python Launcher (`py.exe`) নেই, সেখানে React Dashboard চালু হতো না। একই সঙ্গে Dashboard-এর Python dependency `psycopg` অনুপস্থিত থাকলে server import পর্যায়েই বন্ধ হয়ে যেতে পারত। Root launcher health check সফল হলেও browser নিজে থেকে খুলত না।

## পরিবর্তন

1. `RUN-ALL-WINDOWS.bat` এখন আগে `py -3` খোঁজে; না পেলে `python` ব্যবহার করে। কোনোটিই না থাকলে স্পষ্ট error দেখায়।
2. React server চালুর আগে `import psycopg` পরীক্ষা করে; dependency না থাকলে `requirements.txt` ইনস্টল করে।
3. React server health check সফল হলে স্বয়ংক্রিয়ভাবে `http://127.0.0.1:62529/index.html?v=337` browser-এ খোলে। Fixed port policy অপরিবর্তিত—অন্য port নির্বাচন করে না।
4. `V153-Engine/react-parser/RUN-LOCAL-WINDOWS.bat`-এও `py`/`python` fallback, dependency check এবং পরিষ্কার error handling যোগ করা হয়েছে।
5. `test_fixed_dashboard_port.py`-তে launcher regression assertions যোগ করা হয়েছে।

## যাচাই

- React launcher regression checks: PASS
- Python compile check (`server.py`, `auth_store.py`): PASS
- `npm run test:v155`: PASS
- `npm run test:v154`: PASS
- ZIP integrity: PASS

এই পরিবেশে Windows GUI/browser এবং ব্যবহারকারীর PC-তে live React launch পরীক্ষা করা সম্ভব হয়নি। নতুন ZIP-এ launcher-এর Python fallback এবং dependency setup সমস্যাগুলো ঠিক করা হয়েছে।

## চালানোর নিয়ম

প্রথমবার `INSTALL-REACT-FAST.bat`, এরপর `RUN-ALL-WINDOWS.bat` চালান। শুধু React Dashboard পরীক্ষা করতে চাইলে `V153-Engine/react-parser/RUN-LOCAL-WINDOWS.bat` চালানো যাবে; এর জন্য আগে React `dist` তৈরি থাকতে হবে।
