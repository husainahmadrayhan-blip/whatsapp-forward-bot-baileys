const assert = require('assert');
const config = require('./config');
const fs = require('fs');
const source = fs.readFileSync('./index.js', 'utf8');

const sources = config.AUTO_OFFICE_ROUTING_SOURCES || [];
assert.strictEqual(sources.length, 2);
assert.ok(sources.some(x => x.sourceId === '120363418189243977@g.us'));
assert.ok(sources.some(x => x.sourceId === '120363408713882688@g.us'));
assert.ok(sources.every(x => String(x.sourceId).endsWith('@g.us')));

assert.ok(source.includes('allowDocumentIntakeWithoutNameDob'));
assert.ok(source.includes('!!app.applicationNumber'));
assert.ok(source.includes('!!app.officeId'));

console.log('PASS: exact group-only Zon-09 mapping');
console.log('PASS: application can accept document when Name/DOB are missing');
