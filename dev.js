'use strict';
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const root = __dirname;
const children = [];
const lockPath = path.join(root, '.dev.lock');
const logDir = path.join(root, 'logs');
const liveLogPath = path.join(logDir, 'dev-live.log');

function ensureLogFile() {
  fs.mkdirSync(logDir, { recursive: true });
  try {
    if (fs.existsSync(liveLogPath) && fs.statSync(liveLogPath).size > 5 * 1024 * 1024) {
      const backup = liveLogPath + '.1';
      try { fs.rmSync(backup, { force: true }); } catch (_) {}
      fs.renameSync(liveLogPath, backup);
    }
  } catch (error) { console.error('[DEV LOGGER] log setup failed:', error.message); }
}
function stamp() { return new Date().toISOString(); }
function writeLog(service, streamName, text) {
  const line = '[' + stamp() + '][' + service + '][' + streamName + '] ' + text;
  console.log(line);
  try { fs.appendFileSync(liveLogPath, line + '\n', 'utf8'); }
  catch (error) { console.error('[DEV LOGGER] file write failed:', error.message); }
}
function pipeChildStream(stream, service, streamName) {
  if (!stream) return;
  stream.setEncoding('utf8');
  let pending = '';
  stream.on('data', chunk => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) writeLog(service, streamName, line);
  });
  stream.on('end', () => { if (pending) writeLog(service, streamName, pending); });
}
function isProcessRunning(pid) {
  if (process.platform === 'win32') {
    const result = spawnSync('tasklist.exe', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8', windowsHide: true
    });
    if (result.error || result.status !== 0) throw result.error || new Error('tasklist failed');
    return (result.stdout || '').split(/\r?\n/).some(line => new RegExp('^"[^"]+","' + pid + '"').test(line.trim()));
  }
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
function acquireLauncherLock() {
  try {
    if (fs.existsSync(lockPath)) {
      const owner = Number(fs.readFileSync(lockPath, 'utf8').trim());
      if (Number.isInteger(owner) && owner > 0 && isProcessRunning(owner)) {
        console.log('[DEV] another npm run dev launcher is already active (pid=' + owner + '); exiting.');
        process.exit(0);
      }
      fs.rmSync(lockPath, { force: true });
    }
    fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
  } catch (error) { console.error('[DEV] launcher lock failed:', error.message); process.exit(1); }
}
function releaseLauncherLock() {
  try { if (fs.existsSync(lockPath) && Number(fs.readFileSync(lockPath, 'utf8').trim()) === process.pid) fs.rmSync(lockPath, { force: true }); } catch (_) {}
}
ensureLogFile();
writeLog('DEV', 'INFO', 'Central live logger initialized. Log file: ' + liveLogPath);
acquireLauncherLock();
process.on('exit', releaseLauncherLock);

const parserDir = path.join(root, 'V153-Engine', 'react-parser');
const platformDir = path.join(root, '..', 'unified-service-platform');
const services = [
  { name: 'Tailscale Funnel Monitor', cwd: parserDir, command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(parserDir, 'START-TAILSCALE-PARSER-AUTO.ps1')], env: {} },
  { name: 'Make Server :3000', port: 3000, cwd: path.join(root, 'Make-Server'), command: 'node', args: ['index.js'], env: { PORT: '3000', HOST: '127.0.0.1' } },
  { name: 'Unified Platform :3400', port: 3400, cwd: platformDir, command: process.env.PYTHON || 'python', args: ['server.py'], env: { HOST: '127.0.0.1', PORT: '3400', PLATFORM_DB: path.join(platformDir, 'data', 'platform.sqlite3') } },
  { name: 'Unified Secure Gateway :3401', port: 3401, cwd: platformDir, command: process.execPath, args: ['gateway.js'], env: { PLATFORM_GATEWAY_HOST: '127.0.0.1', PLATFORM_GATEWAY_PORT: '3401', PLATFORM_AUTH_ORIGIN: 'http://127.0.0.1:3400' } },
  { name: 'Unified Glass Dashboard :8080', port: 8080, cwd: path.join(root, 'Unified-Dashboard'), command: process.execPath, args: ['server.js'], env: { UNIFIED_DASHBOARD_PORT: '8080', UNIFIED_DASHBOARD_HOST: '127.0.0.1' } },
  { name: 'V5.6 Master WhatsApp Bot', port: 8791, cwd: root, command: process.execPath, args: ['index.js'], env: {
    BDRIS_AUTOFILL_URL: 'http://127.0.0.1:3000',
    BDRIS_ORIGINAL_URL: 'http://127.0.0.1:3000',
    BRIDGE_PORT: '8791', DISABLE_DASHBOARD_GATEWAY: '1',
    TAILSCALE_REVIEW_HTTPS_PORT: '10000',
    TAILSCALE_REVIEW_BASE_URL: 'https://desktop-18jqpvf.tail3c7dea.ts.net:10000'
  }}
];
function listening(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(true));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(false)));
  });
}
function launch(item) {
  const child = spawn(item.command, item.args, {
    cwd: item.cwd,
    env: { ...process.env, ...item.env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);
  writeLog('DEV', 'INFO', 'started ' + item.name + ' (pid=' + child.pid + ')');
  pipeChildStream(child.stdout, item.name, 'OUT');
  pipeChildStream(child.stderr, item.name, 'ERR');
  child.on('error', error => writeLog(item.name, 'ERR', 'spawn error: ' + error.message));
  child.on('exit', (code, signal) => writeLog('DEV', 'INFO', item.name + ' exited code=' + code + ' signal=' + signal));
}
(async () => {
  writeLog('DEV', 'INFO', '=== BDRIS ALL-IN-ONE DEV (Parser Port 62829) ===');
  for (const item of services) {
    if (item.port && await listening(item.port)) {
      writeLog('DEV', 'INFO', item.name + ' already listening; not starting duplicate');
      continue;
    }
    launch(item);
    await new Promise(r => setTimeout(r, 900));
  }
  writeLog('DEV', 'INFO', 'All-in-one launcher active. Parser: http://127.0.0.1:62829/index.html?v=337');
  writeLog('DEV', 'INFO', 'Unified Platform: http://127.0.0.1:3400/platform/ | Secure Gateway: 127.0.0.1:3401');
  writeLog('DEV', 'INFO', 'All child stdout/stderr is captured in this terminal and logs/dev-live.log.');
  writeLog('DEV', 'INFO', 'Ctrl+C stops only child processes started by this launcher.');
})();
function shutdown() {
  writeLog('DEV', 'INFO', 'stopping processes started by this launcher...');
  for (const child of children) { try { child.kill(); } catch (_) {} }
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
