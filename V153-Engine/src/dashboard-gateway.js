const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

const json = (res, status, payload) => {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
};
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};

function createDashboardGateway(options = {}) {
  const token = String(options.token || '');
  const host = options.host || '127.0.0.1';
  const port = Number(options.port ?? 8792);
  const allowedOrigins = new Set((options.allowedOrigins || []).map(x => String(x).trim()).filter(Boolean));
  const getStatus = options.getStatus || (() => ({}));
  const getMappings = options.getMappings || (() => []);
  const getLogs = options.getLogs || (() => ({ rows: [], file: '' }));
  const getOtp = options.getOtp || (() => ({ session: null, waitingCount: 0 }));
  const startBot = options.startBot || (async () => ({ ok: false, error: 'Bot start unavailable' }));
  const getQueue = options.getQueue || (() => ({ queuedCount: 0, queues: [] }));
  const clearQueue = options.clearQueue || (async () => ({ ok: false, error: 'Clear queue unavailable' }));
  const hits = new Map();

  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '');
    if (origin && (!allowedOrigins.size || !allowedOrigins.has(origin))) return json(res, 403, { ok: false, error: 'Origin not allowed. Set DASHBOARD_ALLOWED_ORIGINS to the exact Vercel origin.' });
    if (origin && allowedOrigins.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const ip = String(req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    const bucket = hits.get(ip) || { start: now, count: 0 };
    if (now - bucket.start > 60_000) { bucket.start = now; bucket.count = 0; }
    bucket.count++;
    hits.set(ip, bucket);
    if (bucket.count > 180) return json(res, 429, { ok: false, error: 'Rate limit exceeded' });

    const url = new URL(req.url, `http://${host}:${port}`);
    if (req.method === 'GET' && (url.pathname === '/logs' || url.pathname === '/queue')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(LOG_VIEWER_HTML);
    }
    if (!token || !safeEqual(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), token)) {
      return json(res, 401, { ok: false, error: 'Dashboard authentication required' });
    }

    try {
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, name: 'bdris-local-dashboard-gateway' });
      if (req.method === 'GET' && url.pathname === '/api/dashboard/status') return json(res, 200, { ok: true, ...getStatus() });
      if (req.method === 'GET' && url.pathname === '/api/dashboard/logs') {
        const limit = Math.max(1, Math.min(2000, Number(url.searchParams.get('limit') || 500)));
        const filter = String(url.searchParams.get('filter') || '').slice(0, 120);
        const result = getLogs(limit, filter) || { rows: [], file: '' };
        return json(res, 200, { ok: true, rows: result.rows || [], file: result.file || '', count: (result.rows || []).length, updatedAt: new Date().toISOString() });
      }
      if (req.method === 'GET' && url.pathname === '/api/application-mappings') return json(res, 200, { ok: true, rows: getMappings() });
      if (req.method === 'GET' && url.pathname === '/api/otp/current') return json(res, 200, { ok: true, ...getOtp() });
      if (req.method === 'GET' && url.pathname === '/api/dashboard/queue') return json(res, 200, { ok: true, ...getQueue() });
      if (req.method === 'POST' && url.pathname === '/api/dashboard/queue/clear') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 8192) return json(res, 413, { ok: false, error: 'Request body too large' });
        }
        const result = await clearQueue();
        return json(res, result?.ok === false ? 409 : 200, result || { ok: true, removedCount: 0 });
      }
      if (req.method === 'POST' && url.pathname === '/api/dashboard/bot/start') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 8192) return json(res, 413, { ok: false, error: 'Request body too large' });
        }
        const result = await startBot();
        return json(res, result?.ok === false ? 409 : 200, result || { ok: true });
      }
      return json(res, 404, { ok: false, error: 'Dashboard route not found' });
    } catch (error) {
      console.error('[DASHBOARD GATEWAY]', error.message);
      return json(res, 500, { ok: false, error: 'Local dashboard operation failed' });
    }
  });
  return { server, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(server.address()); });
  }), close: () => new Promise(resolve => server.close(() => resolve())) };
}
const LOG_VIEWER_HTML = `<!doctype html>
<html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>V154 Live Logs</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b1220;color:#e5edf8;font:14px/1.5 system-ui,Segoe UI,sans-serif}.wrap{max-width:1200px;margin:auto;padding:22px}.head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}h1{font-size:22px;margin:0}.sub{color:#9aabc2;margin:5px 0 18px}.panel{background:#111c2e;border:1px solid #26364e;border-radius:12px;padding:14px;margin:12px 0}.controls{display:flex;gap:8px;flex-wrap:wrap}input,button{background:#0b1525;color:#e5edf8;border:1px solid #344760;border-radius:8px;padding:10px;font:inherit}input{min-width:180px;flex:1}button{cursor:pointer}button.primary{background:#2456a6;border-color:#3975d0}button:disabled{opacity:.5;cursor:wait}.status{color:#9aabc2;margin-top:8px}#logs{height:65vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:#050a12;border:1px solid #26364e;border-radius:10px;padding:12px;font:12px/1.55 Consolas,monospace} .hint{font-size:12px;color:#9aabc2} @media(max-width:600px){.wrap{padding:12px}#logs{height:60vh}}
</style></head><body><main class="wrap"><div class="head"><h1>V154 Live Logs</h1><span id="connection">সংযোগ হয়নি</span></div><p class="sub">Bot, WhatsApp, Review Consent এবং Playwright-এর চলমান লগ এখানে দেখা যাবে।</p>
<section class="panel"><div class="controls"><input id="token" type="password" autocomplete="off" placeholder="dashboard-access-token.local-এর Token দিন"><input id="filter" placeholder="Filter: ERROR / PLAYWRIGHT / REVIEW"><button class="primary" id="refresh">Refresh</button><button id="auto">Auto: OFF</button><button id="clearQueueBtn" type="button">🗑️ Clear Queue</button><button id="copy">Copy</button><button id="download">Download</button></div><div class="status" id="queueSummary">Queued Applications: —</div><div class="status" id="status">প্রথমবার Token দিতে হবে। Token ফাইল: V153-Engine/dashboard-access-token.local</div><p class="hint">এই পেজ লোকাল কম্পিউটারে 127.0.0.1:8792-এ চলে। Token কাউকে প্রকাশ করবেন না।</p></section>
<pre id="logs">লগ দেখার জন্য Token দিয়ে Refresh চাপুন।</pre></main><script>
const $=id=>document.getElementById(id);let timer=null,lastText='',clearingQueue=false;
async function loadQueueSummary(){const token=$('token').value.trim();if(!token)return;try{const r=await fetch('/api/dashboard/queue',{headers:{Authorization:'Bearer '+token},cache:'no-store'});const j=await r.json();if(r.ok&&j.ok)$('queueSummary').textContent='Queued Applications: '+Number(j.queuedCount||0);}catch(_){}}
async function refresh(){const token=$('token').value.trim();if(!token){$('status').textContent='Dashboard Token দিন।';return} $('refresh').disabled=true;try{const q=new URLSearchParams({limit:'1500',filter:$('filter').value.trim()});const r=await fetch('/api/dashboard/logs?'+q,{headers:{Authorization:'Bearer '+token},cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||('HTTP '+r.status));lastText=(j.rows||[]).join('\n');$('logs').textContent=lastText||'এখনও কোনো লগ নেই। Bot চালু হলে এখানে লগ দেখা যাবে।';$('logs').scrollTop=$('logs').scrollHeight;$('status').textContent='মোট '+j.count+' লাইন · আপডেট '+new Date(j.updatedAt).toLocaleTimeString()+' · '+j.file;$('connection').textContent='● Connected';$('connection').style.color='#54d69a'}catch(e){$('connection').textContent='● Disconnected';$('connection').style.color='#ff7777';$('status').textContent='লগ পাওয়া যায়নি: '+e.message+' | Token ঠিক আছে কি না দেখুন।'}finally{$('refresh').disabled=false}}
$('refresh').onclick=()=>{refresh();loadQueueSummary();};$('clearQueueBtn').onclick=async()=>{if(clearingQueue)return;const token=$('token').value.trim();if(!token){$('status').textContent='Dashboard Token দিন।';return}if(!window.confirm('Are you sure you want to clear all queued applications?'))return;clearingQueue=true;$('clearQueueBtn').disabled=true;try{const r=await fetch('/api/dashboard/queue/clear',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:'{}',cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||('HTTP '+r.status));const removed=Number(j.removedCount||0);$('queueSummary').textContent='Queued Applications: 0';$('status').textContent='Cleared '+removed+' queued application(s).';}catch(e){$('status').textContent='Clear Queue failed: '+e.message;}finally{clearingQueue=false;$('clearQueueBtn').disabled=false;}};$('filter').addEventListener('keydown',e=>{if(e.key==='Enter')refresh()});$('auto').onclick=()=>{if(timer){clearInterval(timer);timer=null;$('auto').textContent='Auto: OFF'}else{refresh();timer=setInterval(refresh,2000);$('auto').textContent='Auto: ON'}};$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(lastText);$('status').textContent='লগ কপি হয়েছে।'}catch(e){$('status').textContent='Copy ব্যর্থ: '+e.message}};$('download').onclick=()=>{const blob=new Blob([lastText],{type:'text/plain;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='V154-runtime-log.txt';a.click();URL.revokeObjectURL(a.href)};
</script></body></html>`;

module.exports = { createDashboardGateway };
