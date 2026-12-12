'use strict';

const path = require('path');
const { fork } = require('child_process');
const crypto = require('crypto');
const EventEmitter = require('events');

class PlaywrightWorkerClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.worker = null;
    this.starting = null;
    this.pending = new Map();
    this.closed = false;
    this.workerScript = path.join(__dirname, 'playwright-worker.js');
  }

  async ensureWorker() {
    if (this.closed) throw new Error('Playwright Worker বন্ধ করা হয়েছে');
    if (this.worker && this.worker.connected && this.worker.exitCode === null) return this.worker;
    if (this.starting) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      const child = fork(this.workerScript, [], {
        cwd: path.resolve(__dirname, '..', '..'),
        env: { ...process.env, V155_PLAYWRIGHT_WORKER: '1' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true
      });
      this.worker = child;
      child.stdout?.on('data', chunk => console.log(`[V155 PW WORKER] ${chunk.toString().trimEnd()}`));
      child.stderr?.on('data', chunk => console.error(`[V155 PW WORKER ERROR] ${chunk.toString().trimEnd()}`));
      let ready = false;
      const readyTimer = setTimeout(() => {
        if (!ready) { this.worker = null; try { child.kill(); } catch (_) {} reject(new Error('V153 Playwright Worker ২০ সেকেন্ডে প্রস্তুত হয়নি')); }
      }, 20000);
      readyTimer.unref?.();
      child.on('message', message => {
        if (message?.type === 'ready') {
          ready = true;
          clearTimeout(readyTimer);
          console.log(`[V155 WORKER CLIENT] connected pid=${message.pid}`);
          resolve(child);
          return;
        }
        if (message?.type === 'event') {
          if (typeof this.options.onEvent === 'function') {
            Promise.resolve(this.options.onEvent(message.event || {})).catch(error =>
              console.error('[V155 WORKER EVENT]', error?.stack || error?.message || error));
          }
          this.emit('event', message.event || {});
          return;
        }
        if (message?.type === 'response') {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          if (message.ok) pending.resolve(message.result);
          else {
            const error = new Error(message.error?.message || 'Playwright Worker request failed');
            if (message.error?.stack) error.remoteStack = message.error.stack;
            if (message.error?.code) error.code = message.error.code;
            pending.reject(error);
          }
        }
      });
      child.once('error', error => {
        clearTimeout(readyTimer);
        if (!ready) reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(readyTimer);
        if (this.worker === child) this.worker = null;
        const error = new Error(`V153 Playwright Worker বন্ধ হয়েছে (code=${code}, signal=${signal || 'none'})`);
        for (const [id, pending] of this.pending) pending.reject(error);
        this.pending.clear();
        if (!ready) reject(error);
        if (this.closed) console.log('[V155 WORKER CLIENT] worker stopped cleanly');
        else console.error('[V155 WORKER CLIENT]', error.message);
      });
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  async call(method, ...args) {
    const child = await this.ensureWorker();
    if (!child.connected) throw new Error('V153 Playwright Worker IPC disconnected');
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.send({ type: 'rpc', id, method, args }, error => {
        if (!error) return;
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  discardExistingSessions() { return this.call('discardExistingSessions'); }
  restorePersistedSessions(applications) { return this.call('restorePersistedSessions', applications); }
  startApplication(args) { return this.call('startApplication', args); }
  dispatch(sessionKey, message) { return this.call('dispatch', sessionKey, message); }
  uploadFile(args) { return this.call('uploadFile', args); }
  finalizePreview(args) { return this.call('finalizePreview', args); }
  createManualOtpKeeper(args) { return this.call('createManualOtpKeeper', args); }
  ensureKeeperSession(args) { return this.call('ensureKeeperSession', args); }
  refreshKeeperCsrf(args) { return this.call('refreshKeeperCsrf', args); }
  sendOtp(args) { return this.call('sendOtp', args); }
  submitOtp(args) { return this.call('submitOtp', args); }
  screenshot(args) { return this.call('screenshot', args); }
  status(sessionKey) { return this.call('status', sessionKey); }
  closeSession(sessionKey) { return this.call('closeSession', sessionKey); }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const child = this.worker;
    if (!child) return;
    try {
      const id = crypto.randomUUID();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        this.pending.set(id, { resolve: () => { clearTimeout(timer); resolve(); }, reject: () => { clearTimeout(timer); resolve(); } });
        child.send({ type: 'rpc', id, method: 'close', args: [] }, () => {});
      });
    } catch (_) {}
    try { child.disconnect(); } catch (_) {}
    this.worker = null;
  }
}

module.exports = { PlaywrightWorkerClient };
