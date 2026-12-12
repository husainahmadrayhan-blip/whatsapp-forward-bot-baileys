'use strict';

/**
 * V155 production Playwright runtime. One isolated BrowserContext per BDRIS
 * application. No Chrome Extension APIs, service worker, or extension socket.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { PlaywrightSessionQueue } = require('./playwright-session-queue');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('playwright-core');

const BDRIS_HOME = 'https://bdris.gov.bd/';
const BDRIS_APPLICATION_PATH = '/br/application';
// Public application URL retained for callers that import this module.
const BDRIS_APPLICATION = new URL(BDRIS_APPLICATION_PATH, BDRIS_HOME).href;
const CONTENT_BRIDGE = path.join(__dirname, 'compat', 'bdris-content-bridge.js');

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

class PlaywrightBrowserManager {
  constructor(options = {}) {
    this.options = options;
    this.browser = null;
    this.sessions = new Map();
    this.cancelledStarts = new Set();
    this.launching = null;
    // Keep eight application slots available as the guaranteed baseline.
    // Extra slots are enabled only when free RAM and sampled CPU headroom allow.
    const configuredMinimum = Number(process.env.PLAYWRIGHT_MIN_CONCURRENCY || 8);
    const configuredMaximum = Number(process.env.PLAYWRIGHT_MAX_SESSIONS || 12);
    const configuredQueue = Number(process.env.PLAYWRIGHT_MAX_QUEUE || 32);
    this.minConcurrency = Math.max(8, Math.min(12, Number.isFinite(configuredMinimum) ? configuredMinimum : 8));
    this.maxSessions = Math.max(12, this.minConcurrency, Math.min(12, Number.isFinite(configuredMaximum) ? configuredMaximum : 12));
    this.maxQueued = Math.max(8, Math.min(200, Number.isFinite(configuredQueue) ? configuredQueue : 32));
    this.lastCpuSnapshot = this.readCpuSnapshot();
    this.lastCpuSampleAt = Date.now();
    this.lastCpuPercent = 0;
    this.lastAdaptiveCapacity = 0;
    this.sessionQueue = new PlaywrightSessionQueue({
      getCapacity: () => this.getAdaptiveConcurrency(),
      maxQueued: this.maxQueued,
      onTaskError: async (sessionKey, error) => {
        console.error(`[V155 QUEUE] queued application failed session=${String(sessionKey).slice(0,8)}:`, error?.stack || error?.message || error);
        if (typeof this.options.onEvent === 'function') {
          await this.options.onEvent({ type: 'BDRIS_STAGE_ERROR', sessionKey, stage: 'application-start', message: error?.message || String(error) });
        }
      }
    });
    this.queueMonitor = setInterval(() => this.sessionQueue.pump(), 10000);
    this.queueMonitor.unref?.();
    this.runtimeDir = path.join(__dirname, '..', 'runtime');
    this.endpointFile = path.join(this.runtimeDir, 'playwright-host.json');
    this.hostScript = path.join(__dirname, 'playwright-browser-host.js');
    this.bridgeBindingName = `__v154BridgeSend_${process.pid}_${crypto.randomBytes(5).toString('hex')}`;
  }

  readCpuSnapshot() {
    const cpus = os.cpus() || [];
    let idle = 0, total = 0;
    for (const cpu of cpus) {
      const times = cpu.times || {};
      idle += Number(times.idle || 0);
      total += Object.values(times).reduce((sum, value) => sum + Number(value || 0), 0);
    }
    return { idle, total };
  }

  getAdaptiveConcurrency() {
    const now = Date.now();
    if (now - this.lastCpuSampleAt >= 5000) {
      const current = this.readCpuSnapshot();
      const totalDelta = current.total - this.lastCpuSnapshot.total;
      const idleDelta = current.idle - this.lastCpuSnapshot.idle;
      if (totalDelta > 0) this.lastCpuPercent = Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100));
      this.lastCpuSnapshot = current;
      this.lastCpuSampleAt = now;
    }
    const freeGb = os.freemem() / (1024 ** 3);
    let capacity = this.minConcurrency;
    if (freeGb >= 8 && this.lastCpuPercent < 80) capacity = Math.min(this.maxSessions, 10);
    if (freeGb >= 12 && this.lastCpuPercent < 65) capacity = Math.min(this.maxSessions, 12);
    capacity = Math.max(this.minConcurrency, Math.min(this.maxSessions, capacity));
    if (capacity !== this.lastAdaptiveCapacity) {
      this.lastAdaptiveCapacity = capacity;
      console.log(`[V155 RESOURCE] adaptive capacity=${capacity} minimum=${this.minConcurrency} maximum=${this.maxSessions} freeRAM=${freeGb.toFixed(1)}GB cpu=${this.lastCpuPercent.toFixed(0)}% active=${this.sessionQueue?.stats().active || 0} queued=${this.sessionQueue?.stats().queued || 0}`);
    }
    return capacity;
  }

  getQueueStatus() {
    return { ...this.sessionQueue.stats(), freeRamBytes: os.freemem(), totalRamBytes: os.totalmem(), cpuPercent: this.lastCpuPercent };
  }

  isPidAlive(pid) {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
    try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code === 'EPERM'; }
  }

  async readHostEndpoint() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.endpointFile, 'utf8'));
      if (saved.wsEndpoint && this.isPidAlive(saved.pid)) return saved;
      if (!this.isPidAlive(saved.pid)) fs.unlinkSync(this.endpointFile);
    } catch (_) {}
    return null;
  }

  async startDetachedHost() {
    fs.mkdirSync(this.runtimeDir, { recursive: true });
    const child = spawn(process.execPath, [this.hostScript], {
      cwd: path.resolve(__dirname, '..', '..'), env: process.env, detached: true,
      stdio: 'ignore', windowsHide: true
    });
    child.unref();
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const endpoint = await this.readHostEndpoint();
      if (endpoint) return endpoint;
      if (child.exitCode !== null) throw new Error(`Playwright Browser Host বন্ধ হয়েছে (exit ${child.exitCode})`);
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw new Error('Playwright Browser Host ৪৫ সেকেন্ডেও প্রস্তুত হয়নি। Chrome/Chromium installation পরীক্ষা করুন।');
  }

  hostCommandLine(pid) {
    if (!this.isPidAlive(pid)) return '';
    try {
      if (process.platform === 'win32') {
        return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `(Get-CimInstance Win32_Process -Filter \"ProcessId = ${Number(pid)}\" -ErrorAction SilentlyContinue).CommandLine`],
          { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
      }
      const cmdline = `/proc/${Number(pid)}/cmdline`;
      return fs.existsSync(cmdline) ? fs.readFileSync(cmdline, 'utf8').replace(/\0/g, ' ') : '';
    } catch (_) { return ''; }
  }

  isManagedHostProcess(pid) {
    const commandLine = this.hostCommandLine(pid);
    return /playwright-browser-host\.js/i.test(commandLine);
  }

  async stopUnreachableHost(endpoint, reason = 'websocket-unreachable') {
    const pid = Number(endpoint?.pid);
    console.warn(`[V154 HOST HEALTH] endpoint unhealthy pid=${pid} reason=${reason}; checking exact host process`);
    if (this.isPidAlive(pid) && this.isManagedHostProcess(pid)) {
      console.warn(`[V154 HOST HEALTH] managed stale host confirmed pid=${pid}; stopping it before replacement`);
      try {
        if (process.platform === 'win32') {
          execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000, windowsHide: true });
        } else {
          process.kill(pid, 'SIGTERM');
        }
      } catch (error) {
        if (this.isPidAlive(pid)) {
          console.warn(`[V154 HOST HEALTH] taskkill/stop request failed pid=${pid}: ${error.message}; trying process termination fallback`);
          try { process.kill(pid, 'SIGTERM'); } catch (fallbackError) {
            console.warn(`[V154 HOST HEALTH] process termination fallback failed pid=${pid}: ${fallbackError.message}`);
          }
        }
      }
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && this.isPidAlive(pid)) await new Promise(resolve => setTimeout(resolve, 200));
      if (this.isPidAlive(pid) && process.platform !== 'win32') {
        try { process.kill(pid, 'SIGKILL'); } catch (_) {}
      }
    } else if (this.isPidAlive(pid)) {
      console.warn(`[V154 HOST HEALTH] PID ${pid} is alive but is not the managed Playwright host; will not kill an unrelated process`);
    }
    // Remove only the endpoint record we inspected. Never delete a newer host's record.
    try {
      const current = JSON.parse(fs.readFileSync(this.endpointFile, 'utf8'));
      if (Number(current.pid) === pid && current.wsEndpoint === endpoint.wsEndpoint) fs.unlinkSync(this.endpointFile);
    } catch (_) {}
  }

  async connectToHost(endpoint) {
    return chromium.connect(endpoint.wsEndpoint, { timeout: 12000 });
  }

  async ensureBrowser() {
    console.log('[V154 PW] ensureBrowser: begin');
    if (this.browser?.isConnected()) { console.log('[V154 PW] ensureBrowser: reuse connected browser'); return this.browser; }
    if (this.launching) return this.launching;
    this.launching = (async () => {
      let endpoint = await this.readHostEndpoint();
      if (!endpoint) { console.log('[V154 PW] ensureBrowser: starting detached host'); endpoint = await this.startDetachedHost(); }
      console.log(`[V154 PW] ensureBrowser: connecting host pid=${endpoint.pid} endpoint=${String(endpoint.wsEndpoint||'').replace(/\?.*/, '?[redacted]')}`);
      try {
        this.browser = await this.connectToHost(endpoint);
      } catch (firstError) {
        console.warn(`[V154 HOST HEALTH] websocket connect failed pid=${endpoint.pid}: ${firstError.message}`);
        await this.stopUnreachableHost(endpoint, firstError.message);
        console.log('[V154 HOST HEALTH] stale endpoint cleared; starting one replacement host');
        endpoint = await this.startDetachedHost();
        try {
          this.browser = await this.connectToHost(endpoint);
        } catch (secondError) {
          await this.stopUnreachableHost(endpoint, secondError.message);
          throw new Error(`নতুন Playwright Browser Host-ও WebSocket-এ সংযোগ দিতে পারেনি (PID ${endpoint.pid}): ${secondError.message}`);
        }
      }
      console.log(`[V154 PW] ensureBrowser: connected pid=${endpoint.pid}`);
      this.browser.on('disconnected', () => { this.browser = null; });
      return this.browser;
    })();
    try { return await this.launching; }
    finally { this.launching = null; }
  }

  async attachBridge(session) {
    const page = session.page;
    session.bridgeBindingName = this.bridgeBindingName;
    await session.context.exposeBinding(session.bridgeBindingName, async (_source, message) => this.handlePageEvent(session.sessionKey, message));
    await session.context.addInitScript(({ bindingName, key }) => {
      Object.defineProperty(window, '__v154BridgeSend', { configurable: true, writable: true, value: (...args) => window[bindingName](...args) });
      window.name = `BDRIS_BOT:${key}`;
    }, { bindingName: session.bridgeBindingName, key: session.sessionKey });
    await page.evaluate(({ bindingName }) => {
      Object.defineProperty(window, '__v154BridgeSend', { configurable: true, writable: true, value: (...args) => window[bindingName](...args) });
    }, { bindingName: session.bridgeBindingName }).catch(() => {});
    await session.context.addInitScript(() => {
      const listeners = [];
      window.__v154RegisterListener = fn => {
        if (typeof fn === 'function') { listeners.push(fn); window.__v154ListenerReady = true; }
      };
      if (typeof window.__v154Dispatch !== 'function') Object.defineProperty(window, '__v154Dispatch', {
        configurable: false,
        value: message => new Promise((resolve, reject) => {
          const fn = listeners[listeners.length - 1];
          if (!fn) return reject(new Error('BDRIS page bridge listener প্রস্তুত নয়'));
          let settled = false;
          const reply = value => { if (!settled) { settled = true; resolve(value); } };
          try {
            const keep = fn(message, {}, reply);
            if (keep !== true && !settled) reply({ ok: true, dispatched: true });
          } catch (error) { reject(error); }
        })
      });
    });
    const onPageDomReady = async targetPage => {
      if (session.closed || targetPage.isClosed()) return;
      try {
        const bridgeReady = await targetPage.evaluate(() => typeof window.__v154Dispatch === 'function' && window.__v154ListenerReady === true).catch(() => false);
        if (!bridgeReady) await targetPage.addScriptTag({ path: CONTENT_BRIDGE });
        if (session.pendingFillData) {
          session.page = targetPage;
          // The Extension advances after its office-selection AJAX step. BDRIS
          // sometimes updates this step without a full navigation, so relying
          // only on domcontentloaded silently leaves the second fill undispatched.
          this.resumeOfficeFill(session, targetPage).catch(error => {
            this.handlePageEvent(session.sessionKey, {
              type: 'BDRIS_STAGE_ERROR', stage: 'office-resume-fill',
              message: error?.message || String(error)
            }).catch(() => {});
          });
        }
      } catch (error) {
        this.handlePageEvent(session.sessionKey, { type: 'BDRIS_STAGE_ERROR', sessionKey: session.sessionKey, stage: 'bridge-inject/resume-fill', message: error.message }).catch(() => {});
      }
    };
    const forwardPageDiagnostics = (targetPage, label) => {
      targetPage.on('console', message => {
        const value = message.text();
        if (/\[BDRIS (?:AutoFill|UPLOAD|TRACE)|\[BDRIS FLOW TRACE\]|\[BDRIS AutoFill\]/i.test(value) || message.type() === 'error') {
          console.log(`[V154 PW PAGE ${label}] ${message.type()}: ${value.slice(0, 1800)}`);
        }
      });
      targetPage.on('pageerror', error => console.error(`[V154 PW PAGE ${label}] uncaught page error:`, error?.stack || error?.message || error));
      targetPage.on('requestfailed', request => {
        const url = request.url();
        if (/bdris\.gov\.bd/i.test(url)) console.warn(`[V154 PW PAGE ${label}] request failed: ${request.method()} ${url.slice(0, 300)} :: ${request.failure()?.errorText || 'unknown'}`);
      });
    };
    forwardPageDiagnostics(page, 'main');
    page.on('domcontentloaded', () => onPageDomReady(page));
    session.context.on('page', child => {
      forwardPageDiagnostics(child, 'child');
      child.on('domcontentloaded', () => {
        try {
          const u = new URL(child.url());
          if (/bdris\.gov\.bd$/i.test(u.hostname)) {
            session.page = child;
            onPageDomReady(child);
          }
        } catch (_) {}
      });
    });
  }


  async restorePersistedSessions(applications = []) {
    const active = (Array.isArray(applications) ? applications : []).filter(app => app && app.sessionKey && !['completed','cancelled','abandoned-on-restart'].includes(String(app.state || '')));
    const wanted = new Map(active.map(app => [String(app.sessionKey), app]));
    if (!wanted.size) return { restored: 0, missing: 0, host: 'no-active-applications' };
    const browser = await this.ensureBrowser().catch(error => { console.warn('[V154 SESSION RESTORE] host unavailable:', error.message); return null; });
    if (!browser) return { restored: 0, missing: wanted.size, host: 'unavailable' };
    let restored = 0;
    const restoredKeys = [];
    for (const context of browser.contexts()) for (const page of context.pages()) {
      if (page.isClosed()) continue;
      const marker = await page.evaluate(() => ({ name: String(window.name || ''), key: String(sessionStorage.getItem('bdrisBotSessionKey') || ''), url: String(location.href || '') })).catch(() => null);
      if (!marker) continue;
      const key = (marker.name.startsWith('BDRIS_BOT:') ? marker.name.slice(10) : '') || marker.key;
      const app = wanted.get(key);
      if (!app || this.sessions.has(key) || !/bdris[.]gov[.]bd/i.test(marker.url)) continue;
      const data = app.data && typeof app.data === 'object' ? app.data : {};
      const session = { sessionKey:key, context, page, createdAt:Number(app.createdAt || Date.now()), officeType:String(app.officeType || data.officeType || 'BIRTHPLACE'), state:String(app.state || 'recovered'), closed:false, json:data, raw:String(app.raw || ''), originalViewport:{width:1779,height:1601}, uploadViewportActive:false, pendingFillData:null, recoveryRestoredAt:Date.now() };
      this.sessions.set(key,session);
      try {
        await this.attachBridge(session);
        await this.ensureContentBridge(session);
        this.sessionQueue.active.add(key);
        wanted.delete(key); restoredKeys.push(key); restored++;
        console.log('[V154 SESSION RESTORE] attached session=' + key.slice(0,8) + ' state=' + session.state);
      } catch(error) {
        this.sessions.delete(key); this.sessionQueue.active.delete(key);
        console.warn('[V154 SESSION RESTORE] reattach failed session=' + key.slice(0,8) + ': ' + error.message);
      }
    }
    for (const key of wanted.keys()) console.warn('[V154 SESSION RESTORE] live BrowserContext not found session=' + key.slice(0,8));
    return { restored, restoredKeys, missing:wanted.size, host:'connected' };
  }

  async discardExistingSessions() {
    const endpoint = await this.readHostEndpoint();
    if (!endpoint) {
      this.sessions.clear();
      return { discarded: 0, host: 'not-running' };
    }
    if (!this.browser?.isConnected()) {
      try {
        this.browser = await this.connectToHost(endpoint);
        this.browser.on('disconnected', () => { this.browser = null; });
      } catch (error) {
        console.warn(`[V154 SESSION DISCARD] old host endpoint unreachable pid=${endpoint.pid}: ${error.message}`);
        await this.stopUnreachableHost(endpoint, error.message);
        this.sessions.clear();
        return { discarded: 0, host: 'stale-host-stopped', headlessOnNextStart: true };
      }
    }
    const contexts = this.browser.contexts().slice();
    let discarded = 0;
    for (const context of contexts) {
      try {
        await context.close();
        discarded++;
      } catch (error) {
        console.warn('[V154 SESSION DISCARD] context close:', error.message);
      }
    }
    this.sessions.clear();

    // A detached host created by an older release may still be running in
    // headed mode. Closing its pages is not enough: terminate that exact host
    // so the next application starts a fresh headless Playwright host.
    try { await this.browser.close(); } catch (_) {}
    this.browser = null;
    if (this.isPidAlive(endpoint.pid) && Number(endpoint.pid) !== process.pid) {
      if (this.isManagedHostProcess(endpoint.pid)) {
        try {
          if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(endpoint.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000, windowsHide: true });
          else process.kill(Number(endpoint.pid), 'SIGTERM');
        } catch (error) { console.warn('[V154 HOST RESTART] stop host:', error.message); }
        const stopDeadline = Date.now() + 7000;
        while (Date.now() < stopDeadline && this.isPidAlive(endpoint.pid)) await new Promise(resolve => setTimeout(resolve, 200));
        if (this.isPidAlive(endpoint.pid) && process.platform !== 'win32') {
          try { process.kill(Number(endpoint.pid), 'SIGKILL'); } catch (error) { console.warn('[V154 HOST RESTART] force stop:', error.message); }
        }
      } else {
        console.warn(`[V154 HOST RESTART] PID ${endpoint.pid} is not the managed host; refusing to terminate unrelated process`);
      }
    }
    try {
      const current = JSON.parse(fs.readFileSync(this.endpointFile, 'utf8'));
      if (Number(current.pid) === Number(endpoint.pid)) fs.unlinkSync(this.endpointFile);
    } catch (_) {}
    return { discarded, host: 'stopped-old-host', headlessOnNextStart: true };
  }

  assertStartActive(sessionKey) {
    const session = this.sessions.get(sessionKey);
    if (this.cancelledStarts.has(sessionKey)) {
      this.cancelledStarts.delete(sessionKey);
      throw new Error(`Application start cancelled session=${String(sessionKey).slice(0,8)}`);
    }
    if (session?.closed) throw new Error(`Application start cancelled session=${String(sessionKey).slice(0,8)}`);
  }

  async startApplication(args = {}) {
    const { sessionKey, json } = args;
    if (!sessionKey || typeof sessionKey !== 'string') throw new Error('sessionKey আবশ্যক');
    if (!json || typeof json !== 'object' || !json.person) throw new Error('React JSON-এর person object পাওয়া যায়নি');
    if (this.sessions.has(sessionKey)) throw new Error('এই Application Session আগে থেকেই চালু আছে');
    const admission = this.sessionQueue.enqueue(sessionKey, () => this.startApplicationNow(args));
    if (admission.queued) {
      const stats = this.getQueueStatus();
      console.log(`[V155 QUEUE] application queued session=${sessionKey.slice(0,8)} position=${admission.position} active=${stats.active} capacity=${stats.capacity} waiting=${stats.queued}`);
      return { started: true, queued: true, queuePosition: admission.position, sessionKey, engine: 'playwright', queue: stats };
    }
    try { return await admission.promise; }
    catch (error) { this.sessionQueue.release(sessionKey); throw error; }
  }

  async startApplicationNow({ sessionKey, json, raw = '', officeType = 'BIRTHPLACE' }) {
    if (!sessionKey || typeof sessionKey !== 'string') throw new Error('sessionKey আবশ্যক');
    if (!json || typeof json !== 'object' || !json.person) throw new Error('React JSON-এর person object পাওয়া যায়নি');
    if (this.sessions.has(sessionKey)) throw new Error('এই Application Session আগে থেকেই চালু আছে');
    const startupAt = Date.now();
    console.log(`[V154 PW] START_APPLICATION begin session=${sessionKey.slice(0,8)} office=${officeType}`);
    this.assertStartActive(sessionKey);
    const browser = await this.ensureBrowser();
    this.assertStartActive(sessionKey);
    console.log(`[V154 PW] browser ready session=${sessionKey.slice(0,8)} ms=${Date.now()-startupAt}`);
    const context = await browser.newContext({ viewport: { width: 1779, height: 1601 }, acceptDownloads: true });
    const session = { sessionKey, context, page: null, createdAt: Date.now(), officeType, state: 'starting', closed: false, json, raw: String(raw || ''),
      // Match the supplied BDRIS final-page reference screenshot (1779x1601 CSS px).
      // Upload controls may temporarily use 700px; preview always restores this size.
      originalViewport: { width: 1779, height: 1601 }, uploadViewportActive: false };
    this.sessions.set(sessionKey, session);
    try {
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] BrowserContext created session=${sessionKey.slice(0,8)}`);
      session.page = await context.newPage();
      this.assertStartActive(sessionKey);
      const page = session.page;
      console.log(`[V154 PW] Page created session=${sessionKey.slice(0,8)}`);
      await this.attachBridge(session);
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] bridge attached session=${sessionKey.slice(0,8)}`);

      // Match the Extension's real entry flow exactly: open the public BDRIS
      // homepage first, then follow its "জন্ম নিবন্ধন আবেদন" link. Do not
      // deep-link to /br/application because that can skip the homepage's
      // application entry step and leave the expected office-choice DOM absent.
      // Extension parity: the Extension waits for the homepage tab to finish
      // loading, then polls its content-script message every 500 ms for up to
      // 30 seconds. BDRIS may render its navigation link after DOMContentLoaded,
      // so a single immediate lookup is not reliable in Playwright.
      console.log(`[V154 PW] navigating homepage session=${sessionKey.slice(0,8)} url=${BDRIS_HOME}`);
      // Do not wait for the full load event: third-party assets can keep it pending
      // even though the BDRIS DOM is already usable.
      await page.goto(BDRIS_HOME, { waitUntil: 'domcontentloaded', timeout: 45000 });
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] homepage DOM ready session=${sessionKey.slice(0,8)} url=${page.url()}`);
      await this.ensureContentBridge(session);
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] homepage bridge ready session=${sessionKey.slice(0,8)}`);
      const isApplicationUrl = url => url.hostname === 'bdris.gov.bd' &&
        (url.pathname === BDRIS_APPLICATION_PATH || url.pathname.startsWith(BDRIS_APPLICATION_PATH + '/'));
      const navigation = page.waitForURL(isApplicationUrl, { timeout: 60000 }).then(() => true, error => ({ error }));
      const openDeadline = Date.now() + 30000;
      let opened = null;
      let lastOpenError = '';
      while (Date.now() < openDeadline && !isApplicationUrl(new URL(page.url()))) {
        await this.ensureContentBridge(session);
        opened = await page.evaluate(() => window.__v154Dispatch({ type: 'BDRIS_OPEN_APPLICATION' }))
          .catch(error => ({ ok: false, error: error.message }));
        if (opened?.opened) { console.log(`[V154 PW] application link clicked session=${sessionKey.slice(0,8)}`); break; }
        lastOpenError = opened?.error || 'আবেদন লিংক এখনও প্রস্তুত হয়নি';
        await page.waitForTimeout(500);
      }
      if (!isApplicationUrl(new URL(page.url()))) {
        if (!opened?.opened) {
          throw new Error(`Extension-এর মতো Home Page থেকে আবেদন লিংক খোলা যায়নি: ${lastOpenError}`);
        }
        const navResult = await navigation;
        if (navResult?.error) throw new Error(`BDRIS application navigation timeout: ${navResult.error.message}`);
      } else {
        await navigation;
      }
      if (!isApplicationUrl(new URL(page.url()))) {
        throw new Error(`BDRIS application page-এ পৌঁছানো যায়নি: ${page.url()}`);
      }
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] application page reached session=${sessionKey.slice(0,8)} url=${page.url()}`);
      session.page = page;
      await this.ensureContentBridge(session);
      this.assertStartActive(sessionKey);
      console.log(`[V154 PW] application bridge ready session=${sessionKey.slice(0,8)}`);

      await page.evaluate(({ payload, addressType }) => {
        sessionStorage.setItem('bdrisBotSessionKey', payload.__botSessionKey || '');
        if (payload.__botJid) sessionStorage.setItem('bdrisBotJid', payload.__botJid);
        window.name = `BDRIS_BOT:${payload.__botSessionKey || ''}`;
        return window.__v154Dispatch({ type: 'BDRIS_FILL', data: payload, addressType });
      }, { payload: json, addressType: officeType });
      this.assertStartActive(sessionKey);
      session.state = 'filling';
      console.log(`[V154 PW] BDRIS_FILL dispatched session=${sessionKey.slice(0,8)} ms=${Date.now()-startupAt}`);
      return { started: true, sessionKey, url: session.page.url(), engine: 'playwright', profileId: sessionKey };
    } catch (error) {
      console.error(`[V154 PW] START_APPLICATION failed session=${sessionKey.slice(0,8)} url=${session.page?.url?.()||'n/a'} state=${session.state}:`, error?.stack || error?.message || error);
      await this.closeSession(sessionKey).catch(() => {});
      this.sessionQueue.release(sessionKey);
      this.cancelledStarts.delete(sessionKey);
      throw error;
    }
  }

  async ensureContentBridge(session) {
    if (!session || session.closed || session.page.isClosed()) throw new Error('Application page বন্ধ হয়েছে');
    await session.page.waitForFunction(() => typeof window.__v154Dispatch === 'function' && window.__v154ListenerReady === true, { timeout: 20000 }).catch(() => {});
    const ready = await session.page.evaluate(() => typeof window.__v154Dispatch === 'function' && window.__v154ListenerReady === true).catch(() => false);
    if (!ready) throw new Error('BDRIS Playwright content bridge initialize হয়নি');
  }

  async resumeOfficeFill(session, targetPage = session?.page) {
    if (!session || session.closed || !targetPage || targetPage.isClosed()) return false;
    if (session.officeFillDispatched) return true;
    if (session.officeResumePromise) return session.officeResumePromise;

    session.officeResumePromise = (async () => {
      const data = session.pendingFillData || session.json;
      const deadline = Date.now() + 45000;
      console.log(`[V154 PW FLOW] office-next acknowledged; waiting for Extension-equivalent form transition session=${session.sessionKey.slice(0,8)}`);

      while (Date.now() < deadline && !session.closed && !targetPage.isClosed()) {
        const ready = await targetPage.evaluate(() => {
          const visible = node => !!node && !!(node.getClientRects().length) &&
            getComputedStyle(node).visibility !== 'hidden' &&
            getComputedStyle(node).display !== 'none';
          const formField = ['#personBirthDate', '#personFirstNameBn', '#birthPlaceCountry']
            .map(selector => document.querySelector(selector)).find(visible);
          const officeVisible = ['#officeBirthplace', '#officePermanent']
            .some(selector => visible(document.querySelector(selector)));
          return { ready: !!formField && !officeVisible, url: location.href,
            formField: formField?.id || '', officeVisible };
        }).catch(() => ({ ready: false, url: targetPage.url(), formField: '', officeVisible: true }));

        if (ready.ready) {
          session.page = targetPage;
          await this.ensureContentBridge(session);
          if (session.officeFillDispatched) return true;
          console.log(`[V154 PW FLOW] office transition ready; dispatching ALL fill session=${session.sessionKey.slice(0,8)} field=${ready.formField}`);
          const result = await targetPage.evaluate(payload =>
            window.__v154Dispatch({ type: 'BDRIS_FILL', data: payload, addressType: 'ALL' }), data);
          if (result?.ok === false) throw new Error(result.error || 'Extension-equivalent second fill rejected');
          session.pendingFillData = null;
          session.officeFillDispatched = true;
          session.state = 'filling';
          console.log(`[V154 PW FLOW] second fill dispatched session=${session.sessionKey.slice(0,8)} url=${targetPage.url()}`);
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const finalUrl = targetPage.url();
      throw new Error(`Office Next-এর পর Extension-এর মতো form transition ৪৫ সেকেন্ডে পাওয়া যায়নি; url=${finalUrl}`);
    })();

    try { return await session.officeResumePromise; }
    finally { session.officeResumePromise = null; }
  }

  async handlePageEvent(sessionKey, message = {}) {
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed) return { ok: false, error: 'Application session নেই' };
    const event = { ...message, sessionKey };
    if (event.type === 'BDRIS_DOCUMENT_READY') session.state = 'documents';
    if (event.type === 'BDRIS_OFFICE_NEXT_CLICKED') {
      session.pendingFillData = event.data || session.json;
      console.log(`[V154 PW FLOW] BDRIS_OFFICE_NEXT_CLICKED received session=${sessionKey.slice(0,8)}; resuming Extension flow`);
      this.resumeOfficeFill(session, session.page).catch(error => {
        session.lastError = String(error?.message || error).slice(0, 700);
        console.error(`[V154 PW FLOW] office resume failed session=${sessionKey.slice(0,8)}:`, session.lastError);
        Promise.resolve(this.options.onEvent?.({ type: 'BDRIS_STAGE_ERROR', sessionKey, stage: 'office-resume-fill', message: session.lastError }, session)).catch(() => {});
      });
    }
    if (event.type === 'BDRIS_STAGE_ERROR') session.lastError = String(event.message || '').slice(0, 700);
    if (typeof this.options.onEvent === 'function') await this.options.onEvent(event, session);
    return { ok: true };
  }

  async dispatch(sessionKey, message) {
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || session.page.isClosed()) throw new Error('এই Application-এর Playwright page পাওয়া যায়নি');
    await this.ensureContentBridge(session);
    return session.page.evaluate(payload => window.__v154Dispatch(payload), message);
  }

  async uploadFile({ sessionKey, base64, fileName, name, mimeType, mime, index }) {
    if (!base64) throw new Error('Upload file data পাওয়া যায়নি');
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || session.page.isClosed()) throw new Error('Upload-এর Application page পাওয়া যায়নি');
    const fileLabel = fileName || name || `document-${index || 1}`;
    // Extension parity: background.js enableInspectLikeUploadLayout() narrows
    // the real Chrome window to 500-700px before touching the upload widget.
    // BDRIS changes its responsive file-input/type/start controls at this width.
    // A 1365px headless viewport skips that proven layout and can leave the
    // file-type/start controls absent or bound to the wrong responsive row.
    if (!session.uploadViewportActive) {
      await session.page.setViewportSize({ width: 700, height: session.originalViewport.height });
      await session.page.waitForTimeout(350);
      session.uploadViewportActive = true;
      const layout = await session.page.evaluate(() => ({ width: innerWidth, height: innerHeight,
        fileInputs: document.querySelectorAll("input[type='file']").length,
        visibleTypeSelects: [...document.querySelectorAll('select.attchment-type-upload')].filter(x => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden').length,
        visibleStartButtons: [...document.querySelectorAll('button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload')].filter(x => x.getClientRects().length && !x.disabled).length
      })).catch(error => ({ error: error.message }));
      console.log(`[V154 PW UPLOAD] Extension-equivalent narrow layout enabled session=${sessionKey.slice(0,8)} ${JSON.stringify(layout)}`);
    }
    const result = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'UPLOAD_FILE', base64, name: fileLabel, mime: mimeType || mime || 'application/octet-stream', index });
    if (!result?.ok) throw new Error(result?.error || 'BDRIS document upload শুরু হয়নি');
    console.log(`[V154 PW UPLOAD] file injection accepted session=${sessionKey.slice(0,8)} index=${index} name=${fileLabel}`);
    const deadline = Date.now() + 60000;
    let last = null;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 700));
      last = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'CHECK_UPLOAD_STATUS', index, name: fileLabel });
      if (last?.status === 'success') {
        console.log(`[V154 PW UPLOAD] server attachment committed session=${sessionKey.slice(0,8)} index=${index} ${JSON.stringify({committedCount:last.committedCount,trace:last.trace})}`);
        if (Number(index) === 2 && session.uploadViewportActive) {
          await session.page.setViewportSize(session.originalViewport);
          await session.page.waitForTimeout(500);
          session.uploadViewportActive = false;
          console.log(`[V154 PW UPLOAD] original desktop viewport restored session=${sessionKey.slice(0,8)} ${JSON.stringify(session.originalViewport)}`);
        }
        return { ...result, uploaded: true, verified: true, uploadDiagnostics: last };
      }
      if (last?.status === 'failed') throw new Error(last.error || 'BDRIS Document upload ব্যর্থ দেখিয়েছে');
    }
    const details = last ? JSON.stringify({ status:last.status, href:last.href, fileInputs:last.fileInputs,
      typeSelects:last.typeSelects, startButtons:last.startButtons, active:last.active,
      committedCount:last.committedCount, committedAdded:last.committedAdded,
      bdrisError:last.bdrisError, trace:last.trace }) : 'কোনো upload status পাওয়া যায়নি';
    throw new Error(`Document ${index} upload ৬০ সেকেন্ডেও BDRIS-এ নিশ্চিত হয়নি: ${details}`);
  }

  async finalizePreview({ sessionKey, relation = 'SELF' }) {
    const session = this.sessions.get(sessionKey);
    if (!session) throw new Error('Preview-এর Application session পাওয়া যায়নি');
    const verified = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'VERIFY_ORIGINAL_FIELDS', json: session.json });
    if (!verified?.ok) throw new Error('BDRIS-এর মূল ফর্মে তথ্য যাচাই হয়নি: ' + (verified?.error || 'unknown'));
    const sourcePage = session.page;
    const oldUrl = sourcePage.url();
    const result = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'FINALIZE_PREVIEW', relation });
    if (!result?.ok && !result?.previewClickStarted && !result?.navigationStarted) throw new Error(result?.error || 'Preview button click হয়নি');
    const deadline = Date.now() + 60000;
    let ready = false;
    while (Date.now() < deadline) {
      const pages = session.context.pages().filter(p => !p.isClosed());
      const candidate = pages.find(p => {
        try { return /(^|\.)bdris\.gov\.bd$/i.test(new URL(p.url()).hostname) && (p !== sourcePage || p.url() !== oldUrl); }
        catch (_) { return false; }
      }) || (sourcePage.isClosed() ? pages.find(p => /bdris\.gov\.bd/i.test(p.url())) : null);
      if (candidate) session.page = candidate;
      const page = session.page;
      if (page && !page.isClosed()) {
        const routeReady = await page.evaluate(() => !!document.querySelector('#otp,input[name="otp"],input[placeholder*="OTP" i]') || !/^\/br\/application(?:[/?#]|$)/i.test(location.pathname)).catch(() => false);
        if (routeReady) { ready = true; break; }
      }
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    if (!ready) throw new Error('BDRIS Preview/OTP পেজ ৬০ সেকেন্ডেও খোলেনি');
    await this.ensureContentBridge(session);
    const confirmation = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'CONFIRM_PREVIEW_DOCUMENTS' });
    if (confirmation?.ok === false) throw new Error(confirmation.error || 'BDRIS document confirmation ব্যর্থ');
    const previewReady = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'WAIT_PREVIEW_READY' });
    if (!previewReady?.ok) throw new Error(previewReady?.error || 'BDRIS-এর পূর্ণ Preview পেজ প্রস্তুত হয়নি');
    session.state = 'preview';
    // Lock OTP submission to the exact BDRIS page reached from this session's
    // verified JSON application. The manual Keeper is a separate OTP-request
    // page only and must never become the application submit target.
    session.verifiedApplicationPage = session.page;
    session.verifiedApplicationJson = session.json;
    // Keep BDRIS markup/geometry and fill only the four explicitly verified JSON keys.
    const rawPerson=session.json?.person||{};
    // The verified JSON can contain either four split name keys or only the
    // combined nameBn/nameEn fields. Mirror the original form-fill split rule.
    const splitFullName=value=>{
      const parts=String(value??'').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g,'').trim().split(/\s+/).filter(Boolean);
      return {first:parts.shift()||'',last:parts.join(' ')};
    };
    const bnParts=splitFullName(rawPerson.nameBn);
    const enParts=splitFullName(rawPerson.nameEn);
    const person={
      ...rawPerson,
      firstNameBn:String(rawPerson.firstNameBn||bnParts.first||'').trim(),
      lastNameBn:String(rawPerson.lastNameBn||bnParts.last||'').trim(),
      firstNameEn:String(rawPerson.firstNameEn||enParts.first||'').trim(),
      lastNameEn:String(rawPerson.lastNameEn||enParts.last||'').trim()
    };
    const nameFill=await session.page.evaluate((p)=>{
      const clean=v=>String(v??'').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
      const fields=[
        {id:'firstBn',part:/প্রথম\s*অংশ/,lang:/বাংলা|bangla/i,value:clean(p.firstNameBn)},
        {id:'lastBn',part:/শেষ\s*অংশ/,lang:/বাংলা|bangla/i,value:clean(p.lastNameBn)},
        {id:'firstEn',part:/প্রথম\s*অংশ/,lang:/ইংরেজি|ইংরেজী|english/i,value:clean(p.firstNameEn)},
        {id:'lastEn',part:/শেষ\s*অংশ/,lang:/ইংরেজি|ইংরেজী|english/i,value:clean(p.lastNameEn)}
      ];
      const labelText=n=>clean(n.textContent).replace(/[():：।]/g,' ').replace(/\s+/g,' ').trim();
      const matches=(text,f)=>/নাম|name/i.test(text)&&f.part.test(text)&&f.lang.test(text);
      const visible=el=>!!(el&&el.getClientRects&&el.getClientRects().length);
      const report={filled:[],alreadyFilled:[],missing:[],emptyJson:[],resolvedValues:{
        firstNameBn:p.firstNameBn,lastNameBn:p.lastNameBn,firstNameEn:p.firstNameEn,lastNameEn:p.lastNameEn
      }};
      for(const f of fields){
        if(!f.value){report.emptyJson.push(f.id);continue;}
        // Pick the smallest visible element that contains the exact label,
        // then locate its paired value cell/container in the same row.
        const labels=[...document.querySelectorAll('td,th,dt,label,span,div,strong,b,p')]
          .filter(el=>visible(el)&&labelText(el).length<100&&matches(labelText(el),f))
          .filter(el=>![...el.children].some(ch=>matches(labelText(ch),f)))
          .sort((a,b)=>labelText(a).length-labelText(b).length);
        let target=null;
        for(const label of labels){
          const row=label.closest('tr');
          if(row){
            const cells=[...row.querySelectorAll(':scope > td, :scope > th')];
            const idx=cells.findIndex(cell=>cell===label||cell.contains(label));
            if(idx>=0&&cells[idx+1]){target=cells[idx+1];break;}
          }
          // Bootstrap-style preview rows often use adjacent columns instead
          // of table cells; walk only a short distance to avoid another field.
          for(let node=label,depth=0;!target&&node&&depth<5;node=node.parentElement,depth++){
            const sib=node.nextElementSibling;
            if(sib&&visible(sib)&&!matches(labelText(sib),f)&&labelText(sib).length<180){target=sib;break;}
          }
        }
        if(!target){
          report.missing.push(f.id);
          continue;
        }
        // Never overwrite an actual value supplied by BDRIS. Only treat this
        // field as already filled when it contains non-placeholder text.
        const existing=clean(target.value||target.textContent).replace(/^(?:-|—|:|：)$/,'').trim();
        if(existing){
          report.alreadyFilled.push(f.id);
          continue;
        }
        const value=document.createElement('span');
        value.textContent=f.value;
        value.setAttribute('data-preview-name',f.id);
        value.style.cssText='display:inline-block!important;visibility:visible!important;opacity:1!important;color:#111!important;font:inherit!important;font-size:14px!important;font-weight:600!important;line-height:1.5!important;white-space:normal!important;min-height:21px!important;';
        target.style.setProperty('display',/^(TD|TH)$/.test(target.tagName)?'table-cell':'inline-block','important');
        for(const [k,v] of Object.entries({visibility:'visible',opacity:'1',height:'auto','min-height':'21px',overflow:'visible'}))target.style.setProperty(k,v,'important');
        target.appendChild(value);
        report.filled.push(f.id);
      }
      return report;
    },person);
    console.log(`[V155 PREVIEW NAME FILL] ${sessionKey.slice(0,8)} JSON=${JSON.stringify({firstNameBn:!!person.firstNameBn,lastNameBn:!!person.lastNameBn,firstNameEn:!!person.firstNameEn,lastNameEn:!!person.lastNameEn,sourceKeys:Object.keys(rawPerson)})} DOM=${JSON.stringify(nameFill)}`);
    // Add the exact submitted original format only inside the unused left gutter
    // shown in the user's reference. This overlay is screenshot-only and does not
    // alter BDRIS form fields, page flow, or the main preview content.
    const sourceFormat = String(session.raw || '').trim();
    if (sourceFormat) {
      const panelResult = await session.page.evaluate(({ raw }) => {
        const id='v155-original-format-gutter';
        document.getElementById(id)?.remove();
        const panel=document.createElement('section');
        panel.id=id;
        panel.setAttribute('aria-label','মূল আবেদন ফরম্যাট');
        panel.style.cssText=[
          'position:fixed!important','left:76px!important','top:420px!important',
          'width:320px!important','height:1120px!important','max-height:calc(100vh - 440px)!important',
          'z-index:2147483000!important','display:flex!important','flex-direction:column!important',
          'overflow:hidden!important','box-sizing:border-box!important','padding:8px 9px!important',
          'background:rgba(255,255,255,.96)!important','border:1px solid #b7d8e8!important',
          'border-radius:4px!important','box-shadow:0 1px 4px rgba(0,0,0,.12)!important',
          'font-family:"Noto Sans Bengali","Noto Sans",Arial,sans-serif!important'
        ].join(';');
        const notice=document.createElement('div');
        notice.textContent='আবেদনপত্রটি সাবমিট করার পূর্বে সকল তথ্য ঠিক আছে কিনা দেখে নিন ও আবেদনকারীকে দেখান। মনে রাখবেন একবার সাবমিট করা হয়ে গেলে আবেদনপত্রটিতে আর এডিট করার সুযোগ থাকবে না।';
        notice.style.cssText='flex:0 0 auto!important;color:#006b2e!important;font-weight:900!important;font-size:12px!important;line-height:1.4!important;text-align:justify!important;margin:0 0 7px!important;padding:0 0 6px!important;border-bottom:2px solid #2b9b55!important;overflow-wrap:anywhere!important;';
        const heading=document.createElement('div');
        heading.textContent='মূল আবেদন ফরম্যাট';
        heading.style.cssText='flex:0 0 auto!important;color:#006b2e!important;font-weight:900!important;font-size:14px!important;margin:0 0 6px!important;';
        const body=document.createElement('pre');
        body.textContent=raw;
        body.style.cssText='display:block!important;flex:1 1 0%!important;height:0!important;min-height:0!important;max-height:100%!important;margin:0!important;padding:0 8px 0 0!important;box-sizing:border-box!important;white-space:pre-wrap!important;overflow-wrap:anywhere!important;word-break:break-word!important;overflow-y:scroll!important;overflow-x:hidden!important;scrollbar-gutter:stable!important;color:#006b2e!important;font-weight:900!important;font-family:"Noto Sans Bengali","Noto Sans",Arial,sans-serif!important;font-size:25px!important;line-height:1.25!important;text-shadow:none!important;';
        panel.append(notice,heading,body);
        document.body.appendChild(panel);
        // Shrink text until the complete original format fits in the reserved box.
        const size=25;
        body.style.setProperty('font-size','25px','important');
        const fits=body.scrollHeight>0 && body.clientHeight>0;
        return {ok:true,rawLength:raw.length,fontSize:size,fits,box:{left:76,top:420,width:320,height:1120},contentHeight:body.scrollHeight,availableHeight:body.clientHeight};
      },{raw:sourceFormat});
      console.log(`[V155 ORIGINAL FORMAT GUTTER] session=${sessionKey.slice(0,8)} ${JSON.stringify(panelResult)}`);
      if (!panelResult?.ok || !panelResult.fits) throw new Error('মূল আবেদন ফরম্যাট নির্ধারিত বাম পাশের জায়গার মধ্যে সম্পূর্ণভাবে ফিট হয়নি; screenshot নিশ্চিত করা হয়নি');
    } else {
      throw new Error('মূল আবেদন ফরম্যাট পাওয়া যায়নি; বাম পাশের ফরম্যাট ছাড়া screenshot তৈরি করা হয়নি');
    }
    // Restore the original desktop viewport after the narrow upload UI, so the
    // screenshot has a consistent BDRIS layout width and never the 700px upload width.
    if(session.uploadViewportActive){await session.page.setViewportSize(session.originalViewport);session.uploadViewportActive=false;}
    await session.page.waitForTimeout(250);
    const snapshot = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'GET_PAGE_SNAPSHOT' }).catch(error => ({ ok: false, error: error.message }));
    const requiredNameKeys = ['firstNameBn','lastNameBn','firstNameEn','lastNameEn'];
    const missingNameValues = requiredNameKeys.filter(key => String(person[key] || '').trim() && !nameFill.filled.includes(({firstNameBn:'firstBn',lastNameBn:'lastBn',firstNameEn:'firstEn',lastNameEn:'lastEn'})[key]) && !nameFill.alreadyFilled.includes(({firstNameBn:'firstBn',lastNameBn:'lastBn',firstNameEn:'firstEn',lastNameEn:'lastEn'})[key]));
    if (missingNameValues.length) throw new Error(`BDRIS Preview-তে Verified JSON-এর নামের ঘর পূরণ হয়নি: ${missingNameValues.join(', ')}; screenshot নিশ্চিত করা হয়নি`);
    const screenshot = await this.screenshot({ sessionKey, fullPage: true });
    const screenshotSize = screenshot.base64 ? (() => { const b=Buffer.from(screenshot.base64,'base64'); return b.length>=24 && b.toString('hex',0,8)==='89504e470d0a1a0a' ? {width:b.readUInt32BE(16),height:b.readUInt32BE(20)} : null; })() : null;
    console.log(`[V155 PREVIEW SCREENSHOT] session=${sessionKey.slice(0,8)} viewport=${JSON.stringify(session.originalViewport)} image=${JSON.stringify(screenshotSize)} fullPage=${screenshot.fullPage} names=${JSON.stringify(nameFill)}`);
    return { ok: true, previewOpened: true, previewClickStarted: true, snapshot: snapshot?.ok ? snapshot : null, screenshot: screenshot.dataUrl, screenshotPath: screenshot.path, screenshotSize, viewport: session.originalViewport, nameFill, screenshotError: snapshot?.ok ? '' : snapshot?.error || '' };
  }

  async createManualOtpKeeper({ sessionKey }) {
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || !session.page || session.page.isClosed())
      throw new Error('Manual OTP Keeper-এর মূল BDRIS application session পাওয়া যায়নি');
    if (session.keeperPage && !session.keeperPage.isClosed()) {
      const ready = await session.keeperPage.evaluate(() => location.hostname === 'bdris.gov.bd').catch(() => false);
      if (ready) return { ok: true, manualKeeper: true, keeperReused: true, sourceSessionKey: sessionKey };
      await session.keeperPage.close().catch(() => {});
      session.keeperPage = null;
    }
    const sourceUrl = session.page.url();
    if (!/^https:\/\/([a-z0-9-]+\.)?bdris\.gov\.bd\//i.test(sourceUrl))
      throw new Error('মূল session বর্তমানে BDRIS পেজে নেই; OTP Keeper খোলা হয়নি');
    const keeper = await session.context.newPage();
    session.keeperPage = keeper;
    try {
      await keeper.goto(sourceUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await keeper.waitForTimeout(500);
      const ready = await keeper.evaluate(() => location.hostname === 'bdris.gov.bd' && document.readyState !== 'loading');
      if (!ready) throw new Error('BDRIS OTP Keeper page প্রস্তুত হয়নি');
      await keeper.addScriptTag({ path: CONTENT_BRIDGE });
      await keeper.waitForFunction(() => typeof window.__v154Dispatch === 'function' && window.__v154ListenerReady === true, { timeout: 15000 });
      const token = await keeper.evaluate(async () => {
        const response = await fetch(location.href, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'follow' });
        if (!response.ok || new URL(response.url, location.href).origin !== location.origin) return '';
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return doc.querySelector('meta[name="_csrf"]')?.content || doc.querySelector('meta[name="csrf-token"]')?.content || doc.querySelector('input[name="_csrf"]')?.value || '';
      });
      if (!token) throw new Error('BDRIS Keeper page থেকে CSRF token পাওয়া যায়নি');
      console.log(`[V155 OTP KEEPER] created exact session=${sessionKey.slice(0,8)} url=${keeper.url()}`);
      return { ok: true, manualKeeper: true, keeperCreated: true, sourceSessionKey: sessionKey };
    } catch (error) {
      await keeper.close().catch(() => {});
      session.keeperPage = null;
      throw error;
    }
  }

  async sendOtp({ sessionKey, phone, otpContext = {}, csrfTokenMode = false }) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!/^01[3-9]\d{8}$/.test(digits)) throw new Error('সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর পাওয়া যায়নি');
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || !session.page || session.page.isClosed()) throw new Error('OTP পাঠানোর Playwright session পাওয়া যায়নি');
    // Preserve the original UDC path for ordinary OTP. APIRequestContext is
    // server-side and avoids the browser CORS "Failed to fetch" error.
    if (!csrfTokenMode) {
      const response = await session.context.request.post('https://api.udcsheva.com/sendotp.php', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html, */*' },
        form: { phone: digits }, timeout: 30000
      });
      const html = await response.text();
      const httpStatus = response.status();
      const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, ' ').trim().slice(0, 500);
      const success = /OTP\s*(?:sent|send).*?(?:success|perfect)|OTP Sent Perfectly|Message has been sent|sent successfully|successfully sent|কোড পাঠানো হয়েছে|ওটিপি পাঠানো হয়েছে/i.test(text);
      const failure = /invalid|failed|failure|error|not sent|limit|exceed|blocked|denied|ব্যর্থ|পাঠানো হয়নি|পাঠানো যায়নি|পাঠানো যায়নি|সীমা|লিমিট|বন্ধ রয়েছে/i.test(text);
      const ok = response.ok() && !!text && success && !failure;
      if (!ok) {
        const error = new Error(text || `UDC অনুরোধ নিশ্চিত হয়নি (HTTP ${httpStatus})`);
        error.httpStatus = httpStatus;
        error.code = /limit|exceed|সীমা|লিমিট/i.test(text) ? 'OTP_LIMIT' : 'OTP_UNCONFIRMED';
        throw error;
      }
      return { ok: true, directUdc: true, httpStatus, responseText: text, message: text };
    }
    const keeperPage = session.keeperPage && !session.keeperPage.isClosed() ? session.keeperPage : null;
    if (!keeperPage) throw new Error('/otp keper চালু নেই; আগে /otp keper কমান্ড দিন');
    await keeperPage.waitForFunction(() => typeof window.__v154Dispatch === 'function' && window.__v154ListenerReady === true, { timeout: 10000 });
    const result = await keeperPage.evaluate(payload => window.__v154Dispatch(payload), {
      type: 'BDRIS_ACTION', action: 'SEND_OTP', value: digits, otpContext, csrfTokenMode: true
    });
    if (!result?.ok) throw new Error(result?.error || 'BDRIS CSRF-token ভিত্তিক OTP request submit হয়নি');
    return { ok: true, csrfTokenUsed: !!result.csrfTokenUsed, status: result.status || 'submitted', message: result.serverMessage || 'BDRIS OTP request submit হয়েছে' };
  }

  async setSubmitPhase(session, phase) {
    session.submitPhase = phase;
    session.submitPhaseAt = Date.now();
    if (typeof this.options.onEvent === 'function') {
      await this.options.onEvent({ type: 'BDRIS_SUBMIT_PHASE', sessionKey: session.sessionKey, phase, at: session.submitPhaseAt }, session);
    }
  }

  async submitOtp({ sessionKey, otp, phone, beforeSubmit }) {
    const session = this.sessions.get(sessionKey);
    const applicationPage = session?.verifiedApplicationPage || session?.page;
    if (!session || session.closed || !applicationPage || applicationPage.isClosed()) throw new Error('এই Verified JSON application-এর BDRIS page পাওয়া যায়নি');
    if (session.keeperPage && applicationPage === session.keeperPage) throw new Error('নিরাপত্তার জন্য OTP Keeper page-এ আবেদন Submit বন্ধ রাখা হয়েছে');
    if (!session.verifiedApplicationJson || session.verifiedApplicationJson !== session.json) throw new Error('এই session-এর Verified JSON application নিশ্চিত নয়; OTP Submit বন্ধ রাখা হয়েছে');
    // All submit/result operations below must run on the verified application
    // page, never on the isolated manual OTP Keeper page.
    session.page = applicationPage;

    // First inspect the live BDRIS page. A restart may have happened after the
    // Submit click but before the Bot persisted the result. Never click twice.
    let current = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'READ_SUBMIT_RESULT' });
    if (current?.status === 'success') {
      session.state = 'completed';
      const finalShot = await this.screenshot({ sessionKey, fullPage: true });
      return { ok: true, status: 'success', applicationNumber: current.applicationNumber || '', addresses: current.addresses || {}, screenshot: finalShot.dataUrl, screenshotPath: finalShot.path, recoveredExistingSubmit: true };
    }
    if (current?.status === 'failed') throw new Error(current.error || 'BDRIS আগের Submit প্রত্যাখ্যান করেছে');

    const previousClickMayHaveHappened = session.state === 'submitting-otp' && ['clicking','clicked'].includes(String(session.submitPhase || ''));
    if (previousClickMayHaveHappened) {
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 700));
        current = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'READ_SUBMIT_RESULT' }).catch(error => ({ status: 'unknown', error: error.message }));
        if (current?.status === 'success') {
          session.state = 'completed';
          await this.setSubmitPhase(session, 'confirmed');
          const finalShot = await this.screenshot({ sessionKey, fullPage: true });
          return { ok: true, status: 'success', applicationNumber: current.applicationNumber || '', addresses: current.addresses || {}, screenshot: finalShot.dataUrl, screenshotPath: finalShot.path, recoveredExistingSubmit: true };
        }
        if (current?.status === 'failed') { session.state = 'awaiting-otp'; await this.setSubmitPhase(session, 'failed'); throw new Error(current.error || 'BDRIS আগের Submit প্রত্যাখ্যান করেছে'); }
      }
      throw new Error('আগের Submit-এর ফল এখনো নিশ্চিত নয়। নিরাপত্তার জন্য OTP বা Submit দ্বিতীয়বার চালানো হয়নি। BDRIS পেজ যাচাই করুন।');
    }

    const otpField = await applicationPage.evaluate(() => {
      const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.disabled;
      const direct = [...document.querySelectorAll([
        '#otp', 'input[name="otp"]', 'input[id*="otp" i]', 'input[name*="otp" i]',
        'input[placeholder*="otp" i]', 'input[placeholder*="ওটিপি"]', 'input[aria-label*="otp" i]',
        'input[autocomplete="one-time-code"]', 'input[name*="verification" i]', 'input[id*="verification" i]'
      ].join(','))].find(visible);
      if (direct) return { found: true, id: direct.id || '', name: direct.name || '', selector: direct.id ? `#${CSS.escape(direct.id)}` : direct.name ? `input[name="${direct.name.replace(/"/g,'\\"')}"]` : 'semantic-otp-input' };
      const labels = [...document.querySelectorAll('label,span,div,p,strong,b')].filter(el => {
        const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        return t.length < 100 && /otp|ওটিপি|one.?time|verification code|যাচাইকরণ কোড/i.test(t) && visible(el);
      });
      for (const label of labels) {
        const forId = label.getAttribute('for');
        const byFor = forId ? document.getElementById(forId) : null;
        if (byFor && byFor.matches('input') && visible(byFor)) return { found: true, id: byFor.id || '', name: byFor.name || '', selector: byFor.id ? `#${CSS.escape(byFor.id)}` : 'label-associated-otp-input' };
        const scope = label.closest('form, .form-group, .mb-3, .input-group, section, div') || label.parentElement;
        const candidate = scope && [...scope.querySelectorAll('input:not([type=hidden])')].find(input => visible(input) && (input.maxLength === 6 || /numeric|one-time-code/i.test(`${input.inputMode} ${input.autocomplete}`)));
        if (candidate) return { found: true, id: candidate.id || '', name: candidate.name || '', selector: candidate.id ? `#${CSS.escape(candidate.id)}` : 'otp-label-nearby-input' };
      }
      return { found: false, url: location.href, visibleInputs: [...document.querySelectorAll('input:not([type=hidden])')].filter(visible).map(x => ({id:x.id,name:x.name,type:x.type,placeholder:x.placeholder,autocomplete:x.autocomplete,maxLength:x.maxLength})).slice(0,20) };
    }).catch(error => ({ found: false, error: error.message }));
    if (!otpField?.found) throw new Error(`এই Verified JSON application page-এ OTP input পাওয়া যায়নি; Keeper page-এ Submit করা হয়নি। URL=${otpField?.url || applicationPage.url()} Inputs=${JSON.stringify(otpField?.visibleInputs || [])}`);

    await this.setSubmitPhase(session, 'preparing');
    const filled = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'SUBMIT_OTP', value: otp, otp, phone });
    if (!filled?.ok) throw new Error(filled?.error || 'OTP/মোবাইল বসানো যায়নি');
    await this.setSubmitPhase(session, 'otp-filled');
    const preSubmitScreenshot = await this.screenshot({ sessionKey, fullPage: true });
    if (typeof beforeSubmit === 'function') await beforeSubmit(Buffer.from(preSubmitScreenshot.base64, 'base64'));
    // Persist an intent marker BEFORE clicking. If the Bot crashes at this
    // exact point, recovery will poll BDRIS instead of risking a duplicate click.
    await this.setSubmitPhase(session, 'clicking');
    const clicked = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'CLICK_OTP_SUBMIT' });
    if (!clicked?.ok) { session.state = 'awaiting-otp'; await this.setSubmitPhase(session, 'failed'); throw new Error(clicked?.error || 'OTP Submit শুরু হয়নি'); }
    session.state = 'submitting-otp';
    await this.setSubmitPhase(session, 'clicked');
    const deadline = Date.now() + 35000;
    let last = null;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const page = session?.page;
      if (!page || page.isClosed()) break;
      last = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'READ_SUBMIT_RESULT' }).catch(error => ({ status: 'pending', error: error.message }));
      if (last?.status === 'failed') { session.state = 'awaiting-otp'; await this.setSubmitPhase(session, 'failed'); throw new Error(last.error || 'BDRIS validation failed'); }
      if (last?.status === 'success') {
        session.state = 'completed';
        await this.setSubmitPhase(session, 'confirmed');
        const finalShot = await this.screenshot({ sessionKey, fullPage: true });
        return { ok: true, status: 'success', applicationNumber: last.applicationNumber || '', addresses: last.addresses || {}, screenshot: finalShot.dataUrl, screenshotPath: finalShot.path, preSubmitScreenshot: preSubmitScreenshot.dataUrl };
      }
    }
    throw new Error(last?.error || 'BDRIS final submission নিশ্চিত করা যায়নি (৩৫ সেকেন্ডে Success/Error পাওয়া যায়নি)');
  }

  async screenshot({ sessionKey, fullPage = true, path: outputPath }) {
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || session.page.isClosed()) throw new Error('Screenshot-এর Application page পাওয়া যায়নি');
    const target = outputPath || path.join(__dirname, '..', 'screenshots', `${sessionKey}-final.png`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const buffer = await session.page.screenshot({ path: target, fullPage: Boolean(fullPage), animations: 'disabled', type: 'png' });
    return { path: target, url: session.page.url(), fullPage: Boolean(fullPage), base64: buffer.toString('base64'), dataUrl: `data:image/png;base64,${buffer.toString('base64')}` };
  }

  async status(sessionKey) {
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed || session.page.isClosed()) return { ok: false, state: 'closed' };
    const page = await session.page.evaluate(() => ({
      url: location.href, title: document.title, readyState: document.readyState,
      visibleErrors: [...document.querySelectorAll('.alert-danger,.invalid-feedback,.text-danger,[role="alert"]')]
        .filter(node => node.getClientRects().length).map(node => (node.innerText || node.textContent || '').trim()).filter(Boolean).slice(0, 5)
    }));
    return { ok: true, state: session.state, ...page };
  }

  async closeSession(sessionKey) {
    const session = this.sessions.get(sessionKey);
    if (!session) {
      const removedFromQueue = this.sessionQueue.removeQueued(sessionKey);
      const wasStarting = this.sessionQueue.active.has(String(sessionKey || ''));
      if (!removedFromQueue && wasStarting) this.cancelledStarts.add(String(sessionKey));
      this.sessionQueue.release(sessionKey);
      return { closed: !!removedFromQueue || wasStarting, missing: true, cancelled: !!removedFromQueue || wasStarting };
    }
    const startupWasInFlight = session.state === 'starting';
    session.closed = true;
    if (startupWasInFlight) this.cancelledStarts.add(String(sessionKey));
    this.sessions.delete(sessionKey);
    if (session.keeperPage && !session.keeperPage.isClosed()) await session.keeperPage.close().catch(() => {});
    await session.context.close().catch(() => {});
    if (!startupWasInFlight) this.cancelledStarts.delete(sessionKey);
    this.sessionQueue.release(sessionKey);
    const stats = this.getQueueStatus();
    console.log(`[V155 QUEUE] session released session=${String(sessionKey).slice(0,8)} active=${stats.active} capacity=${stats.capacity} queued=${stats.queued}`);
    return { closed: true, sessionKey, queue: stats };
  }

  async close() {
    if (this.queueMonitor) clearInterval(this.queueMonitor);
    this.sessionQueue.clear();
    this.cancelledStarts.clear();
    // Drop local references only. Startup policy explicitly discards any old
    // detached host; a fresh headless host is started for the next application.
    this.sessions.clear();
    this.browser = null;
  }
}

module.exports = { PlaywrightBrowserManager, findChrome, BDRIS_APPLICATION };
