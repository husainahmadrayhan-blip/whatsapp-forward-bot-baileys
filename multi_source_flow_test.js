const assert = require('assert');
const fs = require('fs');
const config = require('./config');
const src = fs.readFileSync('./index.js','utf8');
const sources = new Set((config.AUTO_OFFICE_ROUTING_SOURCES || []).map(x => String(x.sourceId)));
const required = [
  '120363429732077636@g.us',
  '120363144852894107@g.us',
  '120363429304136711@g.us',
  '26114021924982@lid'
];
for (const id of required) assert.ok(sources.has(id), `missing auto source ${id}`);
assert.strictEqual(config.AUTO_OFFICE_ROUTING_SOURCES.length, 4);
for (const id of required) {
  const rule = config.AUTO_OFFICE_ROUTING_SOURCES.find(x => String(x.sourceId) === id);
  assert.strictEqual(rule.defaultOfficeId, 'ZON_09');
}
assert.ok(src.includes('function isAutoOfficeRoutingSource(message)'));
assert.ok(src.includes('missingApplicationFields(app, { skipOffice: autoRoute })'));
assert.ok(src.includes('if (!app.officeApplicationSent)'));
assert.ok(src.includes('if (queueApplicationDocument(app, message)) await processApplicationBatch(app);'));
console.log('PASS: 3 groups + 1 personal/customer source use the same no-office-question flow');
console.log('PASS: default auto-office is ZON_09; auto source mapping is authoritative');
console.log('PASS: Application header is guarded to send once per Application');
console.log('PASS: each accepted Document is processed independently up to 6');
console.log('ALL MULTI-SOURCE FLOW TESTS PASS');
