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

  async startApplicationNow({ sessionKey, json, officeType = 'BIRTHPLACE' }) {
    if (!sessionKey || typeof sessionKey !== 'string') throw new Error('sessionKey আবশ্যক');
    if (!json || typeof json !== 'object' || !json.person) throw new Error('React JSON-এর person object পাওয়া যায়নি');
    if (this.sessions.has(sessionKey)) throw new Error('এই Application Session আগে থেকেই চালু আছে');
    const startupAt = Date.now();
    console.log(`[V154 PW] START_APPLICATION begin session=${sessionKey.slice(0,8)} office=${officeType}`);
    this.assertStartActive(sessionKey);
    const browser = await this.ensureBrowser();
    this.assertStartActive(sessionKey);
    console.log(`[V154 PW] browser ready session=${sessionKey.slice(0,8)} ms=${Date.now()-startupAt}`);
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, acceptDownloads: true });
    const session = { sessionKey, context, page: null, createdAt: Date.now(), officeType, state: 'starting', closed: false, json,
      originalViewport: { width: 1365, height: 900 }, uploadViewportActive: false };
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
    const snapshot = await this.dispatch(sessionKey, { type: 'BDRIS_ACTION', action: 'GET_PAGE_SNAPSHOT' }).catch(error => ({ ok: false, error: error.message }));
    const screenshot = await this.screenshot({ sessionKey, fullPage: true });
    return { ok: true, previewOpened: true, previewClickStarted: true, snapshot: snapshot?.ok ? snapshot : null, screenshot: screenshot.dataUrl, screenshotPath: screenshot.path, screenshotError: snapshot?.ok ? '' : snapshot?.error || '' };
  }

  async sendOtp({ sessionKey, phone }) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!/^01[3-9]\d{8}$/.test(digits)) throw new Error('সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর পাওয়া যায়নি');
    const session = this.sessions.get(sessionKey);
    if (!session || session.closed) throw new Error('OTP পাঠানোর Playwright session পাওয়া যায়নি');
    const response = await session.context.request.post('https://api.udcsheva.com/sendotp.php', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html, */*' },
      form: { phone: digits }, timeout: 30000
    });
    const html = await response.text();
    const httpStatus = response.status();
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, ' ').trim().slice(0, 500);
    const success = /OTP\s*(?:sent|send).*?(?:success|perfect)|OTP Sent Perfectly|Message has been sent|sent successfully|successfully sent|কোড পাঠানো হয়েছে|ওটিপি পাঠানো হয়েছে/i.test(text);
    const failure = /invalid|failed|failure|error|not sent|limit|exceed|blocked|denied|ব্যর্থ|পাঠানো হয়নি|পাঠানো যায়নি|পাঠানো যায়নি|সীমা|লিমিট|বন্ধ রয়েছে/i.test(text);
    const ok = response.ok() && !!text && success && !failure;
    return { ok, directUdc: true, httpStatus, responseText: text, message: text || `UDC অনুরোধ নিশ্চিত হয়নি (HTTP ${httpStatus})`, code: ok ? '' : (/limit|exceed|সীমা|লিমিট/i.test(text) ? 'OTP_LIMIT' : 'OTP_UNCONFIRMED') };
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
    if (!session || session.closed || session.page.isClosed()) throw new Error('OTP Submit-এর recovered Playwright page পাওয়া যায়নি');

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

    const otpReady = await session.page.evaluate(() => {
      const input = document.querySelector('#otp,input[name="otp"],input[placeholder*="OTP" i]');
      return !!(input && input.getClientRects().length && !input.disabled);
    }).catch(() => false);
    if (!otpReady) throw new Error('Recovered BDRIS পেজে OTP input পাওয়া যায়নি। ভুল পেজে OTP/Submit চালানো বন্ধ রাখা হয়েছে।');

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
