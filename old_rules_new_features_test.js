const fs=require('fs');
const idx=fs.readFileSync('./index.js','utf8');
const cfg=fs.readFileSync('./config.js','utf8');
const admin=fs.readFileSync('./admin_server.js','utf8');
function ok(name,cond){if(!cond) throw new Error('FAIL: '+name); console.log('PASS: '+name);}

// Existing work-submission rule remains unchanged.
ok('MAX_DOCUMENTS remains 6', /MAX_DOCUMENTS:\s*6\b/.test(cfg));
ok('application DONE still depends on original max-document rule', idx.includes("if (documentNo >= (config.MAX_DOCUMENTS || 6)) {"));
ok('format session still uses original max-document rule', idx.includes("maxDocuments:config.MAX_DOCUMENTS||6"));

// New Office delivery DONE is separate and must not prematurely close the case.
ok('office delivery increments DONE_DOCUMENT', idx.includes("identityCounts.increment('DONE_DOCUMENT'"));
ok('office delivery does not mark application case DONE', !idx.includes('caseStore.markApplicationDone(record.applicationNumber)'));
ok('application DONE still marks case DONE', idx.includes('caseStore.markApplicationDone(app.applicationNumber)'));

// New Poll system remains enabled.
ok('real Poll helper exists', idx.includes('async function sendRealPoll'));
ok('notice Poll has exact Yes/No options', idx.includes("['Yes, Customer-কে পাঠান', 'No']"));
ok('format Poll has exact Yes/No options', idx.includes("['Yes, জমা', 'No']"));
ok('plain-text notice Poll fallback removed', !idx.includes('NOTICE POLL FALLBACK'));

// Dashboard new controls remain available.
ok('Dashboard has office DOB retry area', admin.includes('অফিসের Image / PDF মিল না হলে'));
ok('Dashboard has DONE count', admin.includes('id="cDone"') && admin.includes('id="sDone"'));
ok('Dashboard has format confirmation queue', admin.includes('ফরম্যাট জমা নিশ্চিতকরণ'));
console.log('OLD RULES + NEW FEATURES TEST PASS');
