'use strict';

// Separate V153 control/workflow process. The V5.6 master remains the only
// Baileys login owner; all socket operations are proxied over this IPC channel.
process.env.V153_EMBEDDED = '1';

const crypto = require('crypto');
console.log('[V153 WORKER BOOT] before Engine module require');
const engine = require('./index');
console.log('[V153 WORKER BOOT] Engine module loaded; attaching IPC socket');
const hostPending = new Map();

function hostCall(method, args = []) {
  if (!process.connected) return Promise.reject(new Error('V5.6 master IPC disconnected'));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    hostPending.set(id, { resolve, reject });
    process.send({ type: 'host-call', id, method, args }, error => {
      if (!error) return;
      hostPending.delete(id);
      reject(error);
    });
  });
}

const proxiedSocket = {
  ws: { readyState: 1 },
  sendMessage: (...args) => hostCall('sendMessage', args),
  updateMediaMessage: (...args) => hostCall('updateMediaMessage', args)
};
const masterTransport = { sock: proxiedSocket, _rememberBotOutbound: message => message };

engine.setFormatMatchRegistrar(payload => hostCall('formatMatch', [payload]));
engine.setWalletBillingRegistrar(payload => hostCall('walletBilling', [payload]));

const METHODS = new Set([
  'handleIncomingRaw', 'shouldOwnRawMessage', 'handleIncomingReactionEntries',
  'classifyFormatText', 'repairRecentFormatMappings', 'isTextOnlyReactionOffice'
]);

process.on('message', async message => {
  if (!message) return;
  if (message.type === 'host-response') {
    const pending = hostPending.get(message.id);
    if (!pending) return;
    hostPending.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(Object.assign(new Error(message.error?.message || 'V5.6 host operation failed'), { code: message.error?.code || '' }));
    return;
  }
  if (message.type !== 'rpc' || !message.id) return;
  const { id, method, args = [] } = message;
  if (!METHODS.has(method) || typeof engine[method] !== 'function') {
    process.send?.({ type: 'response', id, ok: false, error: { message: `Unsupported V153 engine method: ${method}` } });
    return;
  }
  try {
    let result;
    if (method === 'repairRecentFormatMappings') {
      result = await engine.repairRecentFormatMappings(jid => hostCall('discoverCustomerGroup', [jid]));
    } else {
      result = await engine[method](...(Array.isArray(args) ? args : []));
    }
    process.send?.({ type: 'response', id, ok: true, result });
  } catch (error) {
    process.send?.({ type: 'response', id, ok: false, error: { message: error?.message || String(error), stack: error?.stack || '', code: error?.code || '' } });
  }
});

Promise.resolve(engine.setOfficeMatchRegistrar(payload => hostCall('officeMatch', [payload])))
  .then(() => engine.startEmbedded(masterTransport))
  .then(() => {
  console.log(`[V155 V153 WORKER] attached to V5.6 master socket over IPC pid=${process.pid}; no second WhatsApp login`);
  process.send?.({ type: 'ready', pid: process.pid });
}).catch(error => {
  console.error('[V155 V153 WORKER] startup failed:', error?.stack || error?.message || error);
  process.send?.({ type: 'startup-error', error: { message: error?.message || String(error), stack: error?.stack || '' } });
  process.exitCode = 1;
});

process.on('disconnect', () => {
  for (const pending of hostPending.values()) pending.reject(new Error('V5.6 master disconnected'));
  hostPending.clear();
  console.warn('[V155 V153 WORKER] master IPC disconnected; stopping isolated V153 process');
  process.exit(0);
});
