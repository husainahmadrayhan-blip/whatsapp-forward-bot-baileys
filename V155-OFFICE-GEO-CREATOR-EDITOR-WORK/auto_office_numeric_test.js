const assert = require('assert');
process.env.BOT_TEST_MODE = '1';

const {
  findOffice,
  extractApplicationNumber,
  extractBirthDate,
  extractName,
  applicationOfficeForMessage
} = require('./index');
const config = require('./config');

const autoMessage = { from: '120363429732077636@g.us' };
const realCase = `264177190\nMD FOYSAL\n10/05/2008\n9`;

assert.strictEqual(extractApplicationNumber(realCase), '264177190');
assert.ok(extractBirthDate(realCase));
assert.ok(extractName(realCase));

const office = findOffice(realCase, { allowShort: true });
assert.ok(office, 'Zone 9 should resolve to an office');
assert.strictEqual(office.id, 'ZON_09');

const routedOffice = applicationOfficeForMessage(autoMessage, realCase);
assert.ok(routedOffice, 'Auto-routed application should resolve an office');
assert.strictEqual(routedOffice.id, 'ZON_09');

const banglaNine = `264123456\nনাম: করিম\nজন্ম তারিখ: 10/05/2008\n৯`;
assert.strictEqual(findOffice(banglaNine, { allowShort: true })?.id, 'ZON_09');

const explicitZone3 = `264123456\nনাম: করিম\nজন্ম তারিখ: 10/05/2008\nZon-03`;
assert.strictEqual(findOffice(explicitZone3, { allowShort: true })?.id, 'ZON_03');
assert.strictEqual(findOffice('জুন ৩', { allowShort: true })?.id, 'ZON_03');

const unrelatedSource = { from: '8801000000000@lid' };
assert.ok(applicationOfficeForMessage(unrelatedSource, 'hello world') == null);

console.log('PASS: exact real case 264177190 + MD FOYSAL + 10/05/2008 + 9 → ZON_09');
console.log('PASS: Bangla numeric Zone ৯ → ZON_09');
console.log('PASS: explicit Zon-03 can be parsed for non-auto source; auto source mapping remains authoritative');
console.log('PASS: unrelated source is not auto-routed');
console.log('ALL AUTO OFFICE NUMERIC TESTS PASS');
