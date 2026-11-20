const assert = require('assert');
const m = require('./office_matcher');
const records = [
  { applicationNumber:'A', birthDate:'2005-03-05', customerChatId:'a' },
  { applicationNumber:'B', birthDate:'2005-03-06', customerChatId:'b' },
  { applicationNumber:'C', birthDate:'2006-03-05', customerChatId:'c' },
  { applicationNumber:'D', birthDate:'2005-04-05', customerChatId:'d' },
];
let r = m.chooseMatchByDob({birthDate:'2005-03-05'}, records, {});
assert.deepStrictEqual(r.matches.map(x=>x.record.applicationNumber), ['A']);
r = m.chooseMatchByDob({birthDate:'2005-03-06'}, records, {});
assert.deepStrictEqual(r.matches.map(x=>x.record.applicationNumber), ['B']);
r = m.chooseMatchByDob({birthDate:'2005-03-07'}, records, {});
assert.strictEqual(r.status, 'none');
r = m.chooseMatchByDob({birthDate:'2005-03-05'}, [{applicationNumber:'X',birthDate:'2005-04-05'}], {});
assert.strictEqual(r.status, 'none');
r = m.chooseMatchByDob({birthDate:'2005-03-05'}, [{applicationNumber:'Y',birthDate:'2006-03-05'}], {});
assert.strictEqual(r.status, 'none');
console.log('PASS: Office delivery requires exact day + month + year DOB match');
