# Hybrid Extraction Lab (Standalone)

এই Lab শুধু পরীক্ষার জন্য। এটি V153 / WhatsApp Bot-এর production parser-এ যুক্ত নয় এবং production ফাইল পরিবর্তন করে না।

## কী পরীক্ষা করবে
1. Local first: LangExtract + Ollama local model.
2. Cloud fallback: Local extraction error হলে বা খুব কম grounded candidate পেলে Gemini fallback (API key থাকলে)।
3. Evidence check: মূল ইনপুটে হুবহু পাওয়া যায় এমন extraction-ই grounded হিসেবে গ্রহণ।
4. JSON output: V153-এর person/father/mother/address কাঠামোর lab copy + raw candidate/evidence।
5. Metrics: mode, provider, latency, grounded candidates এবং fallback usage।

এটি পরীক্ষামূলক scaffold; কোনো accuracy/performance দাবি করা হচ্ছে না। বাস্তব ZIP/text sample দিয়ে চালিয়ে ফল মাপতে হবে।

## Setup
- Python 3.10+ recommended. আপনার PC-তে Python 3.14 আছে; dependency compatibility install করে যাচাই হবে।
- Ollama install/run: https://ollama.com
- SETUP-LOCAL-MODEL.bat একবার চালালে qwen2.5:3b pull হবে (বড় download হতে পারে)।
- INSTALL.bat দিয়ে Python dependencies install করুন।
- .env.example কপি করে .env বানান। Cloud fallback চাইলে GEMINI_API_KEY দিন।
- CHECK-SETUP.bat চালিয়ে Local/Cloud setup status দেখুন।
- RUN.bat চালান।
- নিজের format ZIP পরীক্ষা করতে samples\format-samples.zip নামে রাখুন এবং RUN-ZIP.bat চালান। ZIP-এর .txt/.md/.csv/.json ফাইলগুলো আলাদা করে process হবে।

## Run manually
python main.py --mode hybrid
python main.py --mode local --input samples\sample_bn_01.txt
python main.py --mode cloud --input samples\sample_mixed_02.txt

Input path না দিলে terminal-এ text paste করে শেষে Ctrl+Z, Enter দিন (Windows)।

## Output
প্রতিটি run-এর JSON results folder-এ timestamp সহ জমা হবে। results\latest.json সর্বশেষ ফলাফল।

## বিচার করবেন
- Candidate সঠিক field-এ গেছে কি না
- Evidence মূল লেখার সঙ্গে হুবহু মেলে কি না
- ভুল/কল্পিত তথ্য এসেছে কি না
- Missing field ফাঁকা রেখেছে কি না
- Local বনাম Cloud latency
- Hybrid fallback কতবার হয়েছে

## সীমাবদ্ধতা
- LangExtract-এর Ollama provider custom output_schema সমর্থন করে না; few-shot examples + extraction classes/attributes ব্যবহৃত।
- Full name-কে first/last name-এ অনুমান করে ভাগ করা হবে না। অস্পষ্ট হলে candidate review তালিকায় থাকবে।
- Local model-এর বাংলা সক্ষমতা বাস্তব ইনপুটে যাচাই না হওয়া পর্যন্ত অজানা।
- Cloud fallback-এর জন্য Gemini API key এবং internet প্রয়োজন।
