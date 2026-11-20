const assert = require('assert');
const fs = require('fs');
const config = require('./config');
const source = fs.readFileSync('./index.js', 'utf8');

function t(name, fn) {
  try { fn(); console.log(`PASS: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}`); throw e; }
}

const sources = config.AUTO_OFFICE_ROUTING_SOURCES || [];
const byId = new Map(sources.map(x => [String(x.sourceId), x]));

function findOfficeInText(text) {
  const t = String(text).toLowerCase();
  const offices = config.OFFICES || {};
  for (const [id, office] of Object.entries(offices)) {
    if ((office.keywords || []).some(k => t.includes(String(k).toLowerCase()))) return id;
  }
  const north = config.NORTH_OFFICE;
  if ((north.keywords || []).some(k => t.includes(String(k).toLowerCase()))) return 'NORTH';
  return null;
}

function autoOfficeForSource(sourceId) {
  const rule = byId.get(String(sourceId));
  if (!rule) return null;
  return rule.defaultOfficeId || null;
}

t('configured auto-routing sources match the active configuration', () => {
  assert.strictEqual(sources.length, 4);
  assert.ok(byId.has('120363418189243977@g.us'));
  assert.ok(byId.has('120363408713882688@g.us'));
  assert.ok(byId.has('8801939527842@lid'));
  assert.ok(byId.has('8801939527842@c.us'));
});

t('group source routes without asking office', () => {
  assert.strictEqual(autoOfficeForSource('120363418189243977@g.us'), 'ZON_09');
  assert.ok(source.includes('isAutoOfficeRoutingSource(message)'));
  assert.ok(source.includes('missingApplicationFields(app, { skipOffice: autoRoute })'));
});

t('second configured group source has automatic default office', () => {
  assert.strictEqual(autoOfficeForSource('120363408713882688@g.us'), 'ZON_09');
});

t('personal LID source is configurable', () => {
  assert.strictEqual(autoOfficeForSource('8801939527842@lid'), 'ZON_09');
});

t('configured auto source uses its fixed default office', () => {
  assert.strictEqual(autoOfficeForSource('120363418189243977@g.us'), 'ZON_09');
});

t('newly configured groups route automatically without office prompt', () => {
  assert.strictEqual(autoOfficeForSource('120363408713882688@g.us'), 'ZON_09');
  assert.strictEqual(autoOfficeForSource('120363418189243977@g.us'), 'ZON_09');
});

t('ordinary source is not auto-routed', () => {
  assert.strictEqual(autoOfficeForSource('8801000000000@lid'), null);
});

console.log('ALL AUTO-OFFICE ROUTING TESTS PASS');
