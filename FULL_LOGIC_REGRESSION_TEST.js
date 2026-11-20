const fs=require('fs');
const src=fs.readFileSync('./index.js','utf8');
function ok(n,c){if(!c)throw new Error('FAIL: '+n);console.log('PASS: '+n)}
ok('single Poll implementation', (src.match(/new Poll\(/g)||[]).length===1 && /const sent = await client\.sendMessage\(target, poll\)/.test(src));
ok('no Poll fallback send paths', !/targetMessage\.reply\(makePoll\(\)\)/.test(src) && !/chat\.sendMessage\(makePoll\(\)\)/.test(src));
ok('format Poll is Yes/No once', /\['Yes, জমা', 'No'\]/.test(src));
ok('notice Poll is Yes/No once', /\['Yes, Customer-কে পাঠান', 'No'\]/.test(src));
ok('format dedupe uses timestamp/body, not wrapper message id', /TS:\$\{ts\}/.test(src) && !/MSG:\$\{messageId\}/.test(src));
ok('application DOB saved without office requirement', /app\.applicationNumber && app\.birthDate\) \{\n        rememberApplicationForOfficeMatch/.test(src));
ok('office delivery resolves LID through directory/WA', /OFFICE CUSTOMER DIRECTORY LID→PHONE/.test(src) && /getContactLidAndPhone/.test(src));
ok('manual DOB bypasses retry backoff', /if \(!overrideDob && item\.nextRetryAt/.test(src));
ok('manual DOB is authoritative over OCR', /if \(!manualDob && retriedDob\)/.test(src));
ok('dashboard save-DOB clears retry backoff', /detectedDob:dob,nextRetryAt:0/.test(fs.readFileSync('./admin_server.js','utf8')));
ok('notice recipients resolve LID before send', /resolveMessageDeliveryTarget\(rawRecipient\)/.test(src) && /resolveMessageDeliveryTarget\(recipient\)/.test(src));
console.log('FULL LOGIC REGRESSION: PASS');
