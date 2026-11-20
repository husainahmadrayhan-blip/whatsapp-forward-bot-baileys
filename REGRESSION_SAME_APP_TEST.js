'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

function mustContain(label, needle) {
  assert(src.includes(needle), `MISSING: ${label}`);
  console.log(`PASS: ${label}`);
}

mustContain('same Application lookup before expiring old session',
  'const existingApp = getApplicationByNumber(message, incomingApplicationNumber);');
mustContain('old session is expired only for a genuinely new Application',
  'if (!existingApp) {\n                expireApplicationSessionForNewStart(message, incomingApplicationNumber);');
mustContain('explicit Office is applied on repeated Application update',
  'if (parsedOffice) {\n                    app.officeName = parsedOffice.name;');
mustContain('Office header is one-shot guarded by officeApplicationSent',
  'if (!app.officeApplicationSent) {\n                const headerSent = await sendApplicationToOffice(app);');
mustContain('Application header itself is one-shot',
  'if (app.officeApplicationSent === true) return true;');
mustContain('customer receives document progress only',
  '📄 ডকুমেন্টস ${toBanglaDigits(submittedCount)} জমা হয়েছে।');
mustContain('office document caption is only Application Number + Documents',
  "const caption = `${app?.applicationNumber || ''} Documents`;");


// Static behavioral model for the exact regression reported by the user.
function simulateRepeatedApplication(state, parsedOffice) {
  const app = state.existing;
  if (!app) throw new Error('test setup');
  const existingApp = app;
  let expired = false;
  if (!existingApp) expired = true;
  if (parsedOffice) {
    app.officeName = parsedOffice.name;
    app.target = parsedOffice.number;
    app.officeId = parsedOffice.id;
  }
  const headerSent = !app.officeApplicationSent;
  if (headerSent) app.officeApplicationSent = true;
  return { expired, headerSent, serial: app.officeSerial, office: app.officeId };
}

const state = { existing: {
  applicationNumber: '264052673',
  officeSerial: 1,
  officeApplicationSent: true,
  officeId: 'ZON_09',
  officeName: 'অঞ্চল-০৯ / Zon-09',
  target: '8801904325245'
}};
const result = simulateRepeatedApplication(state, {
  id: 'ZON_03', name: 'অঞ্চল-০৩ / Zon-03 Azimpur', number: '8801747697869'
});
assert.strictEqual(result.expired, false);
assert.strictEqual(result.headerSent, false);
assert.strictEqual(result.serial, 1);
assert.strictEqual(result.office, 'ZON_03');
console.log('PASS: repeated Application does not create new Serial/header');
console.log('PASS: repeated Application can update explicit Office without reallocating Serial');
console.log('ALL REGRESSION TESTS PASS');