const assert = require('assert');
const path = require('path');
const { loadPatternLibrary, classifyText, classifyMessage } = require('./message_classifier');

const library = loadPatternLibrary();
assert.ok(library.application_patterns.length >= 150, 'Application pattern library too small');
assert.ok(library.format_patterns.length >= 50, 'Format pattern library too small');

const appCases = [
  'আবেদন নম্বর : 264170474\nনাম: মোঃ আল-আমিন\nজন্ম তারিখ: 10/11/2013\nঅফিস: অঞ্চল-০৯ / Zon-09',
  '264173419\n20/08/2007\nমোঃ কামরুল ইসলাম\nকার্যালয়ের নাম, ঠিকানা : - অঞ্চল - ৯, ঢাকা',
  'আবেদন আইডি - 264179219\nName: Md Mahmudul Hasan\nDate Of Birth-10/06/2009\nজোন-৮',
  'FOKHRUL HUSEN RUBEL\n01/07/2005\n264083165\nZone 9'
];
for (const text of appCases) {
  const result = classifyText(text);
  assert.strictEqual(result.type, 'application', `Expected application: ${text}`);
}

const formatCases = [
  'নাম: রুকাইয়া আবদুলরহমান হাজী নাজির হোসাইন\nName : RUQAYYA ABDULRAHMAN HAJI NAZIR HUSSIN\nGender : Female\nDate Of Birth: 22/01/1996\nপিতার নাম: আবদুলরহমান হাজী নাজির হোসাইন\nমাতার নাম: রশিদা খাতুন নুর আল ইসলাম',
  '★নাম: বাংলায়ঃ ইমা\n★ইংরেজী: EMA\n★জন্ম তারিখ: 01-01-1990\n★লিঙ্গঃ FEMALE\n★জন্মস্থানঃ মুন্সিগঞ্জ\n♦️পিতার তথ্য♦️\n♦️মাতার তথ্য♦️',
  'নতুন নিবন্ধনের তথ্য\nনামের প্রথম অংশ (বাংলায়): শারমিনা পারভীন\nনামের শেষ অংশ (বাংলায়): দীনা\nনামের প্রথম অংশ (ইংরেজি): SARMINA PARVIN\nনামের শেষ অংশ (ইংরেজি): DINA\nজন্ম তারিখ: 31/12/1987\nলিঙ্গঃ Female\nপিতার তথ্য\nমাতার তথ্য'
];
for (const text of formatCases) {
  const result = classifyText(text);
  assert.strictEqual(result.type, 'format', `Expected format: ${text}`);
}

assert.strictEqual(classifyText('বয়স ১৮ বছর').type, 'ordinary_text');
assert.strictEqual(classifyMessage({ hasMedia: true, type: 'image', mimetype: 'image/jpeg' }).type, 'document');
assert.strictEqual(classifyMessage({ hasMedia: true, type: 'document', mimetype: 'application/pdf' }).type, 'document');
assert.strictEqual(classifyMessage({ hasMedia: true, type: 'video', mimetype: 'video/mp4' }).type, 'unsupported_media');

console.log(`PASS: pattern library loaded (${library.application_patterns.length} application, ${library.format_patterns.length} format examples)`);
console.log('PASS: history-shaped application classification');
console.log('PASS: history-shaped format classification');
console.log('PASS: ordinary text does not become format');
console.log('PASS: image/PDF are classified as document');
console.log('PASS: unsupported media classification');
console.log('ALL PATTERN LIBRARY TESTS PASS');
