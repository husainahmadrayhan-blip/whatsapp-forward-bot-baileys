const fs = require('fs');
const path = require('path');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  downloadMediaMessage,
} = require('baileys');

const OFFICE_NUMBER = String(process.env.BAILEYS_OFFICE_NUMBER || '8801747697869').replace(/\D/g, '');
const AUTH_DIR = path.join(__dirname, '.baileys_auth');
const LOG_DIR = path.join(__dirname, 'baileys-media-log');
const seen = new Set();

function jid(number) { return `${String(number).replace(/\D/g, '')}@s.whatsapp.net`; }
function messageText(message) {
  const m = message?.message || {};
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.documentMessage?.caption || '';
}
function mediaInfo(message) {
  const m = message?.message || {};
  if (m.imageMessage) return { kind: 'image', data: m.imageMessage, mime: m.imageMessage.mimetype || 'image/jpeg', name: 'image.jpg' };
  if (m.documentMessage) return { kind: 'document', data: m.documentMessage, mime: m.documentMessage.mimetype || 'application/octet-stream', name: m.documentMessage.fileName || 'document' };
  if (m.videoMessage) return { kind: 'video', data: m.videoMessage, mime: m.videoMessage.mimetype || 'video/mp4', name: 'video.mp4' };
  return null;
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch (_) {}
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
    browser: ['BDRIS Baileys Bot', 'Chrome', '1.0.0'],
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) { console.log('WhatsApp > Linked devices > Link a device:'); qrcode.generate(qr, { small: true }); }
    if (connection === 'open') console.log('✅ BAILEYS BOT READY → Office:', OFFICE_NUMBER);
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('⚠️ Baileys connection closed →', code || 'unknown');
      if (code !== DisconnectReason.loggedOut) setTimeout(start, 3000);
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      if (!msg?.message || msg.key.fromMe) continue;
      const id = String(msg.key.id || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (seen.size > 5000) seen.clear();
      const from = msg.key.remoteJid || '';
      const text = messageText(msg);
      console.log(`📩 MESSAGE → ${from} → ${text.slice(0, 80)}`);
      const media = mediaInfo(msg);
      if (!media) continue;
      try {
        const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
        fs.mkdirSync(LOG_DIR, { recursive: true });
        fs.writeFileSync(path.join(LOG_DIR, `${Date.now()}-${media.name}`), buffer);
        const caption = `📄 Forwarded document\nSource: ${from}\n${text || ''}`.trim();
        const payload = media.kind === 'image'
          ? { image: buffer, mimetype: media.mime, caption }
          : media.kind === 'video'
            ? { video: buffer, mimetype: media.mime, caption }
            : { document: buffer, mimetype: media.mime, fileName: media.name, caption };
        await sock.sendMessage(jid(OFFICE_NUMBER), payload);
        console.log('✅ MEDIA SENT →', OFFICE_NUMBER, media.name);
      } catch (error) {
        console.error('❌ MEDIA FORWARD FAILED →', error?.message || error);
      }
    }
  });
}
start().catch(error => { console.error(error?.stack || error); process.exitCode = 1; });
