const assert = require('assert');
const m = require('./office_matcher');

// Format-only customer: no Office/Zone is required for ownership.
let r = m.chooseMatchByDob(
  { birthDate: '12/08/1990', names: [] },
  [{ applicationNumber: 'FORMAT-1', birthDate: '1990-08-12', customerChatId: '8801@c.us', nameCandidates: [] }],
  {}
);
assert.strictEqual(r.status, 'matched');
assert.strictEqual(r.matches.length, 1);

// Customer date may arrive in YYYY-MM-DD while Office image is normal DD/MM/YYYY.
r = m.chooseMatchByDob(
  { birthDate: '17/04/2018', names: [] },
  [{ applicationNumber: 'FORMAT-2', birthDate: '2018-04-17', customerChatId: '8802@c.us', nameCandidates: [] }],
  {}
);
assert.strictEqual(r.status, 'matched');

// Name is optional and an OCR document with no name must still match by DOB.
r = m.chooseMatchByDob(
  { birthDate: '1990-01-01', names: [] },
  [{ applicationNumber: 'FORMAT-3', birthDate: '1990-01-01', customerChatId: '8803@c.us', nameCandidates: ['Someone Else'] }],
  {}
);
assert.strictEqual(r.status, 'matched');

console.log('V18 regression tests PASS');
