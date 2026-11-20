const assert = require('assert');
process.env.BOT_TEST_MODE = '1';
const { officeRoutingText } = require('./index');

const ascii = 'Application Number: 266704077\\nOffice: 29\\nDOB: 05/05/1993';
const asciiResult = officeRoutingText(ascii);
assert.ok(!asciiResult.includes('266704077'), '9-digit application number must be removed from Office resolution text');
assert.ok(asciiResult.includes('Office: 29'), 'separate Office field must remain');

const bangla = 'আবেদন নম্বর: ২৬৬৭০৪০৭৭\\nঅফিস: ২৯\\nজন্মতারিখ: ০৫/০৫/১৯৯৩';
const banglaResult = officeRoutingText(bangla);
assert.ok(!banglaResult.includes('266704077'), 'Bangla application digits must also be removed after normalization');
assert.ok(banglaResult.includes('অফিস: 29'), 'Bangla office value should remain normalized');
console.log('PASS: application number is excluded from office-routing text; independent office field is retained');
