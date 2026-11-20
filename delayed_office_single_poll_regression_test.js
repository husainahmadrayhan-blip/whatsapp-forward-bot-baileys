const fs = require('fs');
const s = fs.readFileSync('./index.js','utf8');
const checks = [
  ['Office LID resolver exists', /async function resolveOfficeByIncomingChat\(/],
  ['Office image uses async resolver', /const office = await resolveOfficeByIncomingChat\(message\.from, message\)/],
  ['Format DOB saved before Poll', /rememberFormatForOfficeMatch\(item\);/],
  ['Pending Office queue retries by DOB', /retryPendingOfficeDeliveriesForDob\(item\.birthDate\)/],
  ['Application save retries pending Office files', /retryPendingOfficeDeliveriesForDob\(record\.birthDate\)/],
  ['Old Office match age cannot reject records', /const records = \[\.\.\.officeMatchApplications\.values\(\)\];/],
  ['Duplicate notice IDs blocked', /processedNoticeMessageIds\.has\(noticeMessageId\)/],
  ['Single notice Poll remains Yes/No', /\['Yes, Customer-কে পাঠান', 'No'\]/],
];
let failed=0;
for(const [name,re] of checks){if(re.test(s)) console.log('PASS:',name); else {console.log('FAIL:',name); failed++;}}
process.exitCode=failed?1:0;
