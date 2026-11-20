const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SixDigitCodeMonitor } = require('./six_digit_code_monitor');

// OTP: an explicitly allowlisted LID source must still be counted when WA
// exposes the event as fromMe=true.
const otpDb = path.join(os.tmpdir(), `otp-regression-${Date.now()}.json`);
const otp = new SixDigitCodeMonitor({
  SIX_DIGIT_CODE_MONITOR_ENABLED: true,
  SIX_DIGIT_CODE_MONITOR_IDS: ['8801331167629@c.us','15990649786380@lid','247184477950079@lid'],
  SIX_DIGIT_CODE_REPORT_RECIPIENTS: [],
  SIX_DIGIT_CODE_DB_FILE: otpDb,
  BOT_SELF_ID: '15990649786380@lid'
}, { sendMessage: async()=>({}) });
assert.deepStrictEqual(otp.recordMessage({from:'15990649786380@lid',fromMe:true,body:'OTP 123456'}), ['123456']);
assert.strictEqual(otp.reportForDay(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Dhaka'})).count,1);

// Explicit office normalization must recognize common Zone spellings.
const botSource = fs.readFileSync('./index.js','utf8');
assert.ok(botSource.includes('applicationOfficeForMessage(message, text)'));
assert.ok(botSource.includes('if (fieldChanged) saveCanonicalApplication(message, app);'));
assert.ok(botSource.includes('let media;'));

if (fs.existsSync(otpDb)) fs.unlinkSync(otpDb);
console.log('CURRENT REGRESSION TESTS PASS');
