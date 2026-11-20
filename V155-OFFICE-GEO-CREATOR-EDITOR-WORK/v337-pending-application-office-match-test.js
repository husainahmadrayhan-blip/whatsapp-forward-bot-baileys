'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm'), assert = require('node:assert/strict');
const root = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v337-pending-app-'));
const identity = require('./office_identity_policy');
const matcher = require('./office_matcher');
const config = { OFFICE_IMAGE_MATCHING_ENABLED: true, OFFICE_MATCH_DB_FILE: 'db.json', AUTO_OFFICE_ROUTING_SOURCES: [] };
const client = { sock: { user: { id: 'self@s.whatsapp.net', lid: 'self@lid' } }, phoneToLid: new Map() };
const c = {
  require, fs, path, process, Date, console: { log() {}, warn() {} }, config, client,
  officeIdentity: identity, officeMatcher: matcher, officeMatchApplications: new Map(),
  officeMatchDbPath: () => path.join(dir, 'db.json'),
  canonicalNumberForConfig: identity.phone,
  canonicalGroupId: m => String(m?.from || '').endsWith('@g.us') ? m.from : '',
  canonicalCustomerId: m => m?.customerId || m?.author || m?.from || '',
  extractName: () => '', isUsableName: v => !!String(v || '').trim(), getSender: m => m?.author || m?.from || ''
};
vm.createContext(c);
function section(a, b) { const i = root.indexOf(a); const j = root.indexOf(b, i); assert(i >= 0 && j > i, `missing source section ${a}`); return root.slice(i, j); }
vm.runInContext(section('function officeMatchRecordKey(', 'async function enrichApplicationFromDocument'), c);
vm.runInContext(section('function rememberApplicationForOfficeMatch(', 'function officeMatchSerial('), c);
const message = { from: 'customer123@lid', author: 'customer123@lid', body: 'Application: 265123456' };
try {
  c.rememberApplicationForOfficeMatch(message, { applicationNumber: '265123456', customerId: 'customer123@lid', nameBn: 'পরীক্ষা' });
  assert.equal(c.officeMatchApplications.size, 1, 'application saved without DOB');
  let record = [...c.officeMatchApplications.values()][0];
  assert.equal(record.birthDate, null);
  assert.equal(record.customerChatId, 'customer123@lid');
  assert.equal(record.applicationNumber, '265123456');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')).length, 1);

  c.rememberApplicationForOfficeMatch(message, { applicationNumber: '265123456', customerId: 'customer123@lid', birthDate: '02/01/2000', nameEn: 'Test Person' });
  assert.equal(c.officeMatchApplications.size, 1, 'DOB update reuses same record');
  record = [...c.officeMatchApplications.values()][0];
  assert.equal(record.birthDate, '2000-01-02');
  assert.equal(record.nameEn, 'Test Person');

  c.officeMatchApplications.clear();
  vm.runInContext(section('function loadOfficeMatchApplications(', '// V219:'), c);
  c.loadOfficeMatchApplications();
  assert.equal(c.officeMatchApplications.size, 1, 'record survives reload');
  console.log('PASS: pending application persistence, later DOB update without duplicate, and restart reload');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
