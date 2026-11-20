'use strict';

// One process-wide orchestrator shared by the WhatsApp Engine and HTTP bridge.
// Separate instances split the per-application document Buffer cache, causing
// Stage E to see attachment IDs but zero retained binary file parts.
const bridge = require('./bot-bridge');
const { BdrisOrchestrator } = require('./bdris-orchestrator');

const key = Symbol.for('v153.bdrisApiOrchestrator');
if (!globalThis[key]) {
  globalThis[key] = new BdrisOrchestrator({
    emitEvent: evt => bridge.ingestEvents(evt),
  });
}
module.exports = globalThis[key];
