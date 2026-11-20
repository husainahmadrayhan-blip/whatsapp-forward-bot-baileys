'use strict';
const assert = require('node:assert/strict');
const app = require('./react-application');

const base = app.parseCommand('/আবেদন জুন-07');
const birthPresent = app.parseCommand('/আবেদন জুন-07/2');
const noCertificate = app.parseCommand('/আবেদন জুন-07/0');
const combinedA = app.parseCommand('/আবেদন জুন-07/0/2');
const combinedB = app.parseCommand('/আবেদন জুন-07/2/0');
assert.equal(base.mode, 'permanentPresent');
assert.equal(base.suppressCertificate, false);
assert.equal(birthPresent.mode, 'birthPresent');
assert.equal(app.officeTypeForCommand(birthPresent), 'BIRTHPLACE', '/2 must select BDRIS birthplace office');
assert.equal(app.officeTypeForCommand(base), 'PERMANENT', 'default command keeps permanent office selection');
assert.equal(birthPresent.suppressCertificate, false);
assert.equal(noCertificate.mode, 'permanentPresent');
assert.equal(noCertificate.suppressCertificate, true);
for (const command of [combinedA, combinedB]) {
  assert.equal(command.mode, 'birthPresent');
  assert.equal(command.suppressCertificate, true);
}
assert.equal(app.parseCommand('//আবেদন জুন-07').suppressCertificate, true, 'legacy // remains supported');

const original = {
  person: { firstNameBn: 'পরীক্ষা', birthDate: '01/01/2000' },
  birthPlace: { district: 'পুরোনো জন্ম জেলা', postOfficeBn: 'পুরোনো ডাকঘর' },
  permanentAddress: { district: 'স্থায়ী জেলা', upazila: 'স্থায়ী উপজেলা', postOfficeBn: 'স্থায়ী ডাকঘর', villageBn: 'স্থায়ী গ্রাম', houseRoadBn: 'স্থায়ী হোল্ডিং' },
  presentAddress: { district: 'পুরোনো বর্তমান জেলা' }
};
const selectedCandidate = { address: { district: 'নির্বাচিত স্থায়ী জেলা', villageBn: 'নির্বাচিত স্থায়ী গ্রাম' } };
const selected = app.withOffice(original, birthPresent, selectedCandidate);
assert.equal(selected.birthPlace.district, birthPresent.office.address.district);
assert.equal(selected.presentAddress.district, (birthPresent.office.presentAddress || birthPresent.office.address).district);
assert.equal(selected.permanentAddress.district, selectedCandidate.address.district, '/2 permanent address must remain the selected JSON candidate');
assert.deepEqual(selected.permanentAddress, selectedCandidate.address, '/2 must copy the selected address candidate into permanent JSON only');

const editedReview = {
  person: original.person,
  birthPlace: {},
  permanentAddress: { district: 'Review-এ সংশোধিত স্থায়ী জেলা', villageBn: 'সংশোধিত গ্রাম' },
  presentAddress: { district: 'ভুল করে বদলে যাওয়া বর্তমান জেলা' }
};
const restored = app.restoreOfficeAddressSelection({ reviewCommand: birthPresent }, editedReview);
assert.equal(restored.birthPlace.district, birthPresent.office.address.district, '/2 review must restore office birthplace');
assert.equal(restored.presentAddress.district, (birthPresent.office.presentAddress || birthPresent.office.address).district, '/2 review must restore office present address');
assert.equal(restored.permanentAddress.district, editedReview.permanentAddress.district, '/2 review must preserve edited permanent JSON');
assert.equal(app.officeTypeForCommand(birthPresent), 'BIRTHPLACE', '/2 must select BDRIS birthplace office');

const skipped = app.withOffice(original, noCertificate, null);
assert.equal(skipped.permanentAddress.district, noCertificate.office.address.district);
assert.equal(skipped.presentAddress.district, (noCertificate.office.presentAddress || noCertificate.office.address).district);
assert.equal(app.officeTypeForCommand(noCertificate), 'PERMANENT');
console.log('react-application office modifier tests passed');
