'use strict';
const http = require('http');
const { chromium } = require('playwright');
const PORT = 62629;
const PROFILE = 'C:/projacts/whatsapp-forward-bot-baileys/react-parser/gemini-playwright-profile';
let context = null, page = null, busy = false;
async function resetBrowser(reason) {
  const old = context;
  context = null;
  page = null;
  try { if (old) await old.close(); } catch (_) {}
  console.warn('[Gemini Playwright Worker] context reset:', reason || 'closed context');
}
async function ensureBrowser() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!context) {
        context = await chromium.launchPersistentContext(PROFILE, { headless: false, viewport: { width: 1280, height: 900 } });
      }
      let pages;
      try { pages = context.pages(); } catch (e) { throw e; }
      page = (pages || []).find(p => !p.isClosed()) || await context.newPage();
      if (!page || page.isClosed()) throw new Error('Gemini page closed immediately after creation');
      if (!page.url().startsWith('https://gemini.google.com/')) await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (page.isClosed()) throw new Error('Gemini page closed during navigation');
      return page;
    } catch (error) {
      await resetBrowser(error.message);
      if (attempt === 1) throw error;
      console.warn('[Gemini Playwright Worker] rebuilding browser and retrying once');
    }
  }
  throw new Error('Gemini browser recovery exhausted');
}
function extractJson(text) {
  for (let i=text.length-1;i>=0;i--) {
    if(text[i]!=='{')continue;
    let depth=0,inString=false,escaped=false;
    for(let j=i;j<text.length;j++){
      const c=text[j];
      if(inString){if(escaped)escaped=false;else if(c==='\\\\')escaped=true;else if(c==='"')inString=false;continue;}
      if(c==='"'){inString=true;continue;}
      if(c==='{')depth++;
      else if(c==='}'&&--depth===0){const candidate=text.slice(i,j+1);try{const v=JSON.parse(candidate);if(v&&v.fields&&typeof v.fields==='object')return v;}catch{}break;}
    }
  }
  return null;
}
async function extract(prompt) {
  const p = await ensureBrowser();
  const signIn = await p.getByRole('button', { name: /sign in/i }).count().catch(() => 0);
  if (signIn) return { ok: false, needsLogin: true, error: 'Gemini login required' };
  const input = p.getByRole('textbox', { name: /enter a prompt for gemini/i }).first();
  await input.waitFor({ state: 'visible', timeout: 15000 });
  await input.fill(prompt);
  await p.getByRole('button', { name: /send message/i }).first().click();
  await p.waitForTimeout(18000);
  const text = await p.locator('body').innerText();
  const tail = text.slice(-22000);
  const parsed = extractJson(tail);
  if (!parsed) return { ok: false, error: 'Gemini response did not contain parseable JSON with fields', responseTail: tail.slice(-3000) };
  return { ok: true, json: parsed, responseTail: tail.slice(-500) };
}
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:62529');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, browserOpen: !!context, busy })); }
  if (req.method !== 'POST' || req.url !== '/extract') { res.writeHead(404); return res.end('not found'); }
  if (busy) { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'Gemini Browser Worker busy' })); }
  let data = '';
  req.on('data', chunk => { data += chunk; if (data.length > 300000) req.destroy(); });
  req.on('end', async () => {
    busy = true;
    try {
      const body = JSON.parse(data);
      if (typeof body.prompt !== 'string' || !body.prompt.trim()) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'Prompt missing' })); }
      const result = await extract(body.prompt);
      res.writeHead(result.ok ? 200 : 422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(error.message || error) })); }
    } finally { busy = false; }
  });
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('[Gemini Playwright Worker] Listening http://127.0.0.1:' + PORT);
  ensureBrowser().then(()=>console.log('[Gemini Playwright Worker] Gemini browser ready')).catch(e=>console.error('[Gemini Playwright Worker] browser startup failed:',e.message));
});
