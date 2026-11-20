'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const matcher=require('./office_matcher');
const src=fs.readFileSync('./index.js','utf8');
function get(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j)}
const ctx={cleanText:s=>String(s||'').replace(/\r/g,'').trim(),normalizeDigits:s=>String(s||'').replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d)),officeMatcher:matcher,isUsableName:n=>String(n||'').trim().length>=2&&/[A-Za-z\u0980-\u09ff]/.test(n)};
vm.createContext(ctx);
vm.runInContext(get('function extractBirthDate(text) {','\nfunction extractName(text) {'),ctx);
vm.runInContext(get('function extractName(text) {','\n\n// ============================================================\n// TEXT -> JSON CONVERTER'),ctx);
const dobCases=[
 ['আবেদন নম্বর: 265123456\nনাম বাংলায়: আবিরুল ইসলাম\nজন্ম তারিখ: ০১/০৫/২০১৪','01/05/2014'],
 ['Application No: 265123456\nApplicant Name: ABIRUL ISLAM\nDate of Birth : 01--05--2014','01/05/2014'],
 ['আবেদন নম্বর 265123456\n★জন্ম তারিখ01052014','null'],
 ['Application Date: 01/02/2024\nApplication No: 265123456','null'],
 ['DOB: 34/01/2015','null'],
 ['DOB: 15 Apr 1979','15/04/1979'],
 ['জন্ম তারিখ: ২৩ নভেম্বর ২০০৭','23/11/2007'],
 ['DOB: 08091989','null'],
 ['DOB: 23091989','null']
];
for(const [input,expected] of dobCases){const got=ctx.extractBirthDate(input);assert.equal(got,expected==='null'?null:expected,`DOB failed: ${input} => ${got}`)}
const nameCases=[
 ['আবেদন নম্বর: 265123456\nনাম বাংলায়: আবিরুল ইসলাম','আবিরুল ইসলাম'],
 ['Application No: 265123456\nApplicant Name: ABIRUL ISLAM','ABIRUL ISLAM'],
 ['পিতার নামঃ আশরাফুল ইসলাম\nFather Name: ASHRAFUL ISLAM\nDOB: 01/12/1980',null],
 ['মাতার নামঃ নুরুন্নাহার\nMother Name: NURUNNAHAR',null]
];
for(const [input,expected] of nameCases){const got=ctx.extractName(input);assert.equal(got,expected,`Name failed: ${input} => ${got}`)}
console.log(`PASS: ${dobCases.length} DOB and ${nameCases.length} applicant-name regex cases`);
