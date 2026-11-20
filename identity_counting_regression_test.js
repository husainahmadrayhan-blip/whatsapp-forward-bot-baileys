const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IdentityCounts } = require('./identity_counts');
const db = path.join(os.tmpdir(), `identity-regression-${Date.now()}.json`);
const c = new IdentityCounts(db);
// Personal IDs are independent.
assert.strictEqual(c.increment('PERSONAL','34562155540586@lid'),1);
assert.strictEqual(c.increment('PERSONAL','34562155540586@lid'),2);
assert.strictEqual(c.increment('PERSONAL','276068300791840@lid'),1);
// Group IDs are independent even when the sender is the same.
assert.strictEqual(c.increment('GROUP','120363418189243977@g.us','APP1'),1);
assert.strictEqual(c.increment('GROUP','120363408713882688@g.us','APP1'),1);
// Office counts are independent from both source types.
assert.strictEqual(c.increment('OFFICE','ZON_09','APP1'),1);
assert.strictEqual(c.increment('OFFICE','ZON_09','APP2'),1);
// Format counts never share a Personal/Group bucket.
assert.strictEqual(c.increment('FORMAT_PERSONAL','34562155540586@lid'),1);
assert.strictEqual(c.increment('FORMAT_GROUP','120363418189243977@g.us'),1);
assert.strictEqual(c.get('PERSONAL','120363418189243977@g.us'),0);
assert.strictEqual(c.get('GROUP','34562155540586@lid','APP1'),0);
if (fs.existsSync(db)) fs.unlinkSync(db);
console.log('PASS: Personal / Group / Office / Format counters are fully separated');
