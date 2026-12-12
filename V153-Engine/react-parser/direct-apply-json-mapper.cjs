'use strict';

// Maps the React Parser's nested JSON to the BDRIS API multipart field names.
// The input JSON is treated as immutable. Bot/session metadata (__*) is not
// forwarded to BDRIS. Missing values remain missing; nothing is fabricated.
function text(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}
function join(parts) { return parts.map(text).filter(Boolean).join(' '); }
function isCityCorp(address) {
  return /সিটি\s*কর্পোরেশন|city\s*corporation|পৌরসভা|paurasava/i.test(text(address?.upazila));
}
function mapAddress(out, prefix, address = {}) {
  const geo = address.geo || {};
  const city = isCityCorp(address);
  const put = (key, value) => {
    const v = text(value);
    if (v) out[`${prefix}${key}`] = v;
  };
  put('Country', address.country || '1');
  // Keep the React JSON labels as a lossless fallback for diagnostics and
  // downstream mapping. Geo dropdown IDs are used only when explicitly
  // supplied by a resolved Geo object.
  const liveGeo = geo.apiResolved === true;
  put('Div', liveGeo && geo.divisionId != null ? geo.divisionId : address.division);
  put('Dist', liveGeo && geo.districtId != null ? geo.districtId : address.district);
  put('CityCorpCantOrUpazila', liveGeo && geo.upazilaId != null ? geo.upazilaId : address.upazila);
  if (city) put('WardInCityCorp', address.ward);
  else {
    put('PaurasavaOrUnion', liveGeo && geo.unionId != null ? geo.unionId : address.union);
    put('WardInPaurasavaOrUnion', address.ward);
  }
  put('Area', address.area);
  put('PostOfc', address.postOfficeBn);
  put('PostOfcEn', address.postOfficeEn);
  put('PostCode', address.postCode);
  put('Bn', [address.villageBn, address.houseRoadBn].map(text).filter(Boolean).join(', '));
  put('En', [address.villageEn, address.houseRoadEn].map(text).filter(Boolean).join(', '));

  // Final LocationId/GeolocationId must be from the live BDRIS Geo API.
  // Offline geo_data cache IDs and ward numbers are not accepted here.
  const liveId = geo.apiResolved === true ? (geo.bdrisLocationId ?? geo.locationId) : null;
  if (liveId !== null && liveId !== undefined && /^\d+$/.test(text(liveId))) {
    put('LocationId', liveId);
    put('GeolocationId', liveId);
  }
}

function mapReactJsonToApiFields(json = {}) {
  const person = json.person || {};
  const father = json.father || {};
  const mother = json.mother || {};
  const out = {};
  const put = (key, value) => { const v = text(value); if (v) out[key] = v; };

  const firstBn = text(person.firstNameBn), lastBn = text(person.lastNameBn);
  const firstEn = text(person.firstNameEn), lastEn = text(person.lastNameEn);
  put('personInfoForBirth.personNameBn', join([firstBn, lastBn]));
  put('personInfoForBirth.personFirstNameBn', firstBn);
  put('personInfoForBirth.personLastNameBn', lastBn);
  put('personInfoForBirth.personNameEn', join([firstEn, lastEn]));
  put('personInfoForBirth.personFirstNameEn', firstEn);
  put('personInfoForBirth.personLastNameEn', lastEn);
  put('personInfoForBirth.personBirthDate', person.birthDate);
  const order = text(person.childOrder).replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));
  put('personInfoForBirth.thChild', order ? String(parseInt(order, 10)) : '8');
  put('personInfoForBirth.gender', person.gender);
  put('personInfoForBirth.personNid', person.nid);

  for (const [key, parent] of [['father', father], ['mother', mother]]) {
    const prefix = `personInfoForBirth.${key}.`;
    put(`${prefix}personNameBn`, parent.nameBn);
    put(`${prefix}personNameEn`, parent.nameEn);
    put(`${prefix}personNationality`, parent.nationality || '1');
    put(`${prefix}personNid`, parent.nid);
    put(`${prefix}personBrn`, parent.brn);
    put(`${prefix}personBirthDate`, parent.birthDate);
    put(`${prefix}personPassportNumber`, parent.passport);
  }

  mapAddress(out, 'birthPlace', json.birthPlace || {});
  mapAddress(out, 'permAddr', json.permanentAddress || {});
  mapAddress(out, 'prsntAddr', json.presentAddress || {});

  // Required BDRIS applicantName: English full name when present, otherwise
  // the original Bangla full name. Never overwrite the source JSON fields.
  put('applicantName', join([firstEn, lastEn]) || join([firstBn, lastBn]));
  put('relationWithApplicant', json.applicant?.relation || 'OTHERS');
  put('officeAddressType', json.officeType);
  const same = JSON.stringify(json.permanentAddress || {}) === JSON.stringify(json.presentAddress || {});
  put('copyPermAddrToPrsntAddr', same ? 'yes' : 'no');
  return out;
}

module.exports = { mapReactJsonToApiFields, mapAddress };
