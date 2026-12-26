const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const indexFile = path.join(__dirname, 'index.js');
const source = fs.readFileSync(indexFile, 'utf8');
const officeLookupStart = source.indexOf('const MAKE_BRN_OFFICE_CODES =');
const officeLookupEnd = source.indexOf("app.post('/api/brn-office-lookup'", officeLookupStart);
assert(officeLookupStart >= 0 && officeLookupEnd > officeLookupStart, 'BRN Geo office lookup functions found');

const context = { fs, path, __dirname, console, PDF_IMAGE_DIR:path.join(__dirname,'data','pdf-images'), loadPDFImageLibrary:()=>({images:[{id:'8cc4ebec3e26195db25ab1ab',name:'SALIA BAKPUR UNION PARISHAD',fileName:'8cc4ebec3e26195db25ab1ab.jpg'}]}) };
vm.createContext(context);
vm.runInContext(source.slice(officeLookupStart, officeLookupEnd), context);

const geoCases = [
  ['20082692061154690', 'Zone - 10, Dhaka South City Corporation', 61, 'dfb15c5ae39079aa17b33741.png'],
  ['20232692538117199', 'Zone - 10, Dhaka North City Corporation', 38, '38c5a425eee1172ce1119580.jpg'],
  ['20082692016170553', 'Zone - 01, Dhaka South City Corporation', 16, '8371eab474d953ba4b061486.png'],
  ['20222692075067826', 'Zone - 06, Dhaka South City Corporation', 75, ''],
  ['20092692073116644', 'Zone - 07, Dhaka South City Corporation', 73, 'a959cf5bf47b3c20d023cdcc.png'],
  ['20062692068127758', 'Zone - 08, Dhaka South City Corporation', 68, '5455706bd08150a8fb81ec19.png'],
  ['20082692023334184', 'Zone - 03, Dhaka South City Corporation', 23, 'c0e13945f3c9d1d4370a18e6.png'],
  ['20112692075068104', 'Zone - 06, Dhaka South City Corporation', 75, ''],
  ['19822692075086500', 'Zone - 06, Dhaka South City Corporation', 75, ''],
  ['20202692003405032', 'Zone - 02, Dhaka South City Corporation', 3, 'c1e47cf226dc8fc6e4fe285c.png']
];

for (const [brn, registrarOffice, wardNumber, image] of geoCases) {
  const result = context.lookupMakeOfficeFromGeoBrn(brn);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.registrarOffice, registrarOffice, brn);
  assert.equal(result.wardNumber, wardNumber, brn);
  assert.equal(result.image, image, brn);
  if (!image) assert.match(result.imageWarning, /No registrar image/);
  assert.equal(
    result.localAreaLabel,
    registrarOffice.includes('North')
      ? 'Dhaka North City Corporation, Dhaka'
      : 'Dhaka South City Corporation, Dhaka',
    brn
  );
}
assert.equal(
  context.findMakeBrnOfficeImage('Dhaka South City Corporation', 1, null).image,
  '8371eab474d953ba4b061486.png'
);

const northWardOne = context.lookupMakeOfficeFromGeoBrn('20082692501000000');
assert.equal(northWardOne.ok, true, JSON.stringify(northWardOne));
assert.equal(northWardOne.registrarOffice, 'Zone - 10, Dhaka North City Corporation');
assert.equal(northWardOne.wardNumber, 1);

const ward31 = context.lookupMakeOfficeFromGeoBrn('20071591631122982');
assert.equal(ward31.ok, true, JSON.stringify(ward31));
assert.equal(ward31.registrarOffice, 'Ward - 31');
assert.equal(ward31.wardNumber, 31);
assert.equal(ward31.districtCode, '1591');
assert.equal(ward31.districtUpazilaCode, '1591');
assert.equal(ward31.unitWardCode, '63112');
assert.equal(ward31.district, 'Dhaka');
assert.equal(ward31.cityCorporation, 'Dhaka South City Corporation');
assert.equal(ward31.localAreaLabel, 'Dhaka South City Corporation, Dhaka');
assert.match(ward31.geoMatch.zone, /ZONE\s*-\s*4/i);

for (const wardNumber of [15,16,17,18,19,20,21]) {
  const brn = '200715916' + String(wardNumber).padStart(2, '0') + '122982';
  const ward = context.lookupMakeOfficeFromGeoBrn(brn);
  assert.equal(ward.ok, true, JSON.stringify(ward));
  assert.equal(ward.wardNumber, wardNumber, brn);
  assert.match(ward.geoMatch.zone, /ZONE\s*-\s*1/i, brn);
  assert.equal(ward.registrarOffice, 'Zone - 01, Dhaka South City Corporation', brn);
}

const screenshotBrn = context.lookupMakeOfficeFromGeoBrn('20080611063127815');
assert.equal(screenshotBrn.ok, true, JSON.stringify(screenshotBrn));
assert.equal(screenshotBrn.registrarOffice, 'Salia Bakpur Union Parishad');
assert.equal(screenshotBrn.district, 'Barishal');
assert.equal(screenshotBrn.upazila, 'Banaripara');
assert.equal(screenshotBrn.union, 'Salia Bakpur');
assert.equal(screenshotBrn.localAreaLabel, 'Banaripara, Barishal');
assert.equal(screenshotBrn.geoMatch.officeCode, '063');

const localOffice = context.lookupMakeOfficeFromGeoBrn('19746112372143471');
assert.equal(localOffice.ok, true, JSON.stringify(localOffice));
assert.equal(localOffice.registrarOffice, 'Salia Bakpur Union Parishad');
assert.equal(localOffice.geoMatch.union, 'Salia Bakpur');
assert.equal(localOffice.wardNumber, 5);
assert.equal(localOffice.district, 'Barishal');
assert.equal(localOffice.upazila, 'Banaripara');
assert.equal(localOffice.union, 'Salia Bakpur');
assert.equal(localOffice.localAreaLabel, 'Salia Bakpur, Banaripara, Barishal');
assert.ok(screenshotBrn.imagePath.includes('/api/pdf-images/'), screenshotBrn.imagePath);
assert.equal(context.lookupMakeOfficeFromGeoBrn('১৯৭৪৬১১২৩৭২১৪৩৪৭১').registrarOffice, 'Salia Bakpur Union Parishad');

assert.equal(context.lookupMakeOfficeFromGeoBrn('19746112372153471').ok, false);
assert.equal(context.lookupMakeOfficeFromGeoBrn('20082592061154690').ok, false);
assert.equal(context.lookupMakeOfficeFromGeoBrn('19780611064127682').ok, false);

assert.equal(context.lookupMakeOfficeFromBrn('19780611063127682').registrarOffice, 'Salia Bakpur Union Parishad');
console.log('PASS: BRN Geo office/ward mapping and images for supplied examples');
console.log('PASS: city, district/upazila, union, and ward fields use the BRN code segments');
console.log('PASS: legacy /api/brn-office-lookup map remains unchanged');
