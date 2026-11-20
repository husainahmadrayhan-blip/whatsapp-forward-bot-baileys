'use strict';
const fs = require('fs');
const path = require('path');
const util = require('util');

const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'v154-runtime.log');
const MAX_LINES = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const ring = [];
let stream = null;
try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_BYTES) {
    fs.renameSync(LOG_FILE, LOG_FILE + '.1');
  }
  stream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
  stream.on('error', error => process.stderr.write('[RUNTIME LOG FILE ERROR] ' + error.message + '\n'));
} catch (error) {
  process.stderr.write('[RUNTIME LOG INIT ERROR] ' + error.message + '\n');
}

function append(level, args) {
  const message = util.format(...args).replace(/\r/g, '');
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
  ring.push(line);
  if (ring.length > MAX_LINES) ring.splice(0, ring.length - MAX_LINES);
  if (stream && !stream.destroyed) stream.write(line + '\n');
}

for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  const original = console[level] ? console[level].bind(console) : console.log.bind(console);
  console[level] = (...args) => {
    try { append(level, args); } catch (_) {}
    original(...args);
  };
}

process.on('uncaughtExceptionMonitor', error => append('fatal', [error?.stack || error]));
process.on('warning', warning => append('warning', [warning?.stack || warning]));

function getRecentLogs(limit = 500, filter = '') {
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 500));
  const needle = String(filter || '').trim().toLowerCase();
  let rows = ring;
  // Read the shared file so logs from the detached Playwright Host process
  // appear in the same viewer as the WhatsApp/Bridge process.
  try {
    if (fs.existsSync(LOG_FILE)) rows = fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch (_) {}
  if (needle) rows = rows.filter(line => line.toLowerCase().includes(needle));
  return rows.slice(-safeLimit);
}

function getLogFilePath() { return LOG_FILE; }
module.exports = { getRecentLogs, getLogFilePath };
