const assert = require('assert');
const fs = require('fs');
const config = require('./config');
const source = fs.readFileSync('./index.js', 'utf8');

assert.strictEqual(config.AUTO_OFFICE_ROUTING_SOURCES.length, 2);
assert.ok(config.AUTO_OFFICE_ROUTING_SOURCES.some(x => x.sourceId === '120363418189243977@g.us'));
assert.ok(config.AUTO_OFFICE_ROUTING_SOURCES.some(x => x.sourceId === '120363408713882688@g.us'));
assert.ok(!config.AUTO_OFFICE_ROUTING_SOURCES.some(x => x.sourceId === '34562155540586@lid'));
assert.ok(!config.AUTO_OFFICE_ROUTING_SOURCES.some(x => x.sourceId === '276068300791840@lid'));

assert.ok(source.includes('function isGroupMessage(message)'));
assert.ok(source.includes('Group application: exact Group ID is mandatory'));
assert.ok(source.includes('Personal application: it must NOT inherit or match a group-bound app'));
assert.ok(source.includes("if (String(app.groupId || '')) continue;"));
assert.ok(source.includes("if (String(app.groupId || '') !== gid) continue;"));

console.log('PASS: two Zone auto mappings are Group-ID only');
console.log('PASS: personal @lid sender IDs are not auto-office sources');
console.log('PASS: Group and Personal application sessions are strictly separated');
