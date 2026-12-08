'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..', '..');
const source = path.join(root, 'logs', 'dev-live.log');
const target = path.join(__dirname, '..', 'logs', 'v154-runtime.log');
const lock = path.join(__dirname, '..', 'logs', 'dashboard-log-bridge.lock');
const filter = /\[(?:V5\.6 Master WhatsApp Bot|Make Server :3000|Original Make Server :3001|DEV)\]/;
let offset = 0;
let pending = '';
let stopped = false;
try {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, String(process.pid));
  fs.closeSync(fd);
} catch (error) {
  if (error.code === 'EEXIST') { process.stdout.write('[DASHBOARD LOG BRIDGE] already running\n'); process.exit(0); }
  throw error;
}
function forward(chunk) {
  pending += chunk.toString('utf8');
  const lines = pending.split(/\r?\n/);
  pending = lines.pop() || '';
  const selected = lines.filter(line => filter.test(line));
  if (selected.length) fs.appendFileSync(target, selected.map(line => '[MASTER LOG] ' + line).join('\n') + '\n', 'utf8');
}
function poll() {
  if (stopped || !fs.existsSync(source)) return;
  const size = fs.statSync(source).size;
  if (size < offset) { offset = 0; pending = ''; }
  if (size === offset) return;
  const fd = fs.openSync(source, 'r');
  try {
    const length = size - offset;
    const buffer = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buffer, 0, length, offset);
    offset += read;
    if (read) forward(buffer.subarray(0, read));
  } finally { fs.closeSync(fd); }
}
try {
  if (fs.existsSync(source)) {
    const data = fs.readFileSync(source);
    offset = data.length;
    const recent = data.toString('utf8').split(/\r?\n/).filter(line => filter.test(line)).slice(-500);
    if (recent.length) fs.appendFileSync(target, recent.map(line => '[MASTER LOG] ' + line).join('\n') + '\n', 'utf8');
  }
} catch (error) { process.stderr.write('[DASHBOARD LOG BRIDGE] initial read failed: ' + error.message + '\n'); }
process.stdout.write('[DASHBOARD LOG BRIDGE] forwarding master/server logs into V153 dashboard log file\n');
const timer = setInterval(() => { try { poll(); } catch (error) { process.stderr.write('[DASHBOARD LOG BRIDGE] ' + error.message + '\n'); } }, 1000);

function stop() { stopped = true; clearInterval(timer); try { fs.rmSync(lock, { force: true }); } catch (_) {} process.exit(0); }
process.once('SIGINT', stop);
process.once('SIGTERM', stop);