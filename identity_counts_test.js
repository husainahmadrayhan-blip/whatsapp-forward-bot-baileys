const assert = require('assert'); const fs=require('fs'); const os=require('os'); const path=require('path');
const {IdentityCounts}=require('./identity_counts');
const f=path.join(os.tmpdir(),'identity-count-test-'+Date.now()+'.json'); const c=new IdentityCounts(f);
assert.equal(c.increment('PERSONAL','111@lid'),1); assert.equal(c.increment('PERSONAL','111@lid'),2); assert.equal(c.increment('PERSONAL','222@lid'),1);
assert.equal(c.increment('GROUP','g1@g.us','app1'),1); assert.equal(c.increment('GROUP','g2@g.us','app1'),1);
assert.equal(c.increment('OFFICE','ZON_09','app1'),1); assert.equal(c.increment('OFFICE','ZON_09','app2'),1);
assert.equal(c.increment('FORMAT_PERSONAL','111@lid'),1); assert.equal(c.increment('FORMAT_PERSONAL','222@lid'),1);
if(fs.existsSync(f)) fs.unlinkSync(f); console.log('PASS: identity counts separate Personal/Group/Office/Format');
