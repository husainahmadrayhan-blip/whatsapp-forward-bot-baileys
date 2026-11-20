'use strict';

// Share the persistent runtime log with the WhatsApp/Bridge process.
require('./runtime-log');

// Detached Playwright browser host. This process is intentionally independent
// from the WhatsApp Bot so a Bot restart does not destroy live BDRIS tabs.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const runtimeDir = path.join(__dirname, '..', 'runtime');
const endpointFile = path.join(runtimeDir, 'playwright-host.json');
fs.mkdirSync(runtimeDir, { recursive: true });

function findChrome() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.platform === 'win32' && process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft/Edge/Application/msedge.exe'),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file)) || '';
}

let browserServer;
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try { await browserServer?.close(); } catch (_) {}
  try {
    const saved = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
    if (Number(saved.pid) === process.pid) fs.unlinkSync(endpointFile);
  } catch (_) {}
  process.exit(0);
}

(async () => {
  console.log('[V154 PLAYWRIGHT HOST] startup requested; locating Chromium');
  const executablePath = findChrome();
  console.log(`[V154 PLAYWRIGHT HOST] launching headless Chromium executable=${executablePath || 'Playwright bundled default'}`);
  const options = {
    host: '127.0.0.1',
    port: 0,
    headless: true, // User-requested: never show a Chrome/Browser window.
    args: ['--no-first-run', '--disable-background-networking', '--disable-dev-shm-usage', '--disable-features=Translate']
  };
  if (executablePath) options.executablePath = executablePath;
  browserServer = await chromium.launchServer(options);
  const payload = { pid: process.pid, wsEndpoint: browserServer.wsEndpoint(), startedAt: Date.now(), version: 1 };
  const temp = `${endpointFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2));
  fs.renameSync(temp, endpointFile);
  console.log(`[V154 PLAYWRIGHT HOST] ready pid=${process.pid}`);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);
  // Keep the supervisor alive even if no browser pages are currently open.
  setInterval(() => {}, 60_000);
})().catch(error => {
  console.error('[V154 PLAYWRIGHT HOST] startup failed:', error.stack || error.message);
  try { fs.unlinkSync(endpointFile); } catch (_) {}
  process.exit(1);
});
