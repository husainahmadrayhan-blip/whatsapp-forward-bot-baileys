const assert = require('assert');
const config = require('./config');

const clean = v => String(v || '').replace(/\D/g, '');
const recipients = [...new Set((config.NOTICE_RECIPIENTS || []).map(clean).filter(Boolean))];
const senders = [...new Set((config.NOTICE_AUTHORIZED_SENDERS || []).map(clean).filter(Boolean))];

assert.strictEqual(config.BOT_SELF_ID, '15990649786380@lid');
assert.strictEqual(recipients.length, 9);
assert.ok(recipients.includes('8801895428625'));
assert.ok(recipients.includes('966500634986'));
assert.ok(!recipients.includes(clean(config.BOT_SELF_ID)));
assert.ok(senders.length >= 5);

const noticeCommand = '/নোটিশ';
assert.ok(/^\/\s*(?:notice|নোটিশ)\s*$/iu.test(noticeCommand));
assert.ok(/^\/\s*(?:notice|নোটিশ)\s*$/iu.test('/notice'));
assert.ok(!/^\/\s*(?:notice|নোটিশ)\s*$/iu.test('/order'));

// Simulate the broadcast target set: exactly the nine configured customers.
const targetIds = recipients.map(n => `${n}@c.us`);
assert.strictEqual(targetIds.length, 9);
assert.ok(targetIds.every(x => !x.includes('15990649786380')));

console.log('NOTICE SYSTEM TEST: PASS');
console.log(`Authorized senders: ${senders.length}`);
console.log(`Notice recipients: ${recipients.length}`);
console.log('Bot self ID isolated:', config.BOT_SELF_ID);
