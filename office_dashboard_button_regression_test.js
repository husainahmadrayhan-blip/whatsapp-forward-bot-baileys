const fs = require('fs');
const src = fs.readFileSync(require.resolve('./admin_server'), 'utf8');

if (/onclick="saveOfficeDob\('\+JSON\.stringify/.test(src)) throw new Error('DOB save button still uses broken nested double-quoted inline onclick');
if (/onclick="retryOffice\('\+JSON\.stringify/.test(src)) throw new Error('Retry button still uses broken nested double-quoted inline onclick');
if (/onclick="cancelOfficeDelivery\('\+JSON\.stringify/.test(src)) throw new Error('Cancel button still uses broken nested double-quoted inline onclick');
for (const key of ['data-office-action="save-dob"','data-office-action="retry"','data-office-action="cancel"']) {
  if (!src.includes(key)) throw new Error(`Missing delegated Office button handler marker: ${key}`);
}
if (!src.includes("$('officeDeliveryList').addEventListener('click'")) throw new Error('Office delegated click handler missing');
console.log('PASS: Office DOB Save / Retry / Cancel buttons use robust delegated click handling');
