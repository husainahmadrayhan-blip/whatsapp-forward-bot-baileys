'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { fork } = require('child_process');

class V153EngineClient {
  constructor(options = {}) {
    this.options = options;
    this.worker = null;
    this.starting = null;
    this.pending = new Map();
    this.activeRoutes = new Map();
    this.groupCommandsFile = path.join(__dirname, '..', 'group-application-commands.json');
    this.groupCommandsCache = {};
    this.groupCommandsMtime = -1;
    this.masterTransport = null;
    this.officeMatchRegistrar = null;
    this.formatMatchRegistrar = null;
    this.walletBillingRegistrar = null;
    this.intentionalStop = false;
    this.workerScript = path.join(__dirname, 'v153-engine-worker.js');
    this.handleIncomingReactionEntries = (...args) => this.call('handleIncomingReactionEntries', ...args);
  }

  setOfficeMatchRegistrar(fn) { this.officeMatchRegistrar = fn; }
  setFormatMatchRegistrar(fn) { this.formatMatchRegistrar = fn; }
  setWalletBillingRegistrar(fn) { this.walletBillingRegistrar = fn; }

  async startEmbedded(masterTransport) {
    if (!masterTransport?.sock) throw new Error('V5.6 master Baileys socket is not ready');
    this.masterTransport = masterTransport;
    await this.ensureWorker();
    return true;
  }

  async ensureWorker() {
    if (this.worker?.connected && this.worker.exitCode === null) return this.worker;
    if (this.starting) return this.starting;
    this.intentionalStop = false;
    this.starting = new Promise((resolve, reject) => {
      const child = fork(this.workerScript, [], {
        cwd: path.resolve(__dirname, '..', '..'),
        env: { ...process.env, V153_EMBEDDED: '1' },
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        serialization: 'advanced',
        windowsHide: true
      });
      this.worker = child;
      let ready = false;
      const pendingRouteStates = [];
      const applyRouteState = message => {
        const jid = String(message.jid || '');
        if (message.active) this.activeRoutes.set(jid, { commandStartedAt: Number(message.commandStartedAt || 0), state: String(message.state || '') });
        else this.activeRoutes.delete(jid);
      };
      const timer = setTimeout(() => { if (!ready) { this.worker = null; try { child.kill(); } catch (_) {} reject(new Error('V153 isolated worker ১২০ সেকেন্ডে ready হয়নি')); } }, 30000);
      timer.unref?.();
      child.on('message', message => {
        if (message?.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          for (const routeState of pendingRouteStates) applyRouteState(routeState);
          pendingRouteStates.length = 0;
          console.log(`[V155 V153 CLIENT] separate V153 process ready pid=${message.pid}`);
          resolve(child);
          return;
        }
        if (message?.type === 'startup-error') {
          clearTimeout(timer);
          this.worker = null;
          try { child.kill(); } catch (_) {}
          reject(new Error(message.error?.message || 'V153 worker startup failed'));
          return;
        }
        if (message?.type === 'route-state') {
          if (!ready) pendingRouteStates.push(message);
          else applyRouteState(message);
          return;
        }
        if (message?.type === 'host-call') {
          this.handleHostCall(child, message).catch(error => {
            try { child.send({ type: 'host-response', id: message.id, ok: false, error: { message: error?.message || String(error), code: error?.code || '' } }); } catch (_) {}
          });
          return;
        }
        if (message?.type === 'response') {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          if (message.ok) pending.resolve(message.result);
          else pending.reject(new Error(message.error?.message || 'V153 worker request failed'));
        }
      });
      child.once('error', error => { clearTimeout(timer); if (!ready) reject(error); });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (this.worker === child) this.worker = null;
        this.activeRoutes.clear();
        const error = new Error(`V153 isolated process stopped (code=${code}, signal=${signal || 'none'})`);
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
        if (!ready) reject(error);
        if (this.intentionalStop) console.log('[V155 V153 CLIENT] worker stopped cleanly');
        else console.error('[V155 V153 CLIENT]', error.message);
        this.intentionalStop = false;
      });
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  async handleHostCall(child, message) {
    const args = Array.isArray(message.args) ? message.args : [];
    let result;
    switch (message.method) {
      case 'sendMessage': {
        const socket = this.masterTransport?.sock;
        if (!socket || socket.ws?.readyState === 3 || socket.ws?.readyState === 2) {
          const error = new Error('WhatsApp connection not ready; message not sent'); error.code = 'WA_NOT_READY'; throw error;
        }
        const sent = await socket.sendMessage(...args);
        result = this.masterTransport._rememberBotOutbound(sent);
        break;
      }
      case 'updateMediaMessage': {
        const socket = this.masterTransport?.sock;
        if (!socket || socket.ws?.readyState === 3 || socket.ws?.readyState === 2) throw new Error('WhatsApp media socket not ready');
        result = await socket.updateMediaMessage(...args);
        break;
      }
      case 'officeMatch':
        if (typeof this.officeMatchRegistrar !== 'function') throw new Error('V153 Office Match registrar not attached');
        result = await this.officeMatchRegistrar(args[0]);
        break;
      case 'formatMatch':
        if (typeof this.formatMatchRegistrar !== 'function') throw new Error('V153 Format Match registrar not attached');
        result = await this.formatMatchRegistrar(args[0]);
        break;
      case 'walletBilling':
        if (typeof this.walletBillingRegistrar !== 'function') throw new Error('V153 Wallet Billing registrar not attached');
        result = await this.walletBillingRegistrar(args[0]);
        break;
      case 'discoverCustomerGroup': {
        const jid = String(args[0] || '');
        const config = require('../../config');
        const officeIdentity = require('../../office_identity_policy');
        result = await officeIdentity.discoverCustomerGroup(config, this.masterTransport, { from: jid });
        break;
      }
      default: throw new Error(`Unsupported V153 host operation: ${message.method}`);
    }
    if (child.connected) child.send({ type: 'host-response', id: message.id, ok: true, result });
  }

  async call(method, ...args) {
    const child = await this.ensureWorker();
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

  handleIncomingRaw(message) { return this.call('handleIncomingRaw', message); }

  getOwnerGroupCommands() {
    try {
      const stat = fs.statSync(this.groupCommandsFile);
      if (stat.mtimeMs !== this.groupCommandsMtime) {
        this.groupCommandsCache = JSON.parse(fs.readFileSync(this.groupCommandsFile, 'utf8')) || {};
        this.groupCommandsMtime = stat.mtimeMs;
      }
    } catch (_) { this.groupCommandsCache = {}; this.groupCommandsMtime = -1; }
    return this.groupCommandsCache;
  }

  normalizeOfficeRoute(value) {
    return String(value || '').toLocaleLowerCase()
      .replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
      .replace(/[\s\-_/\.]+/g, '');
  }

  shouldOwnRawMessage(message) {
    try {
      const jid = String(message?.key?.remoteJid || '');
      const raw = message?.message || {};
      const text = String(raw.conversation || raw.extendedTextMessage?.text || raw.imageMessage?.caption || raw.documentMessage?.caption || '').trim();
      const route = this.activeRoutes.get(jid);
      const age = Date.now() - Number(route?.commandStartedAt || 0);
      const active = !!route && Number(route.commandStartedAt || 0) > 0 && age >= 0 && age <= 6 * 60 * 60 * 1000 &&
        !['idle','completed','cancelled','failed','error','preview-error'].includes(String(route.state || 'idle'));
      const ownerGroup = !!(message?.key?.fromMe && jid.endsWith('@g.us') && String(this.getOwnerGroupCommands()?.[jid]?.command || '').trim());
      const reserved = /^\/(?:আবেদন|abedon|cancel|retry|প্রোফাইল|profiles|verify|verify-done|start-reviewed|otp\s*(?:keper|keeper))(?:\s|$)/iu.test(text);
      let officeSlash = /^\/\s*[০-৯0-9]{1,2}(?=\s*(?:\/|$))/u.test(text);
      const v5Owned = /^\/(?:m|make|mak|\u09ae\u09c7\u0987\u0995|verified|wallet|balance|bal)(?:\s|$)/iu.test(text);
      if (!officeSlash && !v5Owned && /^\/[^\s]+/u.test(text) && !/^\/(?:cancel|বাতিল)(?:\s|$)/iu.test(text)) {
        const officePart = text.slice(1).split('/')[0].trim();
        if (typeof this.options.isOfficeCommand === 'function') officeSlash = !!this.options.isOfficeCommand(officePart);
        else {
          const names = typeof this.options.getOfficeNames === 'function' ? this.options.getOfficeNames() : [];
          const key = this.normalizeOfficeRoute(officePart);
          officeSlash = (names || []).some(name => this.normalizeOfficeRoute(name) === key);
        }
      }
      if (message?.key?.fromMe && !active && !ownerGroup && !/^\s*\/\S+/u.test(text)) return false;
      return active || ownerGroup || reserved || officeSlash || (!!raw.reactionMessage && active);
    } catch (_) { return false; }
  }

  classifyFormatText(text) { return this.call('classifyFormatText', text); }
  repairRecentFormatMappings() { return this.call('repairRecentFormatMappings'); }
  isTextOnlyReactionOffice(...args) { return this.call('isTextOnlyReactionOffice', ...args); }

  close() {
    this.activeRoutes.clear();
    this.intentionalStop = true;
    const child = this.worker;
    this.worker = null;
    if (child?.connected) { try { child.disconnect(); } catch (_) {} }
  }
}

module.exports = { V153EngineClient };
