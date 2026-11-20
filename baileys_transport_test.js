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

  const banglaProbe = '\u09ac\u09be\u0982\u09b2\u09be \u09aa\u09b0\u09c0\u0995\u09cd\u09b7\u09be: \u0986\u09ac\u09c7\u09a6\u09a8 \u0997\u09cd\u09b0\u09b9\u09a3 \u09b9\u09df\u09c7\u099b\u09c7\u0964';
  await t.sendMessage('8801904325245@c.us', banglaProbe);
  assert.strictEqual(fakeSock.sent.at(-1).message.text, banglaProbe, 'Bangla text changed in Baileys transport');

  const raw = {
    key: { remoteJid: '26114021924982@lid', id: 'in-1', fromMe: false },
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'Zon-09' } }
  };
  const msg = new BaileysMessageAdapter(t, raw);
  await msg.reply(banglaProbe);
  assert.strictEqual(fakeSock.sent.at(-1).message.text, banglaProbe, 'Bangla reply changed in Baileys transport');
  assert.strictEqual(msg.from, '26114021924982@lid');
  assert.strictEqual(msg.hasMedia, true);
  assert.strictEqual(msg.body, 'Zon-09');

  // /make or /verified sent as a photo caption is an image-bearing command, not a quote.
  const captionCommand = new BaileysMessageAdapter(t, { key: { remoteJid: '26114021924982@lid', id: 'caption-make', fromMe: false }, message: { imageMessage: { mimetype: 'image/jpeg', caption: '/make' } } });
  assert.strictEqual(captionCommand.body, '/make', 'image caption command text not extracted');
  assert.strictEqual(captionCommand.hasMedia, true, 'caption command image media not detected');
  assert.strictEqual(captionCommand.mimetype, 'image/jpeg', 'caption command MIME not detected');
  const captionMedia = await captionCommand.downloadMedia();
  assert(captionMedia && captionMedia.data, 'caption command image download failed');
  console.log('PASS: /make image-caption command media detection/download');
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
  // Quoted BRC image: standard stanzaId, missing stanzaId, and wrapped ephemeral payload.
  const quoteCases = [
    { name: 'quoted image', ctx: { stanzaId: 'quoted-1', quotedMessage: { imageMessage: { mimetype: 'image/jpeg' } } } },
    { name: 'quoted image without stanzaId', ctx: { quotedMessage: { imageMessage: { mimetype: 'image/png' } } } },
    { name: 'ephemeral quoted image', wrapped: true, ctx: { stanzaId: 'quoted-3', quotedMessage: { ephemeralMessage: { message: { imageMessage: { mimetype: 'image/webp' } } } } } }
    ,{ name: 'messageContextInfo quoted image', contextOnly: true, ctx: { stanzaId: 'quoted-4', quotedMessage: { imageMessage: { mimetype: 'image/jpeg' } } } }
  ];
  for (const c of quoteCases) {
    const inner = c.contextOnly ? { conversation: '/make', messageContextInfo: c.ctx } : { extendedTextMessage: { text: '/make', contextInfo: c.ctx } };
    const quoteRaw = { key: { remoteJid: '26114021924982@lid', id: 'cmd-'+c.name, fromMe: false }, message: c.wrapped ? { ephemeralMessage: { message: inner } } : inner };
    const command = new BaileysMessageAdapter(t, quoteRaw);
    assert.strictEqual(command.hasQuotedMsg, true, c.name + ': quote not detected');
    const quoted = await command.getQuotedMessage();
    assert(quoted && quoted.hasMedia, c.name + ': quoted image media not detected');
    assert(/^image\//.test(quoted.mimetype), c.name + ': image MIME missing');
    const media = await quoted.downloadMedia();
    assert(media && media.data, c.name + ': quoted image download failed');
  }
  console.log('PASS: Baileys transport messages.upsert/downloadMedia/LID/text/image/PDF/video/reply tests');
})().catch(err => { console.error(err); process.exitCode = 1; });
