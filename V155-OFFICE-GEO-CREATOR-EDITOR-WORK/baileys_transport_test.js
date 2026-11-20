'use strict';
const assert = require('assert');
const Module = require('module');
const EventEmitter = require('events');

class FakeSocket extends EventEmitter {
  constructor() { super(); this.ev = this; this.sent = []; this.user = { id: '12345@s.whatsapp.net' }; }
  async sendMessage(jid, payload, options) { const r = { key: { remoteJid: jid, id: `msg-${this.sent.length + 1}`, fromMe: true }, message: payload, options }; this.sent.push(r); return r; }
  async groupMetadata(id) { return { id, subject: 'Test Group' }; }
}
const fakeSock = new FakeSocket();
function fakeMakeWASocket() { return fakeSock; }
const fakeBaileys = {
  default: fakeMakeWASocket,
  makeWASocket: fakeMakeWASocket,
  useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
  makeCacheableSignalKeyStore: keys => keys,
  Browsers: { windows: () => ['Chrome', 'Windows'] },
  DisconnectReason: { loggedOut: 401 },
  jidNormalizedUser: x => x,
  downloadMediaMessage: async () => Buffer.from('media')
};
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'baileys') return fakeBaileys;
  if (request === 'qrcode-terminal') return { generate() {} };
  return originalLoad.apply(this, arguments);
};
const { BaileysTransport, BaileysMessageAdapter } = require('./baileys_transport');

(async () => {
  const t = new BaileysTransport({ BAILEYS_AUTH_DIR: '.test-baileys-auth' });
  await t.start();
  Module._load = originalLoad;
  assert(t.sock === fakeSock, 'socket did not initialize');

  const raw = {
    key: { remoteJid: '26114021924982@lid', id: 'in-1', fromMe: false },
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'Zon-09' } }
  };
  const msg = new BaileysMessageAdapter(t, raw);
  assert.strictEqual(msg.from, '26114021924982@lid');
  assert.strictEqual(msg.hasMedia, true);
  assert.strictEqual(msg.body, 'Zon-09');
  assert.strictEqual(msg.id._serialized, 'false_26114021924982@lid_in-1');
  assert.strictEqual(await msg.getChat().then(x => x.isGroup), false);
  const downloaded = await msg.downloadMedia();
  assert.strictEqual(downloaded.data, Buffer.from('media').toString('base64'));

  const sent = await t.sendMessage(msg.from, { mimetype: 'image/jpeg', data: Buffer.from('abc').toString('base64'), filename: 'x.jpg' }, { caption: 'test' });
  assert.strictEqual(sent.key.remoteJid, '26114021924982@lid');
  assert(Buffer.isBuffer(fakeSock.sent.at(-1).message.image), 'image payload not a Buffer');

  await t.sendMessage('8801904325245@c.us', { mimetype: 'application/pdf', data: Buffer.from('pdf').toString('base64'), filename: 'x.pdf' });
  assert.strictEqual(fakeSock.sent.at(-1).key.remoteJid, '8801904325245@s.whatsapp.net');
  assert(Buffer.isBuffer(fakeSock.sent.at(-1).message.document), 'PDF payload not a document Buffer');

  await t.sendMessage('8801904325245@c.us', { mimetype: 'video/mp4', data: Buffer.from('video').toString('base64'), filename: 'x.mp4' });
  assert.strictEqual(fakeSock.sent.at(-1).key.remoteJid, '8801904325245@s.whatsapp.net');
  assert(Buffer.isBuffer(fakeSock.sent.at(-1).message.video), 'video payload not a Buffer');

  const reply = await msg.reply('hello');
  assert(reply.id._serialized.startsWith('true_26114021924982@lid_'), 'reply id not normalized');

  let upsertSeen = false;
  t.onMessagesUpsert(m => { if (m.from === '26114021924982@lid') upsertSeen = true; });
  fakeSock.emit('messages.upsert', { type: 'notify', messages: [raw] });
  await new Promise(r => setImmediate(r));
  assert.strictEqual(upsertSeen, true);
  console.log('PASS: Baileys transport messages.upsert/downloadMedia/LID/text/image/PDF/video/reply tests');
})().catch(err => { console.error(err); process.exitCode = 1; });
