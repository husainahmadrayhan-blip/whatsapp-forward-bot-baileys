'use strict';
const http = require('http');
const { chromium } = require('playwright');
const PORT = 62629;
const CDP_URL = 'http://127.0.0.1:9222';
let context = null, page = null, busy = false;
const PROFILE = 'C:/projacts/whatsapp-forward-bot-baileys/V153-Engine/react-parser/gemini-playwright-profile';
const CHROME = 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';
async function ensureBrowser() {
  if (!context) {
    context = await chromium.launchPersistentContext(PROFILE, { headless: false, executablePath: CHROME, viewport: { width: 1280, height: 900 } });
    page = context.pages()[0] || await context.newPage();
  }
  if (!page || page.isClosed()) page = context.pages()[0] || await context.newPage();
  if (!page.url().startsWith('https://gemini.google.com/')) await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
  return page;
}
function extractJson(text) {
  for (let i=text.length-1;i>=0;i--) {
    if(text[i]!=='{')continue;
    let depth=0,inString=false,escaped=false;
    for(let j=i;j<text.length;j++){
      const c=text[j];
      if(inString){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')inString=false;continue;}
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
  if (signIn > 0) return { ok: false, needsLogin: true, error: 'Gemini Google account login required' };
  const input = p.locator('textarea:visible, [contenteditable=\"true\"]:visible').last();
  await input.waitFor({ state: 'visible', timeout: 15000 });
  const dismiss = p.locator('button').filter({ hasText: /Not now/ });
  if (await dismiss.count()) { await dismiss.last().click({ force: true }).catch(() => {}); await p.waitForTimeout(700); }
  await input.fill(prompt);
  const send = p.locator('button[aria-label^=Send]:visible').last();
  await send.waitFor({ state: 'visible', timeout: 15000 });
  await send.click({ force: true });
  const deadline = Date.now() + 90000;
  let text = '', tail = '', parsed = null;
  while (Date.now() < deadline) {
    text = await p.locator('body').innerText().catch(() => '');
    tail = text.slice(-22000);
    parsed = extractJson(tail);
    if (parsed) return { ok: true, json: parsed, responseTail: tail.slice(-500) };
    await p.waitForTimeout(1000);
  }
  return { ok: false, error: 'Gemini response did not contain parseable JSON with fields after 90s', responseTail: tail.slice(-3000) };
}
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:62529');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, browserOpen: !!context, busy })); }
  if (req.method === 'GET' && req.url === '/status') { (async()=>{try{const p=await ensureBrowser();const input=p.locator('textarea:visible, [contenteditable=\"true\']:visible').last();const ready=await input.isVisible().catch(()=>false);const signIn=await p.getByRole('button',{name:/sign in/i}).count().catch(()=>0);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,browserOpen:!!context,ready,loggedIn:signIn===0,needsLogin:!ready,busy}));}catch(e){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,error:e.message}));}})();return; }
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
      res.writeHead(result.ok || result.needsLogin ? 200 : 422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(error.message || error) })); }
    } finally { busy = false; }
  });
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('[Gemini Playwright Worker] Listening http://127.0.0.1:' + PORT + ' (Chrome Profile 4: p)');
  ensureBrowser().then(()=>console.log('[Gemini Playwright Worker] Gemini browser ready')).catch(e=>console.error('[Gemini Playwright Worker] browser startup failed:',e.message));
});





