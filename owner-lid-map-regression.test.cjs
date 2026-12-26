const fs=require('fs'),vm=require('vm'),assert=require('assert');
const s=fs.readFileSync('C:/projacts/whatsapp-forward-bot-baileys/index.js','utf8');
function get(n){const a=s.indexOf('function '+n+'(');if(a<0)throw Error('missing '+n);const b=s.indexOf('\n}',a);if(b<0)throw Error('unterminated '+n);return s.slice(a,b+2);}
const sandbox={BOT_OWNER_PHONE:'+8801331167629',client:{sock:{user:{id:'123456789012345@lid'}},lidToPhone:new Map([['123456789012345@lid','8801331167629@s.whatsapp.net']])},unifiedPlatformBridge:{normalizePhone(v){let d=String(v||'').replace(/\D/g,'');if(d.startsWith('0')&&d.length===11)d='88'+d;else if(d.length===10&&d.startsWith('1'))d='880'+d;return /^8801[3-9]\d{8}$/.test(d)?'+'+d:'';}}};
vm.runInNewContext(get('centralPhoneFromJid')+';'+get('isAuthenticatedBotOwnerSocket')+';this.phone=centralPhoneFromJid;this.auth=isAuthenticatedBotOwnerSocket;',sandbox);
assert.equal(sandbox.phone('123456789012345@lid'),'+8801331167629');
assert.equal(sandbox.auth(),true,'mapped authenticated owner LID accepted');
sandbox.client.lidToPhone.clear();
assert.equal(sandbox.auth(),false,'unmapped LID never trusted');
assert.equal(sandbox.phone('999999999999999@lid'),'','LID digits are never treated as phone');
console.log('PASS: verified owner LID map, unmapped LID denied, raw LID digits denied');