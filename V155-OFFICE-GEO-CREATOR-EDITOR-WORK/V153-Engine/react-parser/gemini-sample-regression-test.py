from gemini_bridge import source_words_match
raw='''বাংলা: মরজিনা আক্তার
English: \u200dMorjina akter
Dob:  01-02-2007

লিঙ্গ: মেয়ে

{পিতার নাম}
 বাংলা: মো: রঙ্গুঁ মিয়া
English: rongo miah

{মাতার নাম}
বাংলা: নেহেরা খাতুন
English:  nehera khatun

{ঠিকানা}
বাসা/হোল্ডিং:
Basa/Holding:
গ্রাম: আড়াইবাড়ী
Vill: araibari
ডাকঘর: কসবা-৩৪৬০
Post Office: kasba-3460
ওয়ার্ড নং: ০৪
উপজেলা:কসবা
Upzila:Kasba
জেলা:\x0cব্রাহ্মণবাড়িয়া
Zilla:Brahmanbaria'''
checks = [
 ('person.nameBn','মরজিনা আক্তার','বাংলা: মরজিনা আক্তার\nEnglish: \u200dMorjina akter'),
 ('person.nameEn','Morjina akter','বাংলা: মরজিনা আক্তার\nEnglish: \u200dMorjina akter'),
 ('father.nameBn','মো: রঙ্গুঁ মিয়া',' বাংলা: মো: রঙ্গুঁ মিয়া\nEnglish: rongo miah'),
 ('father.nameEn','rongo miah',' বাংলা: মো: রঙ্গুঁ মিয়া\nEnglish: rongo miah'),
 ('mother.nameBn','নেহেরা খাতুন','বাংলা: নেহেরা খাতুন\nEnglish:  nehera khatun'),
 ('mother.nameEn','nehera khatun','বাংলা: নেহেরা খাতুন\nEnglish:  nehera khatun'),
 ('person.gender','FEMALE','লিঙ্গ: মেয়ে'),
]
for path,value,source in checks:
    ok=source_words_match(raw,path,value,source)
    print(('PASS' if ok else 'FAIL'),path,value)
    assert ok, path
print('ALL SAMPLE REGRESSION CHECKS PASSED')
