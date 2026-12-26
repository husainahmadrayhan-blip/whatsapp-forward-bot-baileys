'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { OfficeSubmissionGuard } = require('./office_submission_guard');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-guard-'));
const file = path.join(dir, 'state.json');
const guard = new OfficeSubmissionGuard(file);
const base = { customerId: 'cust-1', groupId: 'group-1', applicationNumber: '268687865', officeId: 'ZON-03', target: 'office-chat' };
let serialCount = 0;
const first = { ...base, dob: '2007-05-01' };
const secondSameApplication = { ...base, dob: '2007-05-02' };
const differentApplication = { ...base, applicationNumber: '268687866', dob: '2007-05-01' };

assert.strictEqual(guard.reserveSerial(first, () => ++serialCount), 1);
assert.strictEqual(guard.reserveSerial(secondSameApplication, () => ++serialCount), 1, 'same application reuses serial despite changed DOB');
assert.strictEqual(serialCount, 1);
assert.strictEqual(guard.reserveSerial(differentApplication, () => ++serialCount), 2, 'different application number gets a different serial');
assert.strictEqual(guard.claimHeader(first).allowed, true);
guard.markHeaderSent(guard.key(first));
assert.strictEqual(guard.claimHeader(secondSameApplication).alreadySent, true, 'same application header cannot be sent twice');
assert.strictEqual(guard.claimHeader(differentApplication).allowed, true, 'different application remains independent');

const reloaded = new OfficeSubmissionGuard(file);
const afterRestart = { ...base };
assert.strictEqual(reloaded.reserveSerial(afterRestart, () => 999), 1, 'serial survives restart');
assert.strictEqual(reloaded.claimHeader(afterRestart).alreadySent, true, 'sent state survives restart');

console.log('PASS: per-application serial/header idempotency; DOB excluded; different application numbers remain separate; state survives restart');
fs.rmSync(dir, { recursive: true, force: true });
