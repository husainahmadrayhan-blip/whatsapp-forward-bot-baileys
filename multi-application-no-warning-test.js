'use strict';
const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const forbiddenMessages = [
  'একাধিক আবেদন সক্রিয় আছে। ডকুমেন্ট কোন আবেদনের তা নিশ্চিতভাবে বোঝা যাচ্ছে না।',
  'ডকুমেন্টের সাথে সংশ্লিষ্ট আবেদন নম্বর উল্লেখ করে দিন।'
];
for (const message of forbiddenMessages) {
  if (source.includes(message)) {
    throw new Error(`Removed customer warning still exists: ${message}`);
  }
}
if (!source.includes('AMBIGUOUS MULTI-APPLICATION DOCUMENT HELD SILENTLY')) {
  throw new Error('Silent hold branch is missing');
}
if (!source.includes('const held = holdPreApplicationDocument(message);')) {
  throw new Error('Ambiguous document is not preserved in the pending document queue');
}
if (!source.includes('if (confident)')) {
  throw new Error('Existing confident media-matching guard is missing');
}
console.log('PASS: ambiguous multi-application warning removed; unassigned media is held silently; confident-match guard remains.');
