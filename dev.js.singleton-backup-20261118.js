'use strict';
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const root = __dirname;
const children = [];
const services = [
  { name: 'Make Server :3000', port: 3000, cwd: path.join(root, 'Make-Server'), command: 'node', args: ['index.js'], env: { PORT: '3000' } },
  { name: 'Original Make Server :3001', port: 3001, cwd: path.join(root, 'Make-Original-Server'), command: 'node', args: ['index.js'], env: { PORT: '3001' } },
  { name: 'V5.6 Master WhatsApp Bot', port: 8787, cwd: root, command: process.execPath, args: ['index.js'], env: {
    BDRIS_AUTOFILL_URL: 'http://127.0.0.1:3000',
    BDRIS_ORIGINAL_URL: 'http://127.0.0.1:3001',
    BRIDGE_PORT: '8791', DASHBOARD_PORT: '8792',
    TAILSCALE_REVIEW_HTTPS_PORT: '10000'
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
    windowsHide: false,
    stdio: 'inherit'
  });
  children.push(child);
  console.log('[DEV] started ' + item.name + ' (pid=' + child.pid + ')');
  child.on('exit', (code, signal) => console.log('[DEV] ' + item.name + ' exited code=' + code + ' signal=' + signal));
}
(async () => {
  console.log('=== BDRIS ALL-IN-ONE DEV ===');
  for (const item of services) {
    if (await listening(item.port)) {
      console.log('[DEV] ' + item.name + ' already listening; not starting duplicate');
      continue;
    }
    launch(item);
    await new Promise(r => setTimeout(r, 900));
  }
  console.log('[DEV] WhatsApp connection হলে Master নিজে React Parser চালু করবে; V153 Worker attach হবে।');
  console.log('[DEV] Ctrl+C দিলে এই launcher-এর child process-গুলো বন্ধ হবে।');
})();
function shutdown() {
  console.log('\n[DEV] stopping processes started by this launcher...');
  for (const child of children) { try { child.kill(); } catch (_) {} }
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
