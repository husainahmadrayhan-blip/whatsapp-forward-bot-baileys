'use strict';

const CANDIDATES = Object.freeze({
  1: Object.freeze(['41', '31', '21']),
  2: Object.freeze(['40', '30', '20']),
});

function birthYearFrom(value) {
  const s = String(value || '').trim();
  const iso = s.match(/^\s*((?:19|20)\d{2})[-/.]\d{1,2}[-/.]\d{1,2}\s*$/);
  if (iso) return Number(iso[1]);
  const suffix = s.match(/(?:^|\D)((?:19|20)\d{2})\s*$/);
  if (suffix) return Number(suffix[1]);
  const parts = s.split(/[/.\-]/).map(x => x.trim());
  if (parts.length === 3 && /^\d{4}$/.test(parts[2])) return Number(parts[2]);
  return 0;
}

function resolveDocumentTypeId(index, birthDate, availableOptionValues) {
  const idx = Number(index) || 1;
  const candidates = CANDIDATES[idx] || (idx === 1 ? CANDIDATES[1] : CANDIDATES[2]);
  const rawOpts = Array.isArray(availableOptionValues)
    ? availableOptionValues.map(x => String(x ?? '').trim()).filter(Boolean)
    : [];

  const matched = rawOpts.filter(value => candidates.includes(value));
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) {
    const year = birthYearFrom(birthDate);
    if (year >= 2013) {
      const preferred = idx === 1 ? '31' : '30';
      if (matched.includes(preferred)) return preferred;
    } else if (year >= 1900 && year <= 2100) {
      const preferred = idx === 1 ? '41' : '40';
      if (matched.includes(preferred)) return preferred;
    }
    return matched[0];
  }

  const fallbackOpts = rawOpts.filter(v => !/^(0|-1|select|choose)$/i.test(v));
  if (fallbackOpts.length > 0) return fallbackOpts[0];

  const year = birthYearFrom(birthDate);
  if (year >= 2013) return idx === 1 ? '31' : '30';
  if (year >= 1900 && year <= 2100) return idx === 1 ? '41' : '40';
  return idx === 1 ? '41' : '30';
}

function resolveUploadFieldName() {
  return 'files';
}

module.exports = { CANDIDATES, birthYearFrom, resolveDocumentTypeId, resolveUploadFieldName };
