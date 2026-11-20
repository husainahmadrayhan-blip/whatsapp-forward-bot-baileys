// Authoritative Case database. WhatsApp messages remain untouched.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, 'data');
const DB = path.join(ROOT, 'office-case-management.json');
const FILES = path.join(ROOT, 'case-documents');
const REQUIRED = ['NID', 'Photo', 'Birth Certificate', 'Parents NID', 'Utility Bill'];

function now() { return new Date().toISOString(); }
function ensure() {
  fs.mkdirSync(FILES, { recursive: true });
  if (!fs.existsSync(DB)) fs.writeFileSync(DB, JSON.stringify({ cases: [], auditLog: [] }, null, 2));
}
function read() { ensure(); try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (_) { return { cases: [], auditLog: [] }; } }
function write(db) { ensure(); fs.writeFileSync(DB, JSON.stringify(db, null, 2)); }
function audit(db, user, action, applicationNumber, detail = {}) {
  db.auditLog.push({ id: crypto.randomUUID(), at: now(), user: user.name, role: user.role, action, applicationNumber, detail });
}
function publicCase(c) { return { ...c, documents: c.documents.filter(d => !d.deletedAt) }; }
function find(db, appNo) { return db.cases.find(c => String(c.applicationNumber) === String(appNo)); }
function caseStatus(c) { return c.documents.filter(d => !d.deletedAt).length ? 'IN_PROGRESS' : 'WAITING'; }

function upsertCaseFromApplication(app) {
  if (!app?.applicationNumber) return null;
  const db = read(); let c = find(db, app.applicationNumber);
  if (!c) {
    c = { id: crypto.randomUUID(), applicationNumber: String(app.applicationNumber), name: app.name || '', birthDate: app.birthDate || '', officeName: app.officeName || '', officeId: app.officeId || '', customerId: app.customerId || '', groupId: app.groupId || '', source: app.source || '', sender: app.sender || '', status: 'WAITING', documents: [], createdAt: now(), updatedAt: now() };
    db.cases.push(c); audit(db, { name: 'WHATSAPP BOT', role: 'SYSTEM' }, 'CASE_CREATED', c.applicationNumber);
  } else {
    c.name = app.name || c.name; c.birthDate = app.birthDate || c.birthDate; c.officeName = app.officeName || c.officeName; c.officeId = app.officeId || c.officeId; c.customerId = app.customerId || c.customerId || ''; c.groupId = app.groupId || c.groupId || ''; c.source = app.source || c.source || ''; c.sender = app.sender || c.sender || ''; c.updatedAt = now();
  }
  write(db); return c;
}

function attachCustomerDocument(app, media, documentNo) {
  const c = upsertCaseFromApplication(app); if (!c || !media?.data) return null;
  const db = read(); const stored = find(db, app.applicationNumber);
  const bytes = Buffer.from(media.data, 'base64'); const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (stored.documents.some(d => !d.deletedAt && d.sha256 === sha256)) return null;
  const ext = String(media.mimetype || '').includes('pdf') ? '.pdf' : '.jpg';
  const filename = `${stored.applicationNumber}-${crypto.randomUUID()}${ext}`;
  fs.writeFileSync(path.join(FILES, filename), bytes);
  const doc = { id: crypto.randomUUID(), type: `Document ${documentNo}`, status: 'RECEIVED', source: 'CUSTOMER', filename: media.filename || filename, storedFilename: filename, mimetype: media.mimetype || 'application/octet-stream', sha256, createdAt: now(), history: [] };
  stored.documents.push(doc); stored.status = caseStatus(stored); stored.updatedAt = now(); audit(db, { name: 'WHATSAPP BOT', role: 'SYSTEM' }, 'CUSTOMER_DOCUMENT_ATTACHED', stored.applicationNumber, { documentId: doc.id }); write(db); return doc;
}

function saveOfficeDocument(applicationNumber, input, user, replacedId = null) {
  const db = read(); const c = find(db, applicationNumber); if (!c) throw new Error('Case not found');
  const bytes = Buffer.from(input.base64 || '', 'base64'); if (!bytes.length) throw new Error('A file is required');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const ext = String(input.mimetype || '').includes('pdf') ? '.pdf' : path.extname(input.filename || '') || '.jpg';
  const storedFilename = `${c.applicationNumber}-${crypto.randomUUID()}${ext}`; fs.writeFileSync(path.join(FILES, storedFilename), bytes);
  const doc = { id: crypto.randomUUID(), serial: input.serial != null && input.serial !== '' ? Number(input.serial) : null, type: input.type || 'Other', status: input.status || 'RECEIVED', source: 'OFFICE', filename: input.filename || storedFilename, storedFilename, mimetype: input.mimetype || 'application/octet-stream', sha256, createdAt: now(), history: [] };
  if (replacedId) {
    const old = c.documents.find(d => d.id === replacedId && !d.deletedAt); if (!old) throw new Error('Current document not found');
    old.replacedAt = now(); old.replacedBy = doc.id; old.deletedAt = now(); old.deletedBy = user.name; old.deleteReason = 'Replaced by Office';
    old.history.push({ at: now(), action: 'REPLACED', by: user.name, replacementId: doc.id });
    doc.history.push({ at: now(), action: 'REPLACEMENT_OF', by: user.name, previousId: old.id });
    c.documents.push(doc); audit(db, user, 'REPLACE', c.applicationNumber, { oldDocumentId: old.id, newDocumentId: doc.id });
  } else { c.documents.push(doc); audit(db, user, 'ADD', c.applicationNumber, { documentId: doc.id }); }
  c.status = caseStatus(c); c.updatedAt = now(); write(db); return doc;
}

function mutate(applicationNumber, documentId, patch, user) {
  const db = read(); const c = find(db, applicationNumber); if (!c) throw new Error('Case not found'); const d = c.documents.find(x => x.id === documentId && !x.deletedAt); if (!d) throw new Error('Document not found');
  if (patch.delete) { d.deletedAt = now(); d.deletedBy = user.name; d.deleteReason = patch.reason || 'No reason given'; audit(db, user, 'DELETE', c.applicationNumber, { documentId, reason: d.deleteReason }); }
  else { if (patch.type) d.type = patch.type; if (patch.status) d.status = patch.status; if (patch.serial !== undefined && patch.serial !== '') d.serial = Number(patch.serial); d.history.push({ at: now(), action: 'EDIT', by: user.name, serial: d.serial, type: d.type, status: d.status }); audit(db, user, 'ADJUST', c.applicationNumber, { documentId, type: d.type, status: d.status, serial: d.serial }); }
  c.status = caseStatus(c); c.updatedAt = now(); write(db); return c;
}
function editCase(applicationNumber, patch, user) {
  const db = read(); const c = find(db, applicationNumber); if (!c) throw new Error('Case not found');
  if (patch.applicationNumber && patch.applicationNumber !== c.applicationNumber) { if (find(db, patch.applicationNumber)) throw new Error('New Application Number already exists'); audit(db, user, 'APPLICATION_NUMBER_CHANGED', c.applicationNumber, { to: patch.applicationNumber }); c.applicationNumber = String(patch.applicationNumber); }
  ['name', 'birthDate', 'status'].forEach(k => { if (patch[k] !== undefined) c[k] = patch[k]; }); c.updatedAt = now(); audit(db, user, 'CASE_EDIT', c.applicationNumber, patch); write(db); return c;
}
module.exports = { REQUIRED, read, publicCase, upsertCaseFromApplication, attachCustomerDocument, saveOfficeDocument, mutate, editCase, filePath: name => path.join(FILES, path.basename(name)) };
