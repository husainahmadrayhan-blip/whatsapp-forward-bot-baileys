'use strict';

const VERIFIED_NAME_FIELDS = Object.freeze([
  Object.freeze({ source: 'firstNameBn', target: 'firstBn', label: 'বাংলা প্রথম নাম' }),
  Object.freeze({ source: 'lastNameBn', target: 'lastBn', label: 'বাংলা শেষ নাম' }),
  Object.freeze({ source: 'firstNameEn', target: 'firstEn', label: 'English first name' }),
  Object.freeze({ source: 'lastNameEn', target: 'lastEn', label: 'English last name' })
]);

function normalizeVerifiedName(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Resolve only the four explicit Verified JSON person fields. Full-name
 * aliases (person.nameBn/person.nameEn) are intentionally never consulted.
 */
function resolveVerifiedNames(person) {
  const source = person && typeof person === 'object' && !Array.isArray(person) ? person : null;
  const names = { firstBn: '', lastBn: '', firstEn: '', lastEn: '' };
  const missing = [];
  const invalid = [];

  if (!source) {
    missing.push(...VERIFIED_NAME_FIELDS.map(field => field.source));
  } else {
    for (const field of VERIFIED_NAME_FIELDS) {
      const raw = source[field.source];
      if (typeof raw !== 'string') {
        missing.push(field.source);
        if (raw !== undefined && raw !== null) invalid.push(field.source);
        continue;
      }
      const normalized = normalizeVerifiedName(raw);
      names[field.target] = normalized;
      if (!normalized) missing.push(field.source);
    }
  }

  return {
    ...names,
    valid: missing.length === 0 && invalid.length === 0,
    missing,
    invalid,
    report: VERIFIED_NAME_FIELDS.map(field => ({
      field: field.source,
      overlayId: field.target,
      present: !!names[field.target],
      validType: !invalid.includes(field.source)
    }))
  };
}

module.exports = { resolveVerifiedNames, normalizeVerifiedName, VERIFIED_NAME_FIELDS };
