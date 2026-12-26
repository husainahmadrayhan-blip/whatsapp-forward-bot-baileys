'use strict';

const fs = require('fs');
const path = require('path');

class OfficeSubmissionGuard {
  constructor(filePath) {
    this.filePath = filePath || path.join(__dirname, 'office-submission-guard.json');
    this.state = { version: 1, applications: {} };
    this._load();
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (parsed && parsed.version === 1 && parsed.applications && typeof parsed.applications === 'object') {
        this.state = parsed;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[OFFICE GUARD] state load failed:', error.message);
    }
  }

  key(app) {
    const owner = String(app?.customerId || app?.sender || '').trim();
    const group = String(app?.groupId || app?.source || '').trim();
    const applicationNumber = String(app?.applicationNumber || '').trim();
    const office = String(app?.officeId || app?.officeCode || app?.target || '').trim();
    if (!applicationNumber || !office) return '';
    // DOB and name are intentionally excluded. Different application numbers are always distinct.
    return [owner, group, applicationNumber, office].join('::');
  }

  _save() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = this.filePath + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    try { fs.renameSync(tmp, this.filePath); }
    catch (error) {
      try { fs.rmSync(this.filePath, { force: true }); } catch (_) {}
      fs.renameSync(tmp, this.filePath);
    }
  }

  reserveSerial(app, createSerial) {
    const key = this.key(app);
    if (!key) return app?.officeSerial || null;
    const row = this.state.applications[key] || (this.state.applications[key] = {});
    if (row.serial != null) {
      app.officeSerial = row.serial;
      app.officeSerialReservedAt = row.serialReservedAt || app.officeSerialReservedAt || Date.now();
      return row.serial;
    }
    if (app.officeSerial != null) {
      row.serial = app.officeSerial;
      row.serialReservedAt = app.officeSerialReservedAt || Date.now();
      this._save();
      return row.serial;
    }
    const serial = createSerial();
    row.serial = serial;
    row.serialReservedAt = Date.now();
    this._save();
    app.officeSerial = serial;
    app.officeSerialReservedAt = row.serialReservedAt;
    return serial;
  }

  claimHeader(app) {
    const key = this.key(app);
    if (!key) return { allowed: true, key: '' };
    const row = this.state.applications[key] || (this.state.applications[key] = {});
    if (row.headerStatus === 'sent') {
      app.officeApplicationSent = true;
      return { allowed: false, alreadySent: true, key };
    }
    if (row.headerStatus === 'sending' || row.headerStatus === 'unknown') {
      console.warn('[OFFICE GUARD] duplicate header blocked; delivery requires reconciliation:', key, row.headerStatus);
      return { allowed: false, uncertain: true, key };
    }
    row.headerStatus = 'sending';
    row.headerStartedAt = Date.now();
    this._save();
    return { allowed: true, key };
  }

  markHeaderSent(key) {
    if (!key) return;
    const row = this.state.applications[key] || (this.state.applications[key] = {});
    row.headerStatus = 'sent';
    row.headerSentAt = Date.now();
    this._save();
  }

  markHeaderPending(key, reason) {
    if (!key) return;
    const row = this.state.applications[key] || (this.state.applications[key] = {});
    row.headerStatus = 'pending';
    row.lastError = String(reason || 'send returned false').slice(0, 500);
    row.updatedAt = Date.now();
    this._save();
  }

  markHeaderUnknown(key, reason) {
    if (!key) return;
    const row = this.state.applications[key] || (this.state.applications[key] = {});
    row.headerStatus = 'unknown';
    row.lastError = String(reason || 'delivery outcome unknown').slice(0, 500);
    row.updatedAt = Date.now();
    this._save();
  }
}

module.exports = { OfficeSubmissionGuard };
