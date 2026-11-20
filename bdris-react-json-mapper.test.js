'use strict';
const assert = require('assert');
const { mapReactJsonToApiFields } = require('./bdris-react-json-mapper');
const sample = {
  applicant: { relation: 'SELF' }, officeType: 'BIRTHPLACE',
  birthPlace: { area: 'অঞ্চল - ৭', country: '1', district: 'ঢাকা', division: 'ঢাকা', houseRoadBn: '', houseRoadEn: '', postCode: '1214', postOfficeBn: 'বাসাবো-১২১৪', postOfficeEn: 'Basabo-1214', union: '', upazila: 'ঢাকা দক্ষিণ সিটি কর্পোরেশন', villageBn: 'দক্ষিণগাঁও', villageEn: 'Dakhingaon', ward: '৭৩' },
  permanentAddress: { area: 'অঞ্চল - ৭', country: '1', district: 'ঢাকা', division: 'ঢাকা', houseRoadBn: '', houseRoadEn: '', postCode: '1214', postOfficeBn: 'বাসাবো-১২১৪', postOfficeEn: 'Basabo-1214', union: '', upazila: 'ঢাকা দক্ষিণ সিটি কর্পোরেশন', villageBn: 'দক্ষিণগাঁও', villageEn: 'Dakhingaon', ward: '৭৩' },
  presentAddress: { area: 'অঞ্চল - ৭', country: '1', district: 'ঢাকা', division: 'ঢাকা', houseRoadBn: '', houseRoadEn: '', postCode: '1214', postOfficeBn: 'বাসাবো-১২১৪', postOfficeEn: 'Basabo-1214', union: '', upazila: 'ঢাকা দক্ষিণ সিটি কর্পোরেশন', villageBn: 'দক্ষিণগাঁও', villageEn: 'Dakhingaon', ward: '৭৩' },
  father: { birthDate: '', brn: '', nameBn: 'মোঃ আসলাম', nameEn: 'MD ASHLAM', nationality: '1', nid: '', passport: '' },
  mother: { birthDate: '', brn: '', nameBn: "মাহফুজা বেগম'", nameEn: "MAHFUZA BEGUM'", nationality: '1', nid: '', passport: '' },
  person: { birthDate: '10/03/1999', childOrder: '4', firstNameBn: 'আখি', firstNameEn: 'AKHI', gender: 'FEMALE', lastNameBn: 'মনি', lastNameEn: 'MONI' }
};
const before = JSON.stringify(sample);
const f = mapReactJsonToApiFields(sample);
assert.equal(f.applicantName, 'AKHI MONI');
assert.equal(f.relationWithApplicant, 'SELF');
assert.equal(f.officeAddressType, 'BIRTHPLACE');
assert.equal(f['personInfoForBirth.personNameBn'], 'আখি মনি');
assert.equal(f['personInfoForBirth.personNameEn'], 'AKHI MONI');
assert.equal(f['personInfoForBirth.thChild'], '4');
assert.equal(f['personInfoForBirth.father.personNameEn'], 'MD ASHLAM');
assert.equal(f['personInfoForBirth.mother.personNameBn'], "মাহফুজা বেগম'");
assert.equal(f.birthPlaceWardInCityCorp, '৭৩');
assert.equal(f.permAddrPostCode, '1214');
assert.equal(f.prsntAddrPostOfcEn, 'Basabo-1214');
assert.equal(f.birthPlaceLocationId, undefined, 'offline geo/location IDs must not be fabricated');
assert.equal(JSON.stringify(sample), before, 'React JSON input must remain unchanged');
const live = JSON.parse(JSON.stringify(sample));
live.birthPlace.geo = { apiResolved: true, bdrisLocationId: 123456 };
assert.equal(mapReactJsonToApiFields(live).birthPlaceLocationId, '123456');
const banglaFallback = JSON.parse(JSON.stringify(sample));
banglaFallback.person.firstNameEn = '';
banglaFallback.person.lastNameEn = '';
assert.equal(mapReactJsonToApiFields(banglaFallback).applicantName, 'আখি মনি');
console.log('React JSON → API mapping: 15 assertions passed');
