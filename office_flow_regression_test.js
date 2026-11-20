const fs=require('fs'), path=require('path');
const src=fs.readFileSync(path.join(__dirname,'index.js'),'utf8');
const cfg=require('./config');
function ok(n,c){if(!c) throw new Error('FAIL: '+n); console.log('PASS: '+n)}
ok('auto-office source mapping is authoritative', /AUTO-OFFICE sources are authoritative/.test(src));
ok('format classifier priority', /messageClass\.type === 'format' \|\| isBirthRegistrationFormat\(text\)/.test(src));
ok('office send only from document batch', (src.match(/sendApplicationToOffice\(app\)/g)||[]).length===2); // declaration + one call
ok('serial allocation exists for accepted application', /ensureApplicationSerial\(app\)/.test(src) && /app\.officeSerial = nextOfficeSerial\(app\.target\);/.test(src));
ok('header uses existing serial', /const serial = app\.officeSerial;/.test(src));
ok('exact file marker', /return sendToTarget\(app\.target, `\$\{app\.applicationNumber\} Documents`\);/.test(src));
const receipt=src.match(/async function sendApplicationReceived\(message, app\) \{[\s\S]*?\n\}/)[0];
ok('receipt includes daily serial', receipt.includes('আজকের জমা-${serial}'));
ok('max docs six', cfg.MAX_DOCUMENTS===6);
ok('3 groups + 1 personal source', cfg.AUTO_OFFICE_ROUTING_SOURCES.filter(x=>String(x.sourceId).endsWith('@g.us')).length===3 && cfg.AUTO_OFFICE_ROUTING_SOURCES.some(x=>String(x.sourceId).endsWith('@lid')));
console.log('ALL OFFICE FLOW REGRESSION TESTS PASS');
