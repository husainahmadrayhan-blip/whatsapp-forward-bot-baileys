'use strict';

/**
 * Document mapping copied from the working BDRIS AutoFill Extension.
 * Extension content.js selects the parent/address document from [41,31,21]
 * and the medical/birth document from [40,30,20]. Its verified comments state
 * that 31/30 are used for applications from 2013 onward, while 41/40 are for
 * older applications. The 21/20 values are retained as recognized legacy
 * candidates only when the live application page exposes them uniquely.
 *
 * API upload uses the same multipart file field as the Extension's input:
 * input[type=file][name="files"]. No .env document IDs are required.
 */

const CANDIDATES = Object.freeze({
  1: Object.freeze(['41', '31', '21']), // parent/address document
  2: Object.freeze(['40', '30', '20']), // medical/birth document
});

function birthYearFrom(value) {
  const s = String(value || '').trim();
  // Accept parser DD/MM/YYYY and ISO YYYY-MM-DD formats.
  const iso = s.match(/^\s*((?:19|20)\d{2})[-/.]\d{1,2}[-/.]\d{1,2}\s*$/);
  if (iso) return Number(iso[1]);
  const suffix = s.match(/(?:^|\D)((?:19|20)\d{2})\s*$/);
  if (suffix) return Number(suffix[1]);
  const parts = s.split(/[/.\-]/).map(x => x.trim());
  if ( parts.length === 3 && /^\d{4}$/.test(parts[2])) return Number(parts[2]);
  return 0;
}

function resolveDocumentTypeId(index, birthDate, availableOptionValues) {
  const candidates = CANDIDATES[index];
  if (!candidates) throw new Error(`Unsupported BDRIS document index: ${index}`);
  const available = Array.isArray(availableOptionValues)
    ? availableOptionValues.map(String).filter(value => candidates.includes(value))
    : [];
  if (available.length === 1) return available[0];
  if (available.length > 1) {
    throw new Error(`BDRIS document type ambiguous for document ${index}: ${available.join(', ')}`);
  }
  const year = birthYearFrom(birthDate);
  if (!year || year < 1900 || year > 2100) {
    throw new Error('Application birth year missing/invalid; cannot resolve BDRIS document type safely');
  }
  // Exact rule documented in the working Extension content.js.
  return year >= 2013 ? (index === 1 ? '31' : '30') : (index === 1 ? '41' : '40');
}

function resolveUploadFieldName() { return 'files'; }

module.exports = { CANDIDATES, birthYearFrom, resolveDocumentTypeId, resolveUploadFieldName };
