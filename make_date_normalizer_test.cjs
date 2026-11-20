const fs=require('fs'), vm=require('vm'), assert=require('assert');
const src=fs.readFileSync('index.js','utf8');
const start=src.indexOf('function normalizeMakeDate(value) {');
const end=src.indexOf('\n}\n\nfunction parseMakeIdentityInput',start)+2;
if(start<0||end<2) throw Error('normalizer source not found');
const fn=src.slice(start,end);
const officeMatcher=require('./office_matcher');
const normalizeDigits=x=>String(x).replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
const normalizeMakeDate=vm.runInNewContext('('+fn+')',{normalizeDigits,officeMatcher});
const cases=[['17/08/2008','2008-08-17'],['2008-08-17','2008-08-17'],['17.08.2008','2008-08-17'],['2008/08/17','2008-08-17'],['17 Aug 2008','2008-08-17'],['Aug 17, 2008','2008-08-17'],['১৭/০৮/২০০৮','2008-08-17'],['20080817','2008-08-17'],['17082008','2008-08-17'],['31/02/2008','']];
for(const [input,expected] of cases){const got=normalizeMakeDate(input); assert.strictEqual(got,expected,input+' -> '+got); console.log('PASS DOB',input,'=>',got||'reject');}
