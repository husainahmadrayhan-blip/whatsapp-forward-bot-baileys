'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..', '..');
const transport = fs.readFileSync(path.join(root, 'baileys_transport.js'), 'utf8');
const router = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const engine = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');

function must(condition, message) { if (!condition) throw new Error(message); }
must(transport.includes("this._messageHandler(msg, 'history-image')"), 'append/prepend image candidates are not forwarded');
must(transport.includes('BAILEYS HISTORY IMAGE CANDIDATES'), 'history image diagnostic missing');
must(transport.includes('function hasImageMessage(message)'), 'wrapped image detection missing');
must(transport.includes('^image\\//i'), 'image MIME matching regex must match image/*');
must(router.includes("if (source === 'history-image')"), 'main router has no history-image route');
must(router.includes('v153Engine.handleIncomingRaw(message.raw)'), 'history image is not passed to V153');
must(engine.includes('if (message?.__v153HistoryImage)'), 'V153 history-image marker gate missing');
must(engine.includes('imageAt < commandAt - 30000'), 'stale history images are not rejected');
must(engine.includes('officeFormatDocumentReactionMap.set(registryKey'), 'image ID is not registered for reactions');
console.log('PASS: selected ZIP image event path is wired transport -> main router -> V153 registry');
