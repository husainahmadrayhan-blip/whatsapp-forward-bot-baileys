const fs=require('fs');
const s=fs.readFileSync(__dirname+'/index.js','utf8');
function ok(name,cond){if(!cond)throw new Error(name);console.log('PASS',name)}
ok('one confirmation Poll only', (s.match(/\['Yes, জমা', 'No'\]/g)||[]).length >= 2);
ok('no destination Poll', !s.includes('FORMAT ZONE POLL OPENED'));
ok('Yes sends confirmed format', s.includes('FORMAT POLL YES') && s.includes('sendConfirmedFormatToOffice(item)'));
ok('Poll failure falls back to old office rule', s.includes('FORMAT OLD-RULE FALLBACK SENT') && s.includes('sendConfirmedFormatToOffice(item)'));
ok('duplicate format Poll guard', s.includes('FORMAT POLL ALREADY OPEN'));
