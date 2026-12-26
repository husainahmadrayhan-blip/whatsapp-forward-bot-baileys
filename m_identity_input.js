'use strict';

const districts = require('./Make-Server/make-districts.json');
const { normalizeMakeDigits } = require('./make_address_input');

function extractMBrn(value) {
  const input = normalizeMakeDigits(String(value || '')).trim();
  const numbers = [...input.matchAll(/(?<!\d)\d{16,18}(?!\d)/g)].map(match => match[0]);
  if (numbers.length !== 1 || numbers[0].length !== 17) {
    const length = numbers[0]?.length || 0;
    if (numbers.length > 1) throw new Error('একাধিক BRN পাওয়া গেছে। একটি ১৭ ডিজিটের BRN পাঠান।');
    if (length === 16) throw new Error('আপনি ১৬ ডিজিটের BRN দিয়েছেন। জন্ম নিবন্ধন নম্বর অবশ্যই ১৭ ডিজিট হতে হবে।');
    if (length) throw new Error(`BRN-এ ${length}টি ডিজিট পাওয়া গেছে; অবশ্যই ১৭ ডিজিট হতে হবে।`);
    throw new Error('মেসেজে ১৭ ডিজিটের BRN পাওয়া যায়নি।');
  }
  return numbers[0];
}

function normalizeDistrictText(value) {
  return normalizeMakeDigits(String(value || ''))
    .normalize('NFKC')
    .trim()
    .replace(/^(?:জেলা|district|zilla)\s*[:：-]?\s*/iu, '')
    .replace(/(?:[,،\s]+)(?:বাংলাদেশ|bangladesh)\s*$/iu, '')
    .toLocaleLowerCase('en')
    .replace(/[^a-z0-9\u0980-\u09ff]/gu, '');
}

function resolveMBirthDistrict(value) {
  const normalized = normalizeDistrictText(value);
  if (!normalized) return null;
  return districts.find(district =>
    normalizeDistrictText(district.bn) === normalized ||
    normalizeDistrictText(district.en) === normalized
  ) || null;
}

function normalizeMGender(value) {
  const text = String(value || '').normalize('NFKC').trim().toLocaleLowerCase('en');
  if (/(?:মহিলা|নারী|female|♀)/u.test(text) || /^f$/u.test(text)) return 'FEMALE';
  if (/(?:পুরুষ|male|♂)/u.test(text) || /^m$/u.test(text)) return 'MALE';
  return '';
}

function selectMGenderByReaction(targetId, reactionText, messageIds) {
  if (!String(targetId || '').trim() || !String(reactionText || '').trim()) return '';
  if (String(targetId) === String(messageIds?.MALE || '')) return 'MALE';
  if (String(targetId) === String(messageIds?.FEMALE || '')) return 'FEMALE';
  return '';
}

module.exports = {
  extractMBrn,
  normalizeMGender,
  resolveMBirthDistrict,
  selectMGenderByReaction
};
