const http = require('http'); const fs = require('fs'); const path = require('path'); const store = require('../case_store');
const PORT = Number(process.env.PORT || 3030); const roles = { admin: 'ADMIN', office: 'OFFICE_USER', viewer: 'VIEWER' };
function user(req) { const key = String(req.headers['x-office-user'] || 'admin').toLowerCase(); return { name: key, role: roles[key] || 'VIEWER' }; }
function allowed(u, action) { return u.role === 'ADMIN' || (u.role === 'OFFICE_USER' && ['add','replace','adjust'].includes(action)) || (u.role === 'VIEWER' && action === 'view'); }
function json(res, code, data) { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); }
function body(req) { return new Promise((resolve,reject)=>{let s='';req.on('data',x=>s+=x);req.on('end',()=>{try{resolve(JSON.parse(s||'{}'));}catch(e){reject(e);}});}); }
const server = http.createServer(async (req,res) => { try {
  const url = new URL(req.url, `http://${req.headers.host}`); const u = user(req);
  if (url.pathname === '/' && req.method === 'GET') { res.writeHead(200,{'Content-Type':'text/html'}); return res.end(fs.readFileSync(path.join(__dirname,'index.html'))); }
  if (url.pathname === '/api/cases' && req.method === 'GET') return json(res,200,store.read().cases.map(store.publicCase));
  if (url.pathname === '/api/audit' && req.method === 'GET') return json(res,200,store.read().auditLog.slice(-200).reverse());
  const m = url.pathname.match(/^\/api\/cases\/([^/]+)(?:\/documents\/([^/]+))?$/); if (m && req.method === 'GET') { const c=store.read().cases.find(x=>x.applicationNumber===m[1]); return c?json(res,200,store.publicCase(c)):json(res,404,{error:'Case not found'}); }
  const file = url.pathname.match(/^\/files\/([^/]+)$/); if(file && req.method==='GET'){const p=store.filePath(file[1]); if(!fs.existsSync(p))return json(res,404,{error:'Not found'}); return fs.createReadStream(p).pipe(res);}
  if (!m) return json(res,404,{error:'Not found'}); const payload=await body(req);
  if (m[2] && req.method === 'PATCH') { const action=payload.delete?'delete':'adjust'; if(!allowed(u,action))return json(res,403,{error:'Permission denied'}); return json(res,200,store.mutate(m[1],m[2],payload,u)); }
  if (!m[2] && req.method === 'PATCH') { if(!allowed(u,'adjust'))return json(res,403,{error:'Permission denied'}); return json(res,200,store.editCase(m[1],payload,u)); }
  if (!m[2] && req.method === 'POST') { const action=payload.replaceId?'replace':'add'; if(!allowed(u,action))return json(res,403,{error:'Permission denied'}); return json(res,201,store.saveOfficeDocument(m[1],payload,u,payload.replaceId)); }
  json(res,405,{error:'Method not allowed'});
} catch(e) { json(res,400,{error:e.message}); } });
server.listen(PORT,()=>console.log(`Office dashboard: http://localhost:${PORT}`));
