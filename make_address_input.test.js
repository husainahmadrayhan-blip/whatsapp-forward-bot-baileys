'use strict';

const assert = require('node:assert/strict');
const {
  capitalizeMakeEnglishAddress,
  normalizeMakeDigits,
  parseMakeAddressPair,
  selectMakeAddressInput
} = require('./make_address_input');
require('./Make-Server/pdf-address-splitter.js');

const manualAddress = 'সায়েক মঞ্জিল - ০৪, বাদাম বাগিচা, ওয়ার্ড নং-০৬,অঞ্চল-০৬,সিলেট সদর - ৩১০০,সিলেট\nSayek Monzil -04 Badam Bagicha,Sylhet Sadar-3100,Ward-06,zone-06,Sylhet';
const formatAddress = 'নাম: পুরনো ঠিকানা\nPermanent Address: Previous Format Road, Sylhet';

assert.equal(selectMakeAddressInput(manualAddress, formatAddress), manualAddress);
assert.equal(selectMakeAddressInput('ঠিক আছে', formatAddress), formatAddress);
assert.equal(selectMakeAddressInput(manualAddress, ''), manualAddress);

const parsedAddress = parseMakeAddressPair(
  'বাংলা: সায়েক মঞ্জিল - ০৪, বাদাম বাগিচা, ওয়ার্ড নং-০৬,অঞ্চল-০৬,সিলেট সদর - ৩১০০,সিলেট\n' +
  'English: sAYEK mONZIL -04 Badam Bagicha,Ward-০৬,zone-06,Sylhet Sadar-3100,Sylhet'
);
assert.equal(parsedAddress.ok, true);
assert.match(parsedAddress.addressBn, /ওয়ার্ড নং-০৬/);
assert.doesNotMatch(parsedAddress.addressBn, /[A-Za-z]/);
assert.doesNotMatch(parsedAddress.addressEn, /[\u0980-\u09ff]/);
assert.equal(
  capitalizeMakeEnglishAddress(parsedAddress.addressEn),
  'Sayek Monzil -04 Badam Bagicha,Ward-06,Zone-06,Sylhet Sadar-3100,Sylhet'
);
assert.equal(normalizeMakeDigits('১২৩৪৫৬৭৮৯০'), '1234567890');
assert.equal(normalizeMakeDigits('১২৩৪৫৬৭৮৯০১২৩৪৫৬৭'), '12345678901234567');

const fourLineAddress = parseMakeAddressPair(
  'প্রধানীয়া বাড়ী, নবকলস, মতলব পৌরসভা, ওয়ার্ড-৬\n' +
  'মতলব পৌরসভা, মতলব দক্ষিণ, চাঁদপুর\n' +
  'PRODHANIA BARI, NOBOKALASH, Matlab Paurashava, Ward-6\n' +
  'Matlab Paurashava, Matlab Dakshin, Chandpur',
  { preserveLines: true }
);
const expectedAddressBn = 'প্রধানীয়া বাড়ী, নবকলস, মতলব পৌরসভা, ওয়ার্ড-৬\nমতলব পৌরসভা, মতলব দক্ষিণ, চাঁদপুর';
const expectedAddressEn = 'Prodhania Bari, Nobokalash, Matlab Paurashava, Ward-6\nMatlab Paurashava, Matlab Dakshin, Chandpur';
assert.equal(fourLineAddress.ok, true);
assert.equal(fourLineAddress.addressBn, expectedAddressBn);
assert.equal(capitalizeMakeEnglishAddress(fourLineAddress.addressEn), expectedAddressEn);
assert.equal(expectedAddressBn.split('\n').length, 2);
assert.equal(expectedAddressEn.split('\n').length, 2);
assert.doesNotMatch(expectedAddressBn, /\n\s*\n/);
assert.doesNotMatch(expectedAddressEn, /\n\s*\n/);
assert.equal(globalThis.PDFAddressSplitter.format(fourLineAddress.addressBn, 'bn'), expectedAddressBn);
assert.equal(globalThis.PDFAddressSplitter.format(expectedAddressEn, 'en'), expectedAddressEn);
assert.doesNotMatch(globalThis.PDFAddressSplitter.format(expectedAddressEn, 'en'), /Ward-6 Matlab Paurashava/);

const mixedScriptAddress = parseMakeAddressPair('বাড়ি Example Road\nEnglish: Ward-06, Sylhet');
assert.equal(mixedScriptAddress.ok, false);
assert.ok(mixedScriptAddress.problems.includes('বাংলা ঠিকানায় English শব্দ/অক্ষর ঢুকে গেছে'));
