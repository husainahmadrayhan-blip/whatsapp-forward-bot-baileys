const assert = require('assert');
const config = require('./config');
const matcher = require('./office_matcher');

function officeBySource(source) {
  const sid = String(source || '').trim();
  const offices = Object.values(config.OFFICES || {});
  for (const office of offices) {
    if (String(office.number || '').trim() === sid) return office;
    if ((office.whatsappIds || []).some(x => String(x).trim() === sid)) return office;
  }
  if (config.NORTH_OFFICE && String(config.NORTH_OFFICE.number || '').trim() === sid) return config.NORTH_OFFICE;
  return null;
}

const office = officeBySource('26114021924982@lid');
assert(office, 'Office LID 26114021924982@lid must resolve');
assert.strictEqual(office.id, 'ZON_03', 'Office LID must resolve to ZON_03');
assert(Array.isArray(config.OFFICE_IMAGE_MATCHING_OFFICE_IDS), 'Office matching policy must be configured');
assert.strictEqual(config.OFFICE_IMAGE_MATCHING_OFFICE_IDS.length, 0, 'Empty allow-list means every configured Office is eligible');
assert.strictEqual(matcher.normalizeBirthDate('12/08/2000'), '2000-08-12');
assert.strictEqual(matcher.normalizeBirthDate('2000-08-12'), '2000-08-12');
const result = matcher.chooseMatchByDob(
  { birthDate: '12/08/2000', names: [] },
  [{ applicationNumber: '264000001', birthDate: '2000-08-12', customerChatId: '8801000000000@c.us' }],
  config
);
assert.strictEqual(result.status, 'matched', 'DOB-only Office matching must succeed without name');
console.log('PASS: Office LID -> Zone mapping');
console.log('PASS: Every configured Office is eligible for Office image/PDF matching');
console.log('PASS: Office DOB-only matching');
console.log('PASS: DD/MM/YYYY and YYYY-MM-DD normalization');
