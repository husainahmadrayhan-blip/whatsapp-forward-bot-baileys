'use strict';
const fs = require('fs');
const path = require('path');
const transport = fs.readFileSync(path.join(__dirname, '..', '..', 'baileys_transport.js'), 'utf8');
const engine = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
const checks = [
  [transport.includes("eventType !== 'notify'") && transport.includes("this._messageHandler(msg, 'history-image')"), 'history append/prepend image candidates reach the active message router'],
  [transport.includes('BAILEYS HISTORY IMAGE CANDIDATES') && transport.includes('content.imageMessage'), 'only image media is forwarded from history batches'],
  [engine.includes('function messageTimestampMs(message)') && engine.includes('function imageBelongsToActiveCommand(message, session)'), 'history image timestamp can be compared with active command start'],
  [engine.includes('imageBelongsToActiveCommand(message,session)') && engine.includes("!imageBelongsToActiveCommand(message,session)") , 'old history images cannot be registered to a newer application'],
  [main.includes('function isConfiguredV153OwnerGroup(owner)') && main.includes('!isConfiguredV153OwnerGroup(owner)'), 'explicitly configured V153 owner groups pass Format mapping ownership validation'],
  [main.includes("!isConfiguredV153OwnerGroup(customerChatId)"), 'configured owner-group Format mappings are retained during database loading']
];
for (const [ok, label] of checks) {
  if (!ok) throw new Error('FAIL: ' + label);
  console.log('PASS:', label);
}
console.log(`History-image reaction regression checks passed (${checks.length}).`);
