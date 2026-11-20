const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {analyzeMedia,chooseMatch,chooseMatchMonthYear}=require('./office_matcher');
const officeMatcher=require('./office_matcher');
const config=require('./config');

(async()=>{
  const pdf=fs.readFileSync(path.join(__dirname,'fixtures','office_certificate_text.pdf')).toString('base64');
  const pdfInfo=await officeMatcher.analyzeMedia({data:pdf,mimetype:'application/pdf'},config);
  assert.strictEqual(pdfInfo.kind,'pdf');
  assert.strictEqual(pdfInfo.birthDate,'2004-07-08');
  assert.ok(pdfInfo.names.some(n=>/MUSLIMA AKHTER/i.test(n)));

  const pdfMatch=chooseMatchMonthYear(pdfInfo,[{applicationNumber:'264099999',name:'MUSLIMA AKHTER',birthDate:'2004-07-01'}],config);
  assert.strictEqual(pdfMatch.status,'matched');

  const pdfWrongMonth=chooseMatchMonthYear(pdfInfo,[{applicationNumber:'264099998',name:'MUSLIMA AKHTER',birthDate:'2004-08-08'}],config);
  assert.notStrictEqual(pdfWrongMonth.status,'matched');

  const imageMatch=chooseMatch({birthDate:'2004-07-08',names:['MUSLIMA AKHTER'],birthRegistrationNumber:null},[{applicationNumber:'264099997',name:'মুসলিমা আক্তার',birthDate:'08/07/2004'}],config);
  assert.strictEqual(imageMatch.status,'matched');

  console.log('PASS: PDF text extraction');
  console.log('PASS: PDF year-month + name matching');
  console.log('PASS: Image full-DOB + name matching');
})();
