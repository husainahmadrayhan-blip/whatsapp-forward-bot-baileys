const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} = require('baileys');

const filePath = process.argv[2];
const phone = (process.argv[3] || '').replace(/\D/g, '');

if (!filePath || !phone) {
  console.log('ব্যবহার: node baileys-pairing-test.js "PDF/ছবির-পথ" 8801XXXXXXXXX');
  process.exit(1);
}

const mediaFile = path.resolve(filePath);
if (!fs.existsSync(mediaFile)) {
  console.error('ফাইল পাওয়া যায়নি:', mediaFile);
  process.exit(1);
}

const authDir = path.join(__dirname, '.baileys_pairing_auth');
let sent = false;

async function main() {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch (_) {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
    },
    browser: ['Baileys Pairing Test', 'Chrome', '1.0.0'],
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
  });

  sock.ev.on('creds.update', saveCreds);

  if (!state.creds.registered) {
    try {
      const code = await sock.requestPairingCode(phone);
      console.log('\n========================================');
      console.log('PAIRING CODE:', code);
      console.log('========================================');
      console.log('ফোনে: WhatsApp → Linked devices → Link with phone number');
      console.log('তারপর উপরের code লিখুন।');
    } catch (error) {
      console.error('❌ Pairing code তৈরি হয়নি:', error?.message || error);
      process.exitCode = 1;
    }
  }

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      console.log('✅ Baileys connected');
      if (sent) return;
      sent = true;
      try {
        const ext = path.extname(mediaFile).toLowerCase();
        const data = fs.readFileSync(mediaFile);
        const isPdf = ext === '.pdf';
        const message = isPdf
          ? { document: data, mimetype: 'application/pdf', fileName: path.basename(mediaFile), caption: 'Baileys PDF pairing test' }
          : { image: data, mimetype: 'image/jpeg', fileName: path.basename(mediaFile), caption: 'Baileys image pairing test' };
        const result = await sock.sendMessage(`${phone}@s.whatsapp.net`, message);
        console.log('✅ Media sent successfully:', result?.key?.id || 'sent');
      } catch (error) {
        console.error('❌ Media send failed:', error?.message || error);
      }
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('সংযোগ বন্ধ হয়েছে। কারণ code:', code || 'unknown');
      if (code === DisconnectReason.loggedOut) {
        console.log('Pairing session logout হয়েছে; .baileys_pairing_auth মুছে আবার চেষ্টা করুন।');
      }
    }
  });
}

main().catch((error) => {
  console.error('❌ Pairing test error:', error?.stack || error);
  process.exitCode = 1;
});
