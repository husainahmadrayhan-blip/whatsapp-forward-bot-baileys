const assert = require('assert');
const matcher = require('./office_matcher');
const samples = [
 ['12/08/2000','2000-08-12'],
 ['12-08-2000','2000-08-12'],
 ['2000/08/12','2000-08-12'],
 ['2000-08-12','2000-08-12'],
 ['12 August 2000','2000-08-12'],
 ['12 Aug 2000','2000-08-12'],
 ['১২ আগস্ট ২০০০','2000-08-12'],
 ['12 আগস্ট 2000','2000-08-12'],
];
for (const [input, expected] of samples) assert.strictEqual(matcher.normalizeBirthDate(input), expected, input);
assert.deepStrictEqual(matcher.normalizeBirthDateVariants('08/12/2000').sort(), ['2000-08-12','2000-12-08'].sort());
const info = matcher.analyzeOCRText('Name: অন্য নাম\nDate of Birth: 12/08/2000');
assert.strictEqual(info.birthDate, '2000-08-12');
const result = matcher.chooseMatchByDob(info, [{applicationNumber:'264206568', birthDate:'12 August 2000', name:'আসল নাম'}], {});
assert.strictEqual(result.status, 'matched');
assert.strictEqual(result.match.record.applicationNumber, '264206568');
console.log('PASS: customer DOB variants normalize to Office DD/MM/YYYY canonical date');
console.log('PASS: name mismatch does not reject unique DOB match');
