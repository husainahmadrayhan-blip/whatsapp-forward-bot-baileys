// V155 SCREENSHOT: verified-name-resolver.js
// Resolves the four name parts from the Verified JSON exactly as the existing
// parser/mapping (bdris-react-json-mapper.js) reads them:
//   person.firstNameBn / person.lastNameBn / person.firstNameEn / person.lastNameEn
// Never invents, merges or re-splits a name. Original values pass through unchanged.
'use strict';

const clean = value => String(value ?? '')
  .normalize('NFC')
  .replace(/[\u200b-\u200d\ufeff]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

function pickPerson(verifiedJson) {
  if (!verifiedJson || typeof verifiedJson !== 'object') return null;
  if (verifiedJson.person && typeof verifiedJson.person === 'object') return verifiedJson.person;
  if (verifiedJson.data?.person && typeof verifiedJson.data.person === 'object') return verifiedJson.data.person;
  return null;
}

// Returns { ok, names:{firstNameBn,lastNameBn,firstNameEn,lastNameEn}, missing:[], raw }
function resolveVerifiedNames(verifiedJson) {
  const person = pickPerson(verifiedJson);
  if (!person) {
    console.log('[ V155 SCREENSHOT ] verified JSON loaded: person block missing');
    return { ok: false, error: 'verified JSON-এ person block পাওয়া যায়নি', names: null, missing: ['person'] };
  }
  console.log('[ V155 SCREENSHOT ] verified JSON loaded');

  // Original verified values, untouched (no split, no casing change).
  const raw = {
    firstNameBn: clean(person.firstNameBn),
    lastNameBn: clean(person.lastNameBn),
    firstNameEn: clean(person.firstNameEn),
    lastNameEn: clean(person.lastNameEn)
  };

  const missing = [];
  for (const key of Object.keys(raw)) if (!raw[key]) missing.push(key);

  const names = { ...raw };
  for (const [key, label] of [
    ['firstNameBn', 'Bangla first name resolved'],
    ['lastNameBn', 'Bangla last name resolved'],
    ['firstNameEn', 'English first name resolved'],
    ['lastNameEn', 'English last name resolved']
  ]) {
    if (raw[key]) console.log(`[ V155 SCREENSHOT ] ${label}`);
    else console.warn(`[ V155 SCREENSHOT ] ${label.replace('resolved', 'not present in verified JSON')} (${key})`);
  }

  // A name overlay without any Bangla/English first name cannot represent the
  // submitted application at all — treat that as a resolution failure.
  const ok = Boolean(raw.firstNameBn || raw.firstNameEn);
  if (!ok) return { ok: false, error: 'Verified JSON-এ কোনো নামের অংশ পাওয়া যায়নি', names, missing, raw };
  return { ok: true, names, missing, raw };
}

module.exports = { resolveVerifiedNames, clean };
