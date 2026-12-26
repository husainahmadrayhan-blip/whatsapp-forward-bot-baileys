'use strict';

function normalizeMakeDigits(value) {
  const bangla = '০১২৩৪৫৬৭৮৯';
  const english = '0123456789';
  return String(value || '').replace(/[০-৯]/g, digit => {
    const index = bangla.indexOf(digit);
    return index >= 0 ? english[index] : digit;
  });
}

function normalizeMakeAddressValue(value) {
  return String(value || '')
    .replace(/\r/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeMakeAddressLines(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .split(/\n+/)
    .map(line => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function isBilingualMakeAddressInput(value) {
  const text = String(value || '').trim();
  return /[\u0980-\u09ff]/u.test(text) && /[A-Za-z]/u.test(text);
}

function selectMakeAddressInput(text, quotedText) {
  const direct = String(text || '').trim();
  const quoted = String(quotedText || '').trim();
  return isBilingualMakeAddressInput(direct) || !quoted ? direct : quoted;
}

function splitMakeAddresses(rawText, options = {}) {
  const preserveLines = options.preserveLines === true;
  const normalize = preserveLines ? normalizeMakeAddressLines : normalizeMakeAddressValue;
  let raw = String(rawText || '').replace(/\r/g, '');
  const bnParts = [];
  const enParts = [];

  raw = raw
    .replace(/(?:স্থায়ী|স্থায়ী)\s+ঠিকানা\s*(?:\(\s*বাংলা\s*\)|বাংলা)?\s*[::-]?/giu, '\n@@BN@@\n')
    .replace(/Permanent\s+Address\s*(?:\(\s*English\s*\))?\s*[::-]?/giu, '\n@@PERMANENT@@\n')
    .replace(/(?:বাংলা|Bangla|BN)\s*[::-]\s*/iu, '\n@@BN@@\n')
    .replace(/(?:English|ইংরেজি|EN)\s*[::-]\s*/iu, '\n@@EN@@\n');

  const markedLines = raw.split(/\n+/).map(line => line.trim()).filter(Boolean);
  let section = '';
  for (const line of markedLines) {
    if (line === '@@BN@@') {
      section = 'bn';
      continue;
    }
    if (line === '@@PERMANENT@@' || line === '@@EN@@') {
      section = 'en';
      continue;
    }
    if (section === 'bn') {
      bnParts.push(line);
      continue;
    }
    if (section === 'en') {
      enParts.push(line);
      continue;
    }

    const hasBangla = /[\u0980-\u09ff]/.test(line.replace(/[০-৯]/g, ''));
    const hasLatin = /[A-Za-z]/.test(line);
    if (hasBangla) bnParts.push(line);
    else if (hasLatin) enParts.push(line);
  }

  return {
    addressBn: normalize(bnParts.join(preserveLines ? '\n' : ' ')),
    addressEn: normalize(enParts.join(preserveLines ? '\n' : ' '))
  };
}

function validateMakeAddressPair(addressBn, addressEn, options = {}) {
  const normalize = options.preserveLines === true ? normalizeMakeAddressLines : normalizeMakeAddressValue;
  const bn = normalize(addressBn);
  const en = normalize(normalizeMakeDigits(addressEn));
  const problems = [];
  if (!bn) problems.push('বাংলা ঠিকানা খালি');
  if (!en) problems.push('English address খালি');
  if (bn && !/[\u0980-\u09ff]/.test(bn)) problems.push('বাংলা ঠিকানায় বাংলা অক্ষর নেই');
  if (bn && /[A-Za-z]/.test(bn)) problems.push('বাংলা ঠিকানায় English শব্দ/অক্ষর ঢুকে গেছে');
  if (en && !/[A-Za-z]/.test(en)) problems.push('English address-এ English অক্ষর নেই');
  if (en && /[\u0980-\u09ff]/.test(en)) problems.push('English address-এর মধ্যে বাংলা ঢুকেছে');
  return { ok: problems.length === 0, problems, addressBn: bn, addressEn: en };
}

function parseMakeAddressPair(rawText, options = {}) {
  const parsed = splitMakeAddresses(rawText, options);
  return validateMakeAddressPair(parsed.addressBn, parsed.addressEn, options);
}

function capitalizeMakeEnglishAddress(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

module.exports = {
  capitalizeMakeEnglishAddress,
  isBilingualMakeAddressInput,
  normalizeMakeAddressLines,
  normalizeMakeAddressValue,
  normalizeMakeDigits,
  parseMakeAddressPair,
  selectMakeAddressInput,
  splitMakeAddresses,
  validateMakeAddressPair
};
