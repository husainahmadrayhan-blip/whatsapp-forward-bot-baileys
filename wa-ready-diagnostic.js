// WhatsApp READY diagnostic - run ONLY after stopping the normal bot.
// Usage: node wa-ready-diagnostic.js
const { Client, LocalAuth } = require('whatsapp-web.js');

const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'normal-whatsapp-bot-v3' }),
  puppeteer: {
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check'
    ]
  }
});

const dump = async (label) => {
  console.log(`\n===== ${label} =====`);
  try { console.log('state:', await client.getState()); } catch (e) { console.log('state ERROR:', e.message); }
  try { console.log('wweb version:', await client.getWWebVersion()); } catch (e) { console.log('wweb ERROR:', e.message); }
  try {
    const p = client.pupPage;
    console.log('page url:', p ? p.url() : 'NO PAGE');
    console.log('page title:', p ? await p.title() : 'NO PAGE');
    if (p) {
      console.log('document.readyState:', await p.evaluate(() => document.readyState));
      console.log('Debug.VERSION:', await p.evaluate(() => window.Debug?.VERSION ?? null));
      console.log('WWebJS:', await p.evaluate(() => !!window.WWebJS));
      console.log('Store:', await p.evaluate(() => !!window.Store));
      console.log('body:', (await p.evaluate(() => document.body?.innerText || '')).slice(0, 1200));
    }
  } catch (e) { console.log('page ERROR:', e.message); }
};

client.on('loading_screen', (p, m) => console.log('EVENT loading_screen:', p, m));
client.on('qr', () => console.log('EVENT qr'));
client.on('authenticated', () => console.log('EVENT authenticated'));
client.on('auth_failure', e => console.log('EVENT auth_failure:', e));
client.on('ready', async () => {
  console.log('EVENT READY');
  await dump('READY');
  setTimeout(() => process.exit(0), 1500);
});
client.on('change_state', s => console.log('EVENT change_state:', s));

(async () => {
  console.log('Starting isolated READY diagnostic...');
  try {
    await client.initialize();
    console.log('initialize() returned');
  } catch (e) {
    console.error('INITIALIZE ERROR:', e);
  }
  let n = 0;
  const t = setInterval(async () => {
    n++;
    await dump(`POLL ${n}`);
    if (n >= 20) {
      clearInterval(t);
      console.log('\nNo READY event after 20 polls. Stop the diagnostic and send this output.');
      process.exit(2);
    }
  }, 2000);
})();
