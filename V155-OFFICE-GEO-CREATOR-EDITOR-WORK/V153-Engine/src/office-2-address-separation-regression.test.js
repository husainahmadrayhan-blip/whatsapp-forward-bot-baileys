const fs = require('node:fs');
const path = require('node:path');
const bridge = fs.readFileSync(path.join(__dirname, 'compat', 'bdris-content-bridge.js'), 'utf8');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(/const addressesAreSame = sameAddress\(data\.permanentAddress, data\.presentAddress\)/.test(bridge),
  '/2 must determine same-address status from the two verified JSON address objects');
assert(/let presentLocationId = await geo\("prsntAddr", data\.presentAddress\)/.test(bridge),
  'present address must be filled from presentAddress, not permanentAddress');
assert(/if \(copyPermToPresent\.checked !== addressesAreSame/.test(bridge),
  'the copy checkbox must be set to the actual same-address status before address cascades');
assert(/if \(addressesAreSame\) \{[\s\S]*?waitForNativePresentCopy/.test(bridge),
  'native address copy may only run when permanent and present addresses are equal');
assert(/else \{[\s\S]*?if \(c\.checked && !c\.disabled\) c\.click\(\)[\s\S]*?getGeoLocationId\("prsntAddr"\)/.test(bridge),
  'different addresses must keep the checkbox off and verify the independent present location');

console.log('V155 /2 birthplace + separate present/permanent address regression checks passed.');
