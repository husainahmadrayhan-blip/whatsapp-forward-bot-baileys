const assert = require('node:assert/strict');
require('./pdf-address-splitter.js');

const splitter = globalThis.PDFAddressSplitter;
const addressBn = 'সায়েক মঞ্জিল - ০৪, বাদাম বাগিচা, ওয়ার্ড নং-০৬,অঞ্চল-০৬,সিলেট সদর - ৩১০০,সিলেট';
const addressEn = 'Sayek Monzil -04 Badam Bagicha,Sylhet Sadar-3100,Ward-06,zone-06,Sylhet';

assert.equal(
  splitter.format(addressBn, 'bn'),
  'সায়েক মঞ্জিল - ০৪, বাদাম বাগিচা, অঞ্চল-০৬, সিলেট সদর - ৩১০০, সিলেট\nওয়ার্ড নং-০৬'
);
assert.equal(
  splitter.format(addressEn, 'en'),
  'Sayek Monzil -04 Badam Bagicha, Sylhet Sadar-3100, zone-06, Sylhet\nWard-06'
);

const multilineBn = 'প্রধানীয়া বাড়ী, নবকলস, মতলব পৌরসভা, ওয়ার্ড-৬\nমতলব পৌরসভা, মতলব দক্ষিণ, চাঁদপুর';
const multilineEn = 'Prodhania Bari, Nobokalash, Matlab Paurashava, Ward-6\nMatlab Paurashava, Matlab Dakshin, Chandpur';
assert.equal(splitter.format(multilineBn, 'bn'), multilineBn);
assert.equal(splitter.format(multilineEn, 'en'), multilineEn);
