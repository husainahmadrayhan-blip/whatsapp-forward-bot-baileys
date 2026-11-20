const assert=require('assert');const guard=require('./office_dob_paddle_guard');
const brn='20261234567890123';
assert.equal(guard.extract([brn,'Date of Birth: 09/10/2026','Issue Date: 10/10/2026','Registration Date: 11/10/2026']).dob,'2026-10-09');
assert.equal(guard.extract([brn,'Date of Birth: 09/10/2025']).dob,null);
assert.equal(guard.extract([brn,'Date of Birth: 09/10/2026','Date of Birth: 10/10/2026']).dob,null);
assert.equal(guard.extract([brn,'Issue Date: 10/10/2026']).dob,null);
console.log('V253 DOB safety tests PASS');
