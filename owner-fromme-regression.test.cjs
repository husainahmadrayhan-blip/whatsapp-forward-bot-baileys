const fs=require('fs'),vm=require('vm'),assert=require('assert');
const src=fs.readFileSync('C:/projacts/whatsapp-forward-bot-baileys/index.js','utf8');
const start=src.indexOf('async function isTrustedBotOwnAccountMessage(');
assert(start>=0,'async helper missing');
const end=src.indexOf(String.fromCharCode(10)+'}',start)+2;
const helper=src.slice(start,end);
assert(helper.includes('await isAuthenticatedBotOwnerSocket(message)'),'async socket verification missing');
const sandbox={isAuthenticatedBotOwnerSocket:async()=>true};
vm.runInNewContext(helper+'; this.check=isTrustedBotOwnAccountMessage;',sandbox);
(async()=>{
assert.strictEqual(await sandbox.check({fromMe:true}),true,'normalized fromMe');
assert.strictEqual(await sandbox.check({key:{fromMe:true}}),true,'key.fromMe');
assert.strictEqual(await sandbox.check({raw:{key:{fromMe:true}}}),true,'raw.key.fromMe');
assert.strictEqual(await sandbox.check({raw:{key:{fromMe:true}},botGenerated:true}),false,'bot-generated excluded');
assert.strictEqual(await sandbox.check({fromMe:false}),false,'external sender not bypassed');
console.log('PASS: 5 owner/external identity regression checks');
})().catch(e=>{console.error(e);process.exit(1)});