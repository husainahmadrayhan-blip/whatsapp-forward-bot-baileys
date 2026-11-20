const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { SixDigitCodeMonitor } = require('./six_digit_code_monitor');

const db = path.join(__dirname, 'six_digit_code_counts.test.json');
try { fs.unlinkSync(db); } catch {}

const config = {
  SIX_DIGIT_CODE_MONITOR_ENABLED: true,
  SIX_DIGIT_CODE_MONITOR_IDS: [
    '8801331167629@c.us',
    '15990649786380@lid',
    '247184477950079@lid'
  ],
  SIX_DIGIT_CODE_REPORT_RECIPIENTS: [],
  SIX_DIGIT_CODE_DB_FILE: db
};
const monitor = new SixDigitCodeMonitor(config, { sendMessage: async () => ({}) });

assert.deepStrictEqual(monitor.extractExactSixDigitCodes('OTP 123456 hello 123456 12345 1234567'), ['123456']);
assert.deepStrictEqual(monitor.extractExactSixDigitCodes('কোড ১২৩৪৫৬ এবং 654321'), ['123456','654321']);
assert.deepStrictEqual(monitor.extractExactSixDigitCodes('264177190 01786715460 01/05/2008'), []);

monitor.recordMessage({ fromMe: false, from: '8801331167629@c.us', body: 'OTP 123456' });
monitor.recordMessage({ fromMe: false, from: '8801331167629@c.us', body: '123456 654321' });
monitor.recordMessage({ fromMe: false, from: '15990649786380@lid', body: '654321' });
monitor.recordMessage({ fromMe: false, from: '247184477950079@lid', body: '৯৯৮৮৭৭' });
monitor.recordMessage({ fromMe: false, from: '999999999999@lid', body: '111111' });
monitor.recordMessage({ fromMe: true, from: '8801331167629@c.us', body: '222222' });

const report = monitor.reportForDay(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }));
assert.strictEqual(report.count, 3);
assert.deepStrictEqual(report.codes, ['123456','654321','998877']);

try { fs.unlinkSync(db); } catch {}
console.log('SIX-DIGIT CODE MONITOR TESTS PASS');
