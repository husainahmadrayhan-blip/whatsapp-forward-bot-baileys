process.env.V153_EMBEDDED = '1';
process.env.BRIDGE_PORT = '8791';
const Module = require('module');
const origLoad = Module._load;
let lastModules = [];
Module._load = function (request, parent, isMain) {
  lastModules.push(request);
  if (lastModules.length > 12) lastModules.shift();
  return origLoad.apply(this, arguments);
};
const _parse = JSON.parse;
JSON.parse = function (s, ...rest) {
  process._rawDebug('[JSON.parse] len=' + (typeof s === 'string' ? s.length : -1));
  const t = Date.now();
  const r = _parse.call(this, s, ...rest);
  process._rawDebug('[JSON.parse] done ' + (Date.now() - t) + 'ms');
  if (typeof s === 'string' && s.length > 1000000) {
    const seen = new Map();
    const prox = new Proxy(r, {
      get(target, prop) {
        const c = (seen.get(String(prop)) || 0) + 1;
        seen.set(String(prop), c);
        if (c <= 3) process._rawDebug('[STATE GET] ' + String(prop));
        return target[prop];
      }
    });
    setTimeout(() => { process._rawDebug('[STATE ACCESS SUMMARY] ' + JSON.stringify([...seen.entries()])); }, 12000);
    return prox;
  }
  return r;
};
const origWait = Atomics.wait;
Atomics.wait = function (...a) {
  process._rawDebug('[Atomics.wait] ' + a[2] + 'ms');
  return origWait.apply(this, a);
};
setTimeout(() => { console.log('[DIAG] auto-exit'); process.exit(0); }, 30000);
console.log('[DIAG] pid=' + process.pid + ' requiring engine...');
const t0 = Date.now();
require('./src/index.js');
console.log('[DIAG] engine module loaded in ' + (Date.now() - t0) + 'ms');
