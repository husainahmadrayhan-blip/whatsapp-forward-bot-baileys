const fs=require('fs');
const idx=fs.readFileSync('./index.js','utf8');
const admin=fs.readFileSync('./admin_server.js','utf8');
const caseStore=fs.readFileSync('./case_store.js','utf8');
function ok(name,cond){if(!cond) throw new Error('FAIL: '+name); console.log('PASS: '+name);}
ok('real Poll helper exists', idx.includes('async function sendRealPoll'));
ok('notice Poll has exact Yes/No options', idx.includes("['Yes, Customer-কে পাঠান', 'No']"));
ok('format Poll has exact Yes/No options', idx.includes("['Yes, জমা', 'No']"));
ok('plain-text Poll fallback removed', !idx.includes('NOTICE POLL FALLBACK'));
ok('format Poll failure is surfaced', idx.includes('FORMAT CONFIRM POLL SEND FAILED'));
ok('DONE_APPLICATION counted', idx.includes("countMessageIdentity(message, 'DONE_APPLICATION'"));
ok('DONE_DOCUMENT counted', idx.includes("identityCounts.increment('DONE_DOCUMENT'"));
ok('application completion text exists', idx.includes('আপনার জন্ম সনদ ডেলিভারি প্রক্রিয়াটি সফলভাবে সম্পন্ন হয়েছে'));
ok('Dashboard DONE count exists', admin.includes('id="cDone"') && admin.includes('id="sDone"'));
ok('Dashboard delivery cancel action exists', admin.includes("action:'cancel'") && admin.includes('cancelOfficeDelivery'));
ok('Case status DONE supported', caseStore.includes("c.status = 'DONE'"));
console.log('DONE/POLL update tests PASS');
