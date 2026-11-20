'use strict';
const assert=require('node:assert/strict');
const gate=require('./src/format-gate');
const valid=`নামঃ আবিরুল ইসলাম আবির
Name ABIRUL ISLAM ABIR
date of birth 01/05/2014
পিতার নাম আশরাফুল ইসলাম
Father's name ASHRAFUL ISLAM
Date of birth 01/12/1980
মাতার নাম নুরুন্নাহার
Mother's Name NURUNNAHAR
Date of birth 03/04/1984`;
assert.equal(gate.classify(valid).isFormat,true,'full Bangla/English applicant + parent sections accepted');
assert.equal(gate.classify(valid).dobRaw,'01-05-2014');
const symbol=`★নামঃ আবির
Name: ABIR
★জন্ম তারিখঃ ০৭/০৬/২০০০
♦️পিতার তথ্য♦️
★নাম বাংলায়ঃ করিম
★নাম ইংরেজিতেঃ KARIM
♦️মাতার তথ্য♦️
★নাম বাংলায়ঃ রহিমা
★নাম ইংরেজিতেঃ RAHIMA`;
assert.equal(gate.classify(symbol).isFormat,true,'symbol and Bengali digits accepted');
const named=`নামঃ আবির
DOB: 15 Apr 1979
পিতার নামঃ করিম
Father Name: KARIM
মাতার নামঃ রহিমা
Mother Name: RAHIMA`;
assert.equal(gate.classify(named).isFormat,true,'English month DOB accepted');
const compact=`নাম: আবির
জন্ম তারিখ: 08091989
পিতার,
নাম: করিম
Name: KARIM
মাতার,
নাম: রহিমা
Name: RAHIMA`;
assert.equal(gate.classify(compact).isFormat,true,'compact DOB and contextual generic parent name labels accepted');
const invalid=`নামঃ আবির
জন্ম তারিখঃ 34/01/2015
পিতার নামঃ করিম
Father Name: KARIM
মাতার নামঃ রহিমা
Mother Name: RAHIMA`;
assert.equal(gate.classify(invalid).isFormat,false,'invalid calendar date rejected');
assert.equal(gate.classify('আজ অফিসে 04/11/2026 আসবেন').isFormat,false,'ordinary chat rejected');
const json=JSON.stringify({person:{nameBn:'আবির',birthDate:'2014-05-01'},father:{nameBn:'করিম'},mother:{nameBn:'রহিমা'}});
assert.equal(gate.classify(json).isFormat,true,'structured JSON accepted');
assert.equal(gate.classify('নাম: আবির\nজন্ম তারিখ: 7/26/2026\nপিতার নাম: করিম\nFather Name: KARIM\nমাতার নাম: রহিমা\nMother Name: RAHIMA').isFormat,true,'valid MM/DD date accepted only when DMY invalid');

assert.equal(gate.classify('DOB: 10-05-2000').isFormat,true,'DOB-only format accepted without applicant/father/mother names');
assert.equal(gate.classify('জন্ম তারিখঃ ১২/০৮/২০০১').isFormat,true,'Bangla DOB-only format accepted');
assert.equal(gate.classify('সাধারণ মেসেজ 04/11/2026').isFormat,false,'unlabelled ordinary date is not a format');
console.log('PASS: DOB-only Strong Regex format-gate tests');
