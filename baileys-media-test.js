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
} = require('baileys');

const mediaPath = process.argv[2];
const targetNumber = (process.argv[3] || '').replace(/\D/g, '');

if (!mediaPath || !targetNumber) {
  console.log('ব্যবহার: node baileys-media-test.js <ছবি/PDF-এর-পথ> <দেশ-কোডসহ-নম্বর>');
  console.log('উদাহরণ: node baileys-media-test.js "C:\\temp\\test.pdf" 8801747697869');
  process.exit(1);
}

const absoluteMediaPath = path.resolve(mediaPath);
if (!fs.existsSync(absoluteMediaPath)) {
  console.error('ফাইল পাওয়া যায়নি:', absoluteMediaPath);
  process.exit(1);
}

function jid(number) {
  return `${number}@s.whatsapp.net`;
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(
    path.join(__dirname, '.baileys_auth_test')
  );

  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (_) {
    version = undefined;
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
    },
    printQRInTerminal: false,
    browser: ['Baileys Media Test', 'Chrome', '1.0.0'],
    logger: pino({ level: 'silent' }),
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('\nএই QR কোডটি WhatsApp > Linked devices > Link a device থেকে স্ক্যান করুন:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      console.log('✅ Baileys connected');
      try {
        const ext = path.extname(absoluteMediaPath).toLowerCase();
        const data = fs.readFileSync(absoluteMediaPath);
        const isPdf = ext === '.pdf';
        const message = isPdf
          ? { document: data, mimetype: 'application/pdf', fileName: path.basename(absoluteMediaPath), caption: 'Baileys PDF test' }
          : { image: data, mimetype: 'image/jpeg', fileName: path.basename(absoluteMediaPath), caption: 'Baileys media test' };

        const result = await sock.sendMessage(jid(targetNumber), message);
        console.log('✅ Media sent successfully');
        console.log('Message key:', result?.key?.id || '(no id returned)');
      } catch (error) {
        console.error('❌ Media send failed:', error?.message || error);
      } finally {
        setTimeout(() => sock.end(undefined), 1500);
      }
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) {
        console.log('সংযোগ বন্ধ হয়েছে; আবার চালালে পুনরায় চেষ্টা হবে।');
      } else {
        console.log('WhatsApp session logout হয়েছে। .baileys_auth_test মুছে আবার QR স্ক্যান করুন।');
      }
    }
  });
}

start().catch((error) => {
  console.error('❌ Baileys test error:', error?.stack || error);
  process.exitCode = 1;
});
