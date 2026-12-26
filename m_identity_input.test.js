'use strict';

const assert = require('node:assert/strict');
const {
  extractMBrn,
  normalizeMGender,
  resolveMBirthDistrict,
  selectMGenderByReaction
} = require('./m_identity_input');

assert.equal(extractMBrn('নাম (বাংলা): শাহানাজ আক্তার\nDOB: 14/11/1994\n1️⃣✅19862692073117058'), '19862692073117058');
assert.equal(extractMBrn('নিবন্ধন: ১৯৮৬২৬৯২০৭৩১১৭০৫৮'), '19862692073117058');
assert.equal(extractMBrn('BRN - 19862692073117058'), '19862692073117058');
assert.throws(() => extractMBrn('1234567890123456'), /১৬ ডিজিটের BRN/);
assert.throws(() => extractMBrn('12345678901234567 অথবা 19862692073117058'), /একাধিক BRN/);
assert.throws(() => extractMBrn('এখানে BRN নেই'), /পাওয়া যায়নি/);

assert.deepEqual(resolveMBirthDistrict('ঠাকুরগাঁও'), { bn: 'ঠাকুরগাঁও', en: 'THAKURGAON' });
assert.deepEqual(resolveMBirthDistrict('District: Thakurgaon, Bangladesh'), { bn: 'ঠাকুরগাঁও', en: 'THAKURGAON' });
assert.deepEqual(resolveMBirthDistrict('ঠাকুরগাঁও বাংলাদেশ'), { bn: 'ঠাকুরগাঁও', en: 'THAKURGAON' });
assert.equal(resolveMBirthDistrict('অজানা জেলা'), null);

assert.equal(normalizeMGender('পুরুষ'), 'MALE');
assert.equal(normalizeMGender('👩 মহিলা'), 'FEMALE');
assert.equal(normalizeMGender('Female'), 'FEMALE');
assert.equal(normalizeMGender('M'), 'MALE');
assert.equal(normalizeMGender('F'), 'FEMALE');
assert.equal(normalizeMGender(''), '');

assert.equal(selectMGenderByReaction('male-message', '👍', { MALE: 'male-message', FEMALE: 'female-message' }), 'MALE');
assert.equal(selectMGenderByReaction('female-message', '❤️', { MALE: 'male-message', FEMALE: 'female-message' }), 'FEMALE');
assert.equal(selectMGenderByReaction('other-message', '👍', { MALE: 'male-message', FEMALE: 'female-message' }), '');
assert.equal(selectMGenderByReaction('male-message', '', { MALE: 'male-message', FEMALE: 'female-message' }), '');
