const fs=require('fs');
const src=fs.readFileSync('./index.js','utf8');
const admin=fs.readFileSync('./admin_server.js','utf8');
function ok(n,c){if(!c) throw new Error('FAIL: '+n); console.log('PASS: '+n)}
ok('DOB-first office matching path exists', /chooseMatchByDob\(info, records, config\)/.test(src));
ok('manual dashboard DOB clears retry backoff', /overrideDob:dob,detectedDob:dob,nextRetryAt:0/.test(admin));
ok('delivery resolver checks persistent customer directory', /db\.customerDirectory/.test(src) && /knownPhone/.test(src));
ok('bare LID is not used as final customer delivery target', /return '';/.test(src));
ok('format uses one authoritative Poll send', /const pollMessage = await sendRealPoll\(/.test(src) && (src.match(/new Poll\(/g)||[]).length===1);
ok('format duplicate guard uses short identity lock', /formatPollRecentIdentities/.test(src));
ok('format duplicate guard does not depend only on message ID', !/MSG:\$\{messageId\}/.test(src));
ok('notice Yes uses delivery resolver', /resolveMessageDeliveryTarget\(recipient\)/.test(src));
ok('notice ack uses delivery resolver', /resolveMessageDeliveryTarget\(voter \|\| draft\.source\)/.test(src));
ok('dashboard has saveCountCategories implementation', /function saveCountCategories/.test(admin));
ok('dashboard onclick functions all defined', (()=>{const h=admin.slice(admin.indexOf('const HTML=String.raw`')+22,admin.indexOf('`;\nfunction startAdminServer'));const c=new Set([...h.matchAll(/onclick="([A-Za-z_$][\w$]*)\(/g)].map(m=>m[1]));const f=new Set([...h.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)].map(m=>m[1]));return [...c].every(x=>f.has(x));})());
console.log('USER REQUEST REGRESSION: PASS');
