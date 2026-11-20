const assert = require('assert');
const config = require('./config');

const rules = config.AUTO_OFFICE_ROUTING_SOURCES || [];
const ids = rules.map(r => r.sourceId);

assert(ids.includes('120363418189243977@g.us'), 'ZON-09 group 1 missing');
assert(ids.includes('120363408713882688@g.us'), 'ZON-09 group 2 missing');
assert(ids.includes('8801939527842@lid'), 'ZON-09 personal LID missing');
assert(ids.includes('8801939527842@c.us'), 'ZON-09 personal c.us variant missing');

for (const id of [
  '120363418189243977@g.us',
  '120363408713882688@g.us',
  '8801939527842@lid',
  '8801939527842@c.us'
]) {
  const rule = rules.find(r => r.sourceId === id);
  assert(rule && rule.defaultOfficeId === 'ZON_09', `${id} is not mapped to ZON_09`);
}

assert(config.FORMAT_OFFICE_NUMBER === '8801747697869', 'Format office target changed unexpectedly');
console.log('ZON-09 personal + 2 group mapping: PASS');
