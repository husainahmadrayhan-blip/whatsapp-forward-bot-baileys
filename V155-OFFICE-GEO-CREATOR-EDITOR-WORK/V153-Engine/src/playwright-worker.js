'use strict';

// Dedicated V153 Playwright execution process. The V5.6 master process keeps
// the single Baileys socket; only browser automation is moved out-of-process.
const { PlaywrightBrowserManager } = require('./playwright-browser-manager');

const METHODS = new Set([
  'discardExistingSessions', 'startApplication', 'dispatch', 'uploadFile',
  'finalizePreview', 'createManualOtpKeeper', 'sendOtp', 'submitOtp', 'screenshot', 'status',
  'closeSession', 'close'
]);

const manager = new PlaywrightBrowserManager({
  onEvent: async event => {
    if (process.connected) process.send({ type: 'event', event });
  }
});

process.on('message', async message => {
  if (!message || message.type !== 'rpc' || !message.id) return;
  const { id, method, args = [] } = message;
  if (!METHODS.has(method) || typeof manager[method] !== 'function') {
    process.send?.({ type: 'response', id, ok: false, error: { message: `Unsupported Playwright worker method: ${method}` } });
    return;
  }
  try {
    const result = await manager[method](...(Array.isArray(args) ? args : []));
    process.send?.({ type: 'response', id, ok: true, result });
  } catch (error) {
    process.send?.({ type: 'response', id, ok: false, error: {
      message: error?.message || String(error), stack: error?.stack || '', code: error?.code || ''
    } });
  }
});

process.on('disconnect', async () => {
  try { await manager.close(); } catch (_) {}
  process.exit(0);
});

process.send?.({ type: 'ready', pid: process.pid });
console.log(`[V155 PLAYWRIGHT WORKER] ready pid=${process.pid}; isolated from V5.6 Bot event loop`);
