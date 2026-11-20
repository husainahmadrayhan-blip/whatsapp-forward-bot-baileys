/**
 * BDRIS Application JSON Validator & Field Mapper (V153 API-ONLY)
 * ===============================================================
 * Validates the parser's JSON against the application schema used by the
 * existing BDRIS workflow (template: text_to_json.js createTemplate; DOM ids
 * verified from the Extension content.js: person fields, father/mother blocks,
 * and the geo cascade ids used by the Extension's birthPlace/permAddr/prsntAddr
 * prefixes plus LocationId and GeolocationId).
 *
 * Produces a field-by-field report:
 *   mapped                 - parsed value present and correctly mapped
 *   missingFromData        - field allowed blank by the user (never invented)
 *   rejected               - value violates format rules (blocks submission)
 *   requiresConfirmation   - cannot be verified without live BDRIS evidence
 *
 * Blank OPTIONAL fields never block; blank MANDATORY fields return a clear
 * error naming the exact field. No value is ever invented.
 */

'use strict';

const { isEmptyValue, resolveGeoAddress, normalizeDigits, isCityCorp } = require('./text_to_json');
const { mapReactJsonToApiFields } = require('./bdris-react-json-mapper');

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
const MOBILE_RE = /^01[3-9]\d{8}$/;
const GENDERS = ['MALE', 'FEMALE', 'OTHER'];

function isBlank(v) { return v === undefined || v === null || isEmptyValue(v) || String(v).trim() === ''; }

// Nationality/country ids verified against existing template defaults ('1' = Bangladesh).
// isCityCorp is provided by ./text_to_json (city corporation / paurasava
// addresses use the ward cascade instead of union).

function validateAddress(addr, group, report) {
  const a = addr || {};
  const push = (field, status, note) => report.fields.push({ group, field, status, note: note || '' });
  const g = a.geo || { resolved: false, unmatched: [] };
  const cityCorp = isCityCorp(a);

  // Country: '1' is the only value used by the existing template.
  if (!isBlank(a.country) && String(a.country) === '1') push('country', 'mapped', '1=Bangladesh (template-verified)');
  else push('country', 'missingFromData', 'default 1 not set');

  for (const [field, label] of [['division', 'division'], ['district', 'district'], ['upazila', 'upazila'], ['union', 'union']]) {
    if (isBlank(a[field])) {
      // City corporation / paurasava addresses legitimately have no union
      // (the BDRIS form uses the ward cascade instead: WardInCityCorp).
      if (field === 'union' && cityCorp) push(field, 'mapped', 'city corporation: union not used (ward cascade)');
      else push(field, 'missingFromData', `${label} required for Bangladeshi address`);
    }
    else if (g.unmatched.includes(field) && !(field === 'union' && cityCorp)) push(field, 'rejected', 'not found in Geo Data (never guessed)');
    else {
      const idField = field === 'district' ? 'districtId' : field === 'upazila' ? 'upazilaId' : field === 'union' ? 'unionId' : null;
      push(field, 'mapped', idField && g[idField] != null ? `geoId=${g[idField]}` : 'matched');
    }
  }
  if (isBlank(a.ward)) push('ward', 'requiresConfirmation', 'ward blank; Geo Data contains no ward lists, ID cannot be verified offline');
  else push('ward', 'requiresConfirmation', `ward=${normalizeDigits(a.ward)}; ward ID cannot be verified offline (Geo Data wards empty)`);
  for (const f of ['postOfficeBn', 'postOfficeEn', 'villageBn', 'villageEn', 'houseRoadBn', 'houseRoadEn', 'postCode', 'area']) {
    if (isBlank(a[f])) push(f, 'missingFromData', 'optional (not supplied; never invented)');
    else push(f, 'mapped');
  }
}

function validate(json, options = {}) {
  const report = {
    ok: true,
    blockingErrors: [],
    warnings: [],
    fields: [],
    missingFromParser: [],
    sourceSchema: 'text_to_json.js createTemplate (person/father/mother/birthPlace/permanentAddress/presentAddress/mobile)',
  };
  const push = (field, status, note) => report.fields.push({ group: 'root', field, status, note: note || '' });
  const person = json?.person || {};
  const father = json?.father || {};
  const mother = json?.mother || {};

  // ---- child (mandatory core) ----
  if (isBlank(person.firstNameBn)) { report.blockingErrors.push('person.firstNameBn (বাংলা নাম) is mandatory'); push('person.firstNameBn', 'rejected', 'mandatory, blank'); }
  else push('person.firstNameBn', 'mapped');
  if (isBlank(person.firstNameEn)) { report.blockingErrors.push('person.firstNameEn is mandatory'); push('person.firstNameEn', 'rejected', 'mandatory, blank'); }
  else push('person.firstNameEn', 'mapped');
  if (isBlank(person.birthDate)) { report.blockingErrors.push('person.birthDate is mandatory'); push('person.birthDate', 'rejected', 'mandatory, blank'); }
  else if (!DATE_RE.test(person.birthDate)) { report.blockingErrors.push(`person.birthDate format invalid: "${person.birthDate}" (expected dd/mm/yyyy)`); push('person.birthDate', 'rejected', 'bad date format'); }
  else push('person.birthDate', 'mapped', 'dd/mm/yyyy');
  if (isBlank(person.gender)) { report.blockingErrors.push('person.gender is mandatory'); push('person.gender', 'rejected', 'mandatory, blank'); }
  else if (!GENDERS.includes(person.gender)) { report.blockingErrors.push(`person.gender invalid: "${person.gender}" (expected MALE/FEMALE/OTHER)`); push('person.gender', 'rejected'); }
  else push('person.gender', 'mapped', 'BDRIS dropdown code');
  if (isBlank(person.childOrder)) push('person.childOrder', 'missingFromData', 'defaults to 01');
  else {
    const order = normalizeDigits(person.childOrder);
    if (!/^\d{1,2}$/.test(order)) push('person.childOrder', 'rejected', 'expected 1-2 digit order');
    else push('person.childOrder', 'mapped', `normalized to ${order.padStart(2, '0')}`);
  }
  // Child NID: optional at birth registration (newborn has none).
  if (isBlank(person.nid || (json.nid))) push('person.nid', 'missingFromData', 'child NID optional for birth registration');

  // ---- parents: names mandatory ----
  for (const [key, label] of [['father', 'Father'], ['mother', 'Mother']]) {
    const p = json?.[key] || {};
    if (isBlank(p.nameBn)) { report.blockingErrors.push(`${key}.nameBn is mandatory`); report.fields.push({ group: key, field: 'nameBn', status: 'rejected', note: 'mandatory, blank' }); }
    else report.fields.push({ group: key, field: 'nameBn', status: 'mapped' });
    if (isBlank(p.nameEn)) { report.blockingErrors.push(`${key}.nameEn is mandatory`); report.fields.push({ group: key, field: 'nameEn', status: 'rejected', note: 'mandatory, blank' }); }
    else report.fields.push({ group: key, field: 'nameEn', status: 'mapped' });
    // Nationality: template-verified default '1'.
    if (isBlank(p.nationality)) { p.nationality = '1'; report.fields.push({ group: key, field: 'nationality', status: 'missingFromData', note: "default '1' (Bangladesh) applied" }); }
    else report.fields.push({ group: key, field: 'nationality', status: 'mapped', note: String(p.nationality) === '1' ? '1=Bangladesh' : 'custom id (requires confirmation)' });
    // Parent identifiers: BDRIS accepts NID or BRN; neither alone was verifiable offline.
    if (isBlank(p.nid) && isBlank(p.brn)) report.fields.push({ group: key, field: 'nid/brn', status: 'requiresConfirmation', note: 'no parent identifier supplied; BDRIS may require at least one — confirm on live form' });
    else if (!isBlank(p.nid) && !/^\d{8,13}$/.test(normalizeDigits(p.nid))) { report.blockingErrors.push(`${key}.nid format invalid: "${p.nid}" (expected 8-13 digits)`); report.fields.push({ group: key, field: 'nid', status: 'rejected' }); }
    else report.fields.push({ group: key, field: 'nid', status: 'mapped' });
    if (isBlank(p.brn)) report.fields.push({ group: key, field: 'brn', status: 'missingFromData', note: 'optional when NID supplied' });
    else report.fields.push({ group: key, field: 'brn', status: 'mapped' });
    if (isBlank(p.birthDate)) report.fields.push({ group: key, field: 'birthDate', status: 'missingFromData', note: 'optional when NID supplied' });
    else if (!DATE_RE.test(p.birthDate)) { report.blockingErrors.push(`${key}.birthDate format invalid: "${p.birthDate}"`); report.fields.push({ group: key, field: 'birthDate', status: 'rejected' }); }
    else report.fields.push({ group: key, field: 'birthDate', status: 'mapped' });
  }

  // ---- addresses ----
  validateAddress(json?.birthPlace, 'birthPlace', report);
  validateAddress(json?.permanentAddress, 'permanentAddress', report);
  validateAddress(json?.presentAddress, 'presentAddress', report);

  // ---- mobile ----
  const otpMobile = normalizeDigits(options.otpMobile || '');
  if (!isBlank(json?.mobile)) {
    if (!MOBILE_RE.test(normalizeDigits(json.mobile))) { report.blockingErrors.push(`mobile format invalid: "${json.mobile}" (expected 01XXXXXXXXX)`); push('mobile', 'rejected'); }
    else push('mobile', 'mapped', '11-digit BD mobile from application JSON');
  } else if (MOBILE_RE.test(otpMobile)) {
    push('mobile', 'mapped', 'separate OTP delivery number configured outside application JSON');
  } else {
    report.warnings.push('OTP delivery number will be requested after document upload');
    push('mobile', 'missingFromData', 'OTP number is collected separately after documents');
  }

  // ---- silent-discard audit ----
  for (const [k, v] of Object.entries(json?.extra || {})) {
    report.warnings.push(`supplied but not part of the schema (kept in extra): ${k}=${String(v).slice(0, 40)}`);
  }

  report.ok = report.blockingErrors.length === 0;
  return report;
}

/**
 * Maps validated application JSON to the final multipart submit fields.
 * Field names follow the DOM element ids verified in the Extension content.js
 * (fatherNameBn/fatherNameEn/motherNameBn and the birthPlace, permAddr and
 * prsntAddr prefixes with LocationId/GeolocationId). The exact multipart
 * parameter names of the /br/application endpoint were NOT verifiable offline
 * and are therefore emitted 1:1 from these verified ids and flagged
 * requiresConfirmation.
 */
function applicationToSubmitFields(json, { attachmentIds = {} } = {}) {
  const f = {};
  const person = json?.person || {};
  const order = normalizeDigits(person.childOrder || '01');
  f.firstNameBn = person.firstNameBn || '';
  f.firstNameEn = person.firstNameEn || '';
  f.lastNameBn = person.lastNameBn || '';
  f.lastNameEn = person.lastNameEn || '';
  f.applicantName = [person.firstNameEn, person.lastNameEn].filter(v => !isBlank(v)).join(' ') || [person.firstNameBn, person.lastNameBn].filter(v => !isBlank(v)).join(' ');
  f.birthDate = person.birthDate || '';
  f.childOrder = /^\d{1,2}$/.test(order) ? order.padStart(2, '0') : '01';
  f.gender = person.gender || '';
  if (!isBlank(person.nid)) f.nid = person.nid;
  for (const key of ['father', 'mother']) {
    const p = json?.[key] || {};
    f[`${key}Nationality`] = p.nationality || '1';
    f[`${key}NameBn`] = p.nameBn || '';
    f[`${key}NameEn`] = p.nameEn || '';
    f[`${key}Brn`] = p.brn || '';
    f[`${key}BirthDate`] = p.birthDate || '';
    f[`${key}Gender`] = key === 'father' ? 'MALE' : 'FEMALE';
    if (!isBlank(p.nid)) f[`${key}Nid`] = p.nid;
    // Passport ids verified in Extension content.js (fatherPassportNumber / motherPassportNumber).
    if (!isBlank(p.passport)) f[`${key}PassportNumber`] = p.passport;
  }
  // Geo cascade: names + resolved ids. If the supplied JSON carries no geo
  // object, re-resolve from Geo Data here (exact name match, never guessed).
  for (const [prefix, addr] of [['birthPlace', json?.birthPlace], ['permAddr', json?.permanentAddress], ['prsntAddr', json?.presentAddress]]) {
    const a = addr || {};
    const g = a.geo && (a.geo.resolved || a.geo.apiResolved === true || a.geo.unmatched?.length || a.geo.districtId != null) ? a.geo : resolveGeoAddress({ country: a.country || '1', division: a.division, district: a.district, upazila: a.upazila, union: a.union, ward: a.ward }).geo;
    const cityCorp = isCityCorp(a);
    f[`${prefix}Country`] = a.country || '1';
    f[`${prefix}Div`] = g.resolved && !isBlank(a.division) ? String(a.division).replace(/\s*বিভাগ\s*$/,'') : (a.division || '');
    f[`${prefix}Dist`] = a.district || '';
    f[`${prefix}CityCorpCantOrUpazila`] = a.upazila || '';
    // City-corp flow fills the ward cascade instead of PaurasavaOrUnion.
    if (!isBlank(a.union)) f[`${prefix}PaurasavaOrUnion`] = a.union;
    if (cityCorp) f[`${prefix}WardInCityCorp`] = normalizeDigits(a.ward || '');
    else if (!isBlank(a.ward)) f[`${prefix}WardInPaurasavaOrUnion`] = normalizeDigits(a.ward || '');
    f[`${prefix}Area`] = a.area || '';
    // Only a live BDRIS Geo API result may be used as final LocationId.
    // Offline district/upazila/union cache IDs are not interchangeable.
    const liveGeoId = g.apiResolved === true
      ? (g.bdrisLocationId ?? g.locationId ?? null) : null;
    const validLiveGeoId = liveGeoId !== null && /^\d+$/.test(String(liveGeoId).trim());
    f[`${prefix}LocationId`] = validLiveGeoId ? String(liveGeoId).trim() : '';
    f[`${prefix}GeolocationId`] = f[`${prefix}LocationId`];
    f[`${prefix}PostOfc`] = a.postOfficeBn || '';
    f[`${prefix}PostOfcEn`] = a.postOfficeEn || '';
    f[`${prefix}PostCode`] = a.postCode || '';
    f[`${prefix}Bn`] = [a.villageBn, a.houseRoadBn].filter(Boolean).join(', ');
    f[`${prefix}En`] = [a.villageEn, a.houseRoadEn].filter(Boolean).join(', ');
  }
  f.mobile = json?.mobile || '';
  // Attachment ids produced by /admin/doc/upload (files[].id) for THIS session only.
  // Keep the legacy flat fields used by existing Extension contracts, and
  // also include the nested personInfoForBirth/address fields consumed by
  // the API-only endpoint. Both are derived from the same immutable React JSON.
  Object.assign(f, mapReactJsonToApiFields(json));
  for (const [typeId, attachmentId] of Object.entries(attachmentIds)) {
    f[`attachment_${typeId}`] = String(attachmentId);
  }
  return f;
}

module.exports = { validate, applicationToSubmitFields, isBlank, isCityCorp };
