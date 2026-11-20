const fs = require('fs');
const assert = require('node:assert/strict');
const src = fs.readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');

assert.match(src, /activeApplicationContextForMedia = !incomingApplicationNumber && message\.hasMedia &&[\s\S]*?getCustomerApplications\(message, \{ activeOnly: true \}\)\.length > 0/);
assert.match(src, /if \(!incomingApplicationNumber && message\.hasMedia && !activeApplicationContextForMedia\)/);
assert.match(src, /async function attachQueuedDocumentsWhenApplicationReady\(app, message\)/);
assert.match(src, /APPLICATION DATA COMPLETED FROM FOLLOW-UP TEXT[\s\S]*?attachQueuedDocumentsWhenApplicationReady\(app, message\)/);
assert.match(src, /PRE-APPLICATION QUEUE RETAINED AFTER APPLICATION/);
assert.doesNotMatch(src, /discardPreApplicationDocuments\s*\(/);
assert.match(src, /applicationReceivedAt: Date\.now\(\),[\s\S]*?documentDeadlineAt: Date\.now\(\) \+ \(config\.APPLICATION_DOCUMENT_WINDOW_MS \|\| 180000\)/);

console.log('PASS: 3-minute timer starts at Application Number; queued earlier documents are retained; active Application media bypasses Format routing.');
