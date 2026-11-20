const { Client, LocalAuth } = require('whatsapp-web.js');
const fs = require('fs');
const path = require('path');

const CLIENT_ID = 'normal-whatsapp-bot-v3';
const OUT = path.join(process.cwd(), 'wa-ready-diagnostic.json');

const client = new Client({
  authStrategy: new LocalAuth({ clientId: CLIENT_ID }),
  puppeteer: {
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  }
});

const result = {
  startedAt: new Date().toISOString(),
  package: {},
  events: [],
  probes: []
};

function log(msg, data) {
  const line = `${new Date().toISOString()} ${msg}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(line);
  result.events.push(line);
}

try {
  const pkg = require('whatsapp-web.js/package.json');
  result.package.whatsappWebJs = pkg.version;
} catch (e) { result.package.whatsappWebJs = `ERROR: ${e.message}`; }
try {
  result.package.node = process.version;
  result.package.platform = process.platform;
  result.package.arch = process.arch;
  result.package.cwd = process.cwd();
} catch (_) {}

async function probe(label) {
  const page = client.pupPage;
  const p = { label, at: new Date().toISOString() };
  try { p.state = await client.getState(); } catch (e) { p.stateError = String(e && e.message || e); }
  try { p.wwebVersion = await client.getWWebVersion(); } catch (e) { p.wwebVersionError = String(e && e.message || e); }
  if (page && !page.isClosed()) {
    try {
      p.pageUrl = await page.url();
      p.pageTitle = await page.title();
    } catch (e) { p.pageMetaError = String(e && e.message || e); }
    try {
      p.window = await page.evaluate(() => ({
        readyState: document.readyState,
        href: location.href,
        title: document.title,
        debugVersion: window.Debug?.VERSION ?? null,
        debugVersionBase: window.Debug?.VERSION_BASE ?? null,
        hasWWebJS: typeof window.WWebJS !== 'undefined',
        hasStore: typeof window.Store !== 'undefined',
        storeKeys: typeof window.Store === 'object' ? Object.keys(window.Store).slice(0, 80) : [],
        hasWebpackChunk: Array.isArray(window.webpackChunkwhatsapp_web_client),
        bodyPrefix: (document.body?.innerText || '').slice(0, 600)
      }));
    } catch (e) { p.evaluateError = String(e && e.message || e); }
  } else {
    p.page = 'NO_PAGE_OR_CLOSED';
  }
  result.probes.push(p);
  log(`PROBE ${label}`, p);
}

client.on('qr', () => log('EVENT qr'));
client.on('loading_screen', (percent, msg) => log('EVENT loading_screen', { percent, msg }));
client.on('authenticated', async () => {
  log('EVENT authenticated');
  await probe('authenticated+0');
  setTimeout(() => probe('authenticated+5s'), 5000).catch(() => {});
  setTimeout(() => probe('authenticated+15s'), 15000).catch(() => {});
  setTimeout(() => probe('authenticated+30s'), 30000).catch(() => {});
});
client.on('ready', async () => {
  log('EVENT READY');
  await probe('ready');
  finish(0);
});
client.on('change_state', state => log('EVENT change_state', { state }));
client.on('auth_failure', err => { log('EVENT auth_failure', { error: String(err?.message || err) }); finish(2); });
client.on('disconnected', reason => { log('EVENT disconnected', { reason }); finish(3); });

async function attachPageDiagnostics() {
  const page = client.pupPage;
  if (!page) return;
  page.on('pageerror', err => log('PAGEERROR', { error: String(err?.message || err) }));
  page.on('console', msg => {
    const text = msg.text();
    if (/error|exception|failed|wwebjs|store|webpack|inject/i.test(text)) log('PAGECONSOLE', { type: msg.type(), text });
  });
  page.on('requestfailed', req => log('REQUESTFAILED', { url: req.url(), error: req.failure()?.errorText || null }));
}

function finish(code) {
  result.finishedAt = new Date().toISOString();
  try { fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (_) {}
  log(`FINISH code=${code}`);
  setTimeout(() => process.exit(code), 500);
}

(async () => {
  log('START diagnostic');
  log('PACKAGE', result.package);
  client.initialize().catch(err => {
    log('INITIALIZE_ERROR', { error: String(err?.stack || err) });
    finish(10);
  });
  const timer = setInterval(async () => {
    try {
      await attachPageDiagnostics();
      await probe('poll');
    } catch (e) { log('POLL_ERROR', { error: String(e?.message || e) }); }
  }, 5000);
  setTimeout(() => { clearInterval(timer); finish(20); }, 45000);
})();
