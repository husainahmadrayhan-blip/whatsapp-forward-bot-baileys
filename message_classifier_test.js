'use strict';
const assert = require('assert');
const { classifyText, classifyMessage } = require('./message_classifier');
function t(name, fn){ try{fn(); console.log(`PASS: ${name}`);}catch(e){console.error(`FAIL: ${name}`);throw e;} }

t('plain real-history application: number + name + DOB + zone', ()=>{
  const r=classifyText('264170224\nMD RIFAT\n18/11/2015\nZone 9');
  assert.strictEqual(r.type,'application');
});

t('real-history application with label and office', ()=>{
  const r=classifyText('আবেদনপত্র নম্বর : 264170018\nকার্যালয়ের নাম, ঠিকানা : - অঞ্চল - ৯, ঢাকা\nজন্ম তারিখ : ১৭-০৭-২০০৫\nMD SHOHAN');
  assert.strictEqual(r.type,'application');
});

t('application can omit office in configured auto-routing source', ()=>{
  const r=classifyText('264181440\nName English: Riajul Haque\nDate of birth: 25/08/2008');
  assert.strictEqual(r.type,'application');
});

t('random 9 digit number alone is not automatically an application', ()=>{
  const r=classifyText('123456789');
  assert.strictEqual(r.type,'ordinary_text');
});

t('real format block is format', ()=>{
  const r=classifyText('★নাম: বাংলায়ঃ ইমা\n★ইংরেজী: EMA\n★জন্ম তারিখ: 01-01-1990\n★লিঙ্গঃ FEMALE\n★জন্মস্থানঃ মুন্সিগঞ্জ\n♦পিতার তথ্য♦\n★নাম বাংলায়ঃ জাহাঙ্গীর শিকদার\n♦মাতার তথ্য♦\n★নাম বাংলায়ঃ বকুল\nঠিকানা: Vodropara');
  assert.strictEqual(r.type,'format');
});

t('ordinary age text is not format', ()=>{
  const r=classifyText('বয়স ১৮ বছর');
  assert.strictEqual(r.type,'ordinary_text');
});

t('filename typed as text is not document', ()=>{
  const r=classifyMessage({hasMedia:false,body:'certificate.pdf'});
  assert.strictEqual(r.type,'ordinary_text');
});

t('actual image media is document', ()=>{
  const r=classifyMessage({hasMedia:true,type:'image',mimetype:'image/jpeg',body:''});
  assert.strictEqual(r.type,'document');
});

t('actual PDF media is document even with application caption', ()=>{
  const r=classifyMessage({hasMedia:true,type:'document',mimetype:'application/pdf',body:'আবেদন নম্বর: 264170018'});
  assert.strictEqual(r.type,'document');
});

console.log('ALL MESSAGE CLASSIFIER TESTS PASS');
