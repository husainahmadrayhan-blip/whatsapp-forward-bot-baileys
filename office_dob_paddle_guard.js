'use strict';
const { normalizeBirthDate } = require('./office_matcher');

const DATE = /(?:\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/g;
const BIRTH = /(?:date\s*of\s*birth|det\s*of\s*brt|birth\s*date|\bbirth\b|জন্ম\s*তারিখ|জন্মতারিখ|জন্মের\s*তারিখ|in\s*word)/i;
const EXCLUDE = /(?:issue\s*date|date\s*of\s*issue|issuance\s*date|registration\s*date|date\s*of\s*registration|নিবন্ধনের\s*তারিখ|ইস্যু\s*তারিখ|প্রদানের\s*তারিখ)/i;

const ORDINALS = {
  first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, fouth: 4, '4th': 4,
  fifth: 5, fith: 5, '5th': 5, sixth: 6, '6th': 6, seventh: 7, '7th': 7, eighth: 8, eigth: 8, '8th': 8,
  ninth: 9, nineth: 9, '9th': 9, tenth: 10, '10th': 10, eleventh: 11, '11th': 11, twelfth: 12, twelveth: 12, '12th': 12,
  thirteenth: 13, '13th': 13, fourteenth: 14, '14th': 14, fifteenth: 15, '15th': 15, sixteenth: 16, '16th': 16,
  seventeenth: 17, '17th': 17, eighteenth: 18, '18th': 18, nineteenth: 19, '19th': 19,
  twentieth: 20, twenteth: 20,
  'twenty-first': 21, 'twenty first': 21, twentyfirst: 21, '21st': 21,
  'twenty-second': 22, 'twenty second': 22, twentysecond: 22, '22nd': 22,
  'twenty-third': 23, 'twenty third': 23, twentythird: 23, '23rd': 23,
  'twenty-fourth': 24, 'twenty fourth': 24, twentyfourth: 24, '24th': 24,
  'twenty-fifth': 25, 'twenty fifth': 25, twentyfifth: 25, '25th': 25,
  'twenty-sixth': 26, 'twenty sixth': 26, twentysixth: 26, '26th': 26,
  'twenty-seventh': 27, 'twenty seventh': 27, twentyseventh: 27, '27th': 27,
  'twenty-eighth': 28, 'twenty eighth': 28, twentyeighth: 28, '28th': 28,
  'twenty-ninth': 29, 'twenty ninth': 29, twentyninth: 29, '29th': 29,
  thirtieth: 30, '30th': 30, 'thirty-first': 31, 'thirty first': 31, thirtyfirst: 31, '31st': 31
};

const CARDINALS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
};

const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sept: 9, sep: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12
};

function normalizeDigitsToAscii(s) {
  return String(s || '')
    .replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[０-９]/g, d => String(d.charCodeAt(0) - 0xff10));
}

function cleanOcrWords(raw) {
  return normalizeDigitsToAscii(raw)
    .toLowerCase()
    .replace(/\btwo\s+thous[a-z]{0,5}\b/g, 'two thousand')
    .replace(/\bnineteen\s+hundr[a-z]{0,5}\b/g, 'nineteen hundred')
    .replace(/\b(janu[a-z]{2,5})\b/g, 'january')
    .replace(/\b(febru[a-z]{2,5})\b/g, 'february')
    .replace(/\b(septem[a-z]{2,5})\b/g, 'september')
    .replace(/\b(octo[a-z]{2,4})\b/g, 'october')
    .replace(/\b(novem[a-z]{2,5})\b/g, 'november')
    .replace(/\b(decem[a-z]{2,5})\b/g, 'december');
}

function parseEnglishWordsNumber(chunk) {
  const tokens = cleanOcrWords(chunk).replace(/[^a-z-]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const tok of tokens) {
    for (const part of tok.split('-')) {
      if (CARDINALS[part] !== undefined) total += CARDINALS[part];
    }
  }
  return total > 0 ? total : null;
}

function parseInWordDate(line, fallbackYears = []) {
  const raw = String(line || '');
  if (!raw.trim()) return null;
  const clean = cleanOcrWords(raw).replace(/^(?:in\s*word|inword|word)\s*[:\-]?\s*/i, '').trim();
  let day = null;
  const ordMatch = clean.match(/\b(thirty[-\s]?first|31st|twenty[-\s]?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|2[1-9](?:st|nd|rd|th)|first|second|third|fourth|fouth|fifth|fith|sixth|seventh|eighth|eigth|ninth|nineth|tenth|eleventh|twelfth|twelveth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenteth|thirtieth|(?:10|[1-9]|1[1-9]|20|30)(?:st|nd|rd|th))\b/i);
  if (ordMatch) {
    const key = ordMatch[1].toLowerCase().replace(/\s+/g, '-');
    day = ORDINALS[key] || ORDINALS[key.replace(/-/g, ' ')] || null;
  }
  if (!day) {
    const numDay = clean.match(/^(?:[:\s-]*)(\d{1,2})\b/);
    if (numDay && Number(numDay[1]) >= 1 && Number(numDay[1]) <= 31) day = Number(numDay[1]);
  }
  let month = null;
  for (const [mName, mNum] of Object.entries(MONTHS)) {
    if (new RegExp(`\\b${mName}\\b`, 'i').test(clean)) { month = mNum; break; }
  }
  if (!month) return null;
  let year = null;
  const yrNum = clean.match(/\b((?:19|20)\d{2})\b/);
  if (yrNum) year = Number(yrNum[1]);
  if (!year) {
    const afterMonth = clean.split(new RegExp(`\\b(?:${Object.keys(MONTHS).join('|')})\\b`, 'i'))[1] || '';
    const srcForYear = afterMonth || clean;
    if (/\btwo\s+thousand\b/i.test(srcForYear)) {
      const tail = srcForYear.replace(/^.*?\btwo\s+thousand\b/i, ' ');
      const rest = parseEnglishWordsNumber(tail);
      if (rest !== null) year = 2000 + rest;
    } else if (/\bnineteen\s+hundred\b/i.test(srcForYear)) {
      const tail = srcForYear.replace(/^.*?\bnineteen\s+hundred\b/i, ' ');
      const rest = parseEnglishWordsNumber(tail);
      if (rest !== null) year = 1900 + rest;
    }
  }
  if (!year && fallbackYears.length === 1) year = fallbackYears[0];
  if (!day || !month || !year || year < 1900 || year > 2100 || day > 31 || month > 12) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isReasonableBirthYear(y) {
  const maxY = new Date().getUTCFullYear() + 1;
  return Number.isInteger(y) && y >= 1915 && y <= maxY;
}

// When OCR reads the birth year wrong but the 17-digit BRN is right, override
// the DOB year using the BRN's first 4 digits (birth year). Supports English
// and Bengali digits directly in Node.js (no Python subprocess needed).
function normalizeDobWithBrn(dob, brn) {
  const toAscii = (s = '') => String(s).replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x09e6));
  const rawDob = toAscii(dob || '').trim();
  if (!rawDob) return '';

  const brnDigits = toAscii(brn || '').replace(/\D/g, '');
  const yrMatch = brnDigits.length === 17 ? brnDigits.match(/^(19|20)\d{2}/) : null;

  let day, month, year;
  let mIso = rawDob.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  let mDmy = rawDob.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);

  if (mIso) {
    year = Number(mIso[1]);
    month = Number(mIso[2]);
    day = Number(mIso[3]);
  } else if (mDmy) {
    day = Number(mDmy[1]);
    month = Number(mDmy[2]);
    year = Number(mDmy[3]);
  } else {
    return dob;
  }

  if (yrMatch) {
    year = Number(yrMatch[0]);
    if (day === 29 && month === 2) {
      const isLeap = (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
      day = isLeap ? 29 : 28;
    }
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return dob;
  }

  const yyyy = String(year).padStart(4, '0');
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');

  if (mIso) return `${yyyy}-${mm}-${dd}`;
  return `${dd}/${mm}/${yyyy}`;
}

async function extract(lines) {
  const rows = (lines || []).map(x => normalizeDigitsToAscii(String(x || '').trim())).filter(Boolean);
  const text = rows.join('\n');
  const brnMatch = text.replace(/\s+/g, '').match(/(?<!\d)(\d{17})(?!\d)/);
  const primaryBrn = brnMatch ? brnMatch[1] : '';
  const brnIndex = primaryBrn ? rows.findIndex(r => r.replace(/\s+/g, '').includes(primaryBrn)) : -1;
  const years = primaryBrn ? [Number(primaryBrn.slice(0, 4))].filter(y => isReasonableBirthYear(y)) : [];

  const belowDates = [];
  const labeledDates = [];
  const otherSafeDates = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const isExcluded = EXCLUDE.test(row) || (i > 0 && EXCLUDE.test(rows[i - 1]) && !BIRTH.test(row));
    if (isExcluded) continue;
    const hasBirthLabel = BIRTH.test(row) || (i > 0 && BIRTH.test(rows[i - 1])) || (i + 1 < rows.length && BIRTH.test(rows[i + 1]));
    const isBelowBrn = brnIndex >= 0 && i > brnIndex;

    for (const m of row.matchAll(DATE)) {
      const dob = normalizeBirthDate(m[0]);
      if (!dob) continue;
      const year = Number(dob.slice(0, 4));
      if (!isReasonableBirthYear(year)) continue;
      const yearMatchesBrn = years.length ? years.includes(year) : false;

      if (isBelowBrn && yearMatchesBrn) {
        belowDates.push({ dob, hasBirthLabel, index: i });
      } else if (yearMatchesBrn || hasBirthLabel) {
        otherSafeDates.push({ dob, hasBirthLabel, index: i });
      }
      if (hasBirthLabel) {
        labeledDates.push({ dob, yearMatchesBrn, index: i });
      }
    }
  }

  const uniqueBelow = [...new Set(belowDates.map(d => d.dob))];
  if (uniqueBelow.length === 1) {
    return { dob: normalizeDobWithBrn(uniqueBelow[0], primaryBrn), reason: 'brn-below-dob-verified-4digit', brnYears: years, brn: primaryBrn };
  }

  const uniqueOther = [...new Set(otherSafeDates.map(d => d.dob))];
  if (uniqueOther.length === 1 && years.length) {
    return { dob: normalizeDobWithBrn(uniqueOther[0], primaryBrn), reason: 'brn-17-verified-dob', brnYears: years, brn: primaryBrn };
  }

  // Fallback 1: In-Word date normalization
  const inWordDates = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (EXCLUDE.test(r)) continue;
    const hasInWordLabel = /\bin\s*word\b|\binword\b/i.test(r) || (i > 0 && /\bin\s*word\b|\binword\b/i.test(rows[i - 1]));
    const hasMonthWord = new RegExp(`\\b(?:${Object.keys(MONTHS).join('|')})\\b`, 'i').test(cleanOcrWords(r));
    if (hasInWordLabel || (hasMonthWord && /(?:first|second|third|fourth|fouth|fifth|fith|sixth|seventh|eighth|eigth|ninth|nineth|tenth|eleventh|twelfth|twelveth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenteth|thirtieth|twenty|thirty|\d{1,2}(?:st|nd|rd|th))\b/i.test(cleanOcrWords(r)))) {
      const combinedNext = i + 1 < rows.length && !EXCLUDE.test(rows[i + 1]) ? `${r} ${rows[i + 1]}` : r;
      const parsed = parseInWordDate(combinedNext, years) || parseInWordDate(r, years) || (i + 1 < rows.length ? parseInWordDate(rows[i + 1], years) : null);
      if (parsed) {
        const normalizedCandidate = primaryBrn ? normalizeDobWithBrn(parsed, primaryBrn) : parsed;
        const pYear = Number(normalizedCandidate.slice(0, 4));
        if (!years.length || years.includes(pYear)) inWordDates.push(normalizedCandidate);
      }
    }
  }
  const uniqueInWord = [...new Set(inWordDates)];
  if (uniqueInWord.length === 1) {
    return { dob: normalizeDobWithBrn(uniqueInWord[0], primaryBrn), reason: 'in-word-normalized', brnYears: years, brn: primaryBrn };
  }

  // Fallback 2: Birth-labeled date even if 17-digit BRN had a digit misread in its first 4 digits
  const uniqueLabeled = [...new Set(labeledDates.map(d => d.dob))];
  if (uniqueLabeled.length === 1) {
    return { dob: normalizeDobWithBrn(uniqueLabeled[0], primaryBrn), reason: 'birth-label-fallback', brnYears: years, brn: primaryBrn };
  }
  if (uniqueOther.length === 1) {
    return { dob: normalizeDobWithBrn(uniqueOther[0], primaryBrn), reason: 'birth-label', brnYears: years, brn: primaryBrn };
  }

  // Fallback 3: Single non-excluded reasonable birth date in OCR lines
  const allValidDates = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (EXCLUDE.test(row) || (i > 0 && EXCLUDE.test(rows[i - 1]))) continue;
    for (const m of row.matchAll(DATE)) {
      const dob = normalizeBirthDate(m[0]);
      if (!dob) continue;
      const yr = Number(dob.slice(0, 4));
      if (isReasonableBirthYear(yr)) allValidDates.push(dob);
    }
  }
  const uniqueAllValid = [...new Set(allValidDates)];
  if (uniqueAllValid.length === 1) {
    return { dob: normalizeDobWithBrn(uniqueAllValid[0], primaryBrn), reason: 'single-valid-date-fallback', brnYears: years, brn: primaryBrn };
  }

  return { dob: null, reason: (belowDates.length || otherSafeDates.length || labeledDates.length || uniqueAllValid.length) ? 'ambiguous-or-unlabeled' : 'no-safe-dob', brnYears: years, brn: primaryBrn };
}

module.exports = { extract, parseInWordDate, normalizeDobWithBrn };
