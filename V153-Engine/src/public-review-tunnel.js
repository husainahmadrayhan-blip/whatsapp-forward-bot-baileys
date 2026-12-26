const http=require('http');
const fs=require('fs');
const path=require('path');
const {execFileSync}=require('child_process');

const PORT=10059;
let upstreamOrigin='';
let proxyServer=null,tunnelProcess=null,fallbackProcess=null,publicOrigin='',candidateOrigin='';
let starting=null,recoveryTimer=null,lastFailureAt=0;
const FAILURE_COOLDOWN_MS=Math.max(30000,Number(process.env.PUBLIC_REVIEW_TUNNEL_COOLDOWN_MS||60000));
const tokenRe=/^[A-Za-z0-9_-]{20,80}$/;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function safePublicRequest(req){
  const u=new URL(req.url,'http://127.0.0.1');
  if(req.method==='GET' && (u.pathname==='/'||u.pathname==='/index.html')) {
    // Full Parser is intentionally public on this Funnel. Review pages use the same app plus a token.
    const token=u.searchParams.get('review')||'';
    return !u.searchParams.has('review') || tokenRe.test(token);
  }
  if(req.method==='GET' && (u.pathname==='/full'||u.pathname==='/full/')) return true;
  if(req.method==='GET' && u.pathname.startsWith('/full/assets/')) return true;
  if(req.method==='GET' && (/^\/assets\//.test(u.pathname)||u.pathname==='/favicon.ico'||u.pathname==='/api/version'||u.pathname==='/api/health'||u.pathname==='/api/geo/districts'||u.pathname==='/api/geo/catalog'||u.pathname==='/api/geo/tree'||u.pathname==='/api/local-ai-config'||u.pathname==='/api/offices/names'||u.pathname==='/api/offices/custom')) return true;
  if(req.method==='GET' && /^\/api\/reviews\/[A-Za-z0-9_-]{20,80}(?:\/providers)?$/.test(u.pathname)) return true;
  if(req.method==='POST' && (u.pathname==='/api/parse'||/^\/api\/reviews\/[A-Za-z0-9_-]{20,80}\/(?:approve|parse)$/.test(u.pathname))) return true;
  return false;
}
async function verifyLocal(origin){try{const r=await fetch(origin+'/api/health',{cache:'no-store',signal:AbortSignal.timeout(1800)});return r.ok;}catch{return false;}}
async function verifyProxy(){try{const r=await fetch(`http://127.0.0.1:${PORT}/api/health?probe=${Date.now()}`,{cache:'no-store',signal:AbortSignal.timeout(1800)});return r.ok;}catch{return false;}}
async function verifyPublic(origin){try{const r=await fetch(origin+'/api/health?probe='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(5000)});return r.ok;}catch{return false;}}
function startProxy(){
  if(proxyServer)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    proxyServer=http.createServer(async(req,res)=>{
      try{
        const requestUrl=new URL(req.url,'http://127.0.0.1');
        const reviewPublic=safePublicRequest(req);
        // Public Funnel intentionally serves both Full Parser and token-based Review without HTTP Basic Auth.
        // Sensitive local key/config write endpoints remain blocked below.
        // No request on this proxy may issue WWW-Authenticate.
        const fullPath=requestUrl.pathname==='/full'||requestUrl.pathname==='/full/'||requestUrl.pathname.startsWith('/full/assets/');
        // Review UI polls private AI usage data in the full app; return an empty, non-sensitive payload here.
        if(req.method==='GET'&&requestUrl.pathname==='/api/ai-usage'){const empty=Buffer.from(JSON.stringify({today:'',daily:{},recent:[]}));res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':String(empty.length),'Cache-Control':'no-store'});return res.end(empty);}
        const publicReadApi=req.method==='GET'&&(/^\/api\/(?:version|health|geo\/districts|geo\/catalog|geo\/tree|local-ai-config|offices\/(?:names|custom))$/.test(requestUrl.pathname)||/^\/api\/reviews\/[A-Za-z0-9_-]{20,80}(?:\/providers)?$/.test(requestUrl.pathname));
        const publicReviewAction=req.method==='POST'&&/^\/api\/reviews\/[A-Za-z0-9_-]{20,80}\/(?:approve|parse)$/.test(requestUrl.pathname);
        const publicFullParse=req.method==='POST'&&requestUrl.pathname==='/api/parse';
        const sensitiveLocalApi=(/^\/api\/local-[^/]+$/.test(requestUrl.pathname)&&!(req.method==='GET'&&requestUrl.pathname==='/api/local-ai-config'))||requestUrl.pathname==='/api/ai-usage'||requestUrl.pathname==='/api/provider/test';
        const publicApi=publicReadApi||publicReviewAction||publicFullParse;
        const fullApi=requestUrl.pathname.startsWith('/api/')&&!publicApi;
        if(fullApi||sensitiveLocalApi||!reviewPublic){
          res.writeHead(403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
          return res.end(JSON.stringify({error:'এই API Public Funnel দিয়ে ব্যবহার করা যাবে না। Local PC থেকে ব্যবহার করুন।'}));
        }
        if(!upstreamOrigin)throw new Error('React Parser server এখনও নির্বাচন হয়নি');
        if(req.method==='GET' && (requestUrl.pathname==='/'||requestUrl.pathname==='/index.html'||requestUrl.pathname==='/full'||requestUrl.pathname==='/full/')){
          let html=fs.readFileSync(path.join(__dirname,'..','react-parser','dist','index.html'),'utf8');
          html=html.replace(/(src|href)=\"\/assets\//g,'$1=\"/full/assets/');
          const htmlBuffer=Buffer.from(html,'utf8');
          res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':String(htmlBuffer.length),'Cache-Control':'no-store'});return res.end(htmlBuffer);
        }
        const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks);
        const headers={};if(req.headers['content-type'])headers['Content-Type']=req.headers['content-type'];
        let upstreamPath=req.url;
        if(requestUrl.pathname.startsWith('/full/assets/'))upstreamPath=req.url.replace(/^\/full/,'');
        let targetUrl=upstreamOrigin+upstreamPath, targetBody=body;
        const parseMatch=requestUrl.pathname.match(/^\/api\/reviews\/([A-Za-z0-9_-]{20,80})\/parse$/);
        if(parseMatch && req.method==='POST'){
          const check=await fetch(upstreamOrigin+'/api/reviews/'+encodeURIComponent(parseMatch[1]),{cache:'no-store',signal:AbortSignal.timeout(8000)});
          const review=await check.json().catch(()=>({}));
          if(!check.ok||review.status!=='pending') {res.writeHead(409,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify({error:'এই Review লিংক আর সক্রিয় নেই।'}));}
          let input;try{input=JSON.parse(body.toString('utf8'));}catch{input={};}
          if(typeof input.raw!=='string'||!input.raw.trim()||!['gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','hybrid','rules'].includes(input.provider)) {res.writeHead(400,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify({error:'Format text এবং বৈধ API Provider নির্বাচন করুন।'}));}
          targetUrl=upstreamOrigin+'/api/parse';
          targetBody=Buffer.from(JSON.stringify({raw:input.raw,provider:input.provider==='rules'?'':input.provider,useLocalSavedKey:true,model:'',traceId:'review-'+Date.now().toString(36)}));
        }
        const upstream=await fetch(targetUrl,{method:req.method,headers,body:targetBody.length?targetBody:undefined,redirect:'manual',signal:AbortSignal.timeout(parseMatch?190000:30000)});
        const out=Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')||'application/octet-stream','Content-Length':String(out.length),'Cache-Control':upstream.headers.get('cache-control')||'no-store'});res.end(out);
      }catch(e){res.writeHead(502,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'Review proxy error: '+e.message}));}
    });
    proxyServer.once('error',reject);
    proxyServer.listen(PORT,'127.0.0.1',()=>{console.log(`[PUBLIC REVIEW] secure proxy: http://127.0.0.1:${PORT}`);resolve();});
  });
}

// Tailscale Funnel serves the Full Parser without Username/Password and token-based Review on the same HTTPS port.
// Sensitive local key/config write endpoints, AI usage and private admin APIs remain blocked.
// Public Full Parser parsing uses the Bot PC's saved provider keys; anyone with the URL can submit parse jobs.
const FUNNEL_PORT=Math.max(1,Math.min(65535,Number(process.env.TAILSCALE_REVIEW_HTTPS_PORT||10000)));
let tailscaleOrigin='';
function findTailscale(){
  const candidates=[];
  if(process.env.TAILSCALE_EXE)candidates.push(process.env.TAILSCALE_EXE);
  if(process.platform==='win32')candidates.push(path.join(process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe'));
  for(const candidate of candidates)if(candidate&&fs.existsSync(candidate))return candidate;
  try{return execFileSync(process.platform==='win32'?'where':'which',['tailscale'],{encoding:'utf8',windowsHide:true,timeout:5000}).split(/\r?\n/).find(Boolean)||'';}catch{return '';}
}
function runTailscale(exe,args){
  return execFileSync(exe,args,{encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
}
function getTailscaleStatus(exe){
  try{return JSON.parse(runTailscale(exe,['status','--json']));}
  catch(e){return null;}
}
async function waitForTailscaleReady(exe,timeoutMs=180000){
  // Windows may launch the Bot before the Tailscale service has initialized.
  if(process.platform==='win32'){
    try{execFileSync('sc.exe',['start','Tailscale'],{encoding:'utf8',windowsHide:true,timeout:10000,stdio:'ignore'});}catch{/* already running or service start is managed by Windows */}
  }
  const deadline=Date.now()+timeoutMs;
  let lastState='unknown';
  while(Date.now()<deadline){
    const state=getTailscaleStatus(exe);
    lastState=String(state?.BackendState||'unknown');
    if(state && lastState.toLowerCase()==='running' && state.Self?.DNSName)return state;
    await sleep(5000);
  }
  throw new Error('Tailscale service Ready হয়নি (BackendState='+lastState+'). Tailscale sign-in/connection পরীক্ষা করুন।');
}
function getTailscaleDnsName(exe){
  try{
    const state=getTailscaleStatus(exe);
    const dns=String(state?.Self?.DNSName||'').trim().replace(/\.$/,'');
    if(dns&&dns.includes('.'))return dns;
  }catch(e){console.warn('[TAILSCALE REVIEW] status --json:',e.message);}
  try{
    const text=runTailscale(exe,['status']);
    const m=text.match(/\b([a-z0-9-]+\.[a-z0-9.-]+\.ts\.net)\b/i);
    if(m)return m[1].replace(/\.$/,'');
  }catch(e){console.warn('[TAILSCALE REVIEW] status:',e.message);}
  return '';
}
async function startPublicReviewTunnel(localOrigin){
  if(localOrigin)upstreamOrigin=String(localOrigin).replace(/\/$/,'');
  if(!upstreamOrigin || !await verifyLocal(upstreamOrigin)){
    console.warn('[TAILSCALE REVIEW] Local React Parser is not healthy; Funnel was not started.');
    return '';
  }
  await startProxy();
  if(!await verifyProxy()){
    console.warn('[TAILSCALE REVIEW] Local secure proxy is not responding on 127.0.0.1:'+PORT);
    return '';
  }
  if(tailscaleOrigin)return tailscaleOrigin;
  if(starting)return starting;
  starting=(async()=>{
    const exe=findTailscale();
    if(!exe){console.warn('[TAILSCALE REVIEW] tailscale.exe not found. Install/sign in to Tailscale, then run CONNECT-TAILSCALE-REVIEW.ps1.');return '';}
    try{
      // Wait for the Windows Tailscale daemon to leave NoState before configuring Funnel.
      await waitForTailscaleReady(exe,180000);
      // Funnel exposes only the Review Proxy on 10059. Retry transient daemon startup errors.
      let output='';
      let funnelError=null;
      for(let attempt=1;attempt<=6;attempt++){
        try{
          output=runTailscale(exe,['funnel','--bg','--https='+FUNNEL_PORT,`http://127.0.0.1:${PORT}`]);
          funnelError=null;
          break;
        }catch(error){
          funnelError=error;
          console.warn(`[TAILSCALE REVIEW] Funnel attempt ${attempt}/6 failed:`,error.message);
          if(attempt<6){await sleep(10000);await waitForTailscaleReady(exe,30000);}
        }
      }
      if(funnelError)throw funnelError;
      if(output.trim())console.log('[TAILSCALE REVIEW]',output.trim());
      const dns=getTailscaleDnsName(exe);
      if(!dns){console.warn('[TAILSCALE REVIEW] Funnel command succeeded but Tailscale DNS name was not found. Run: tailscale status --json');return '';}
      tailscaleOrigin=`https://${dns}:${FUNNEL_PORT}`;
      console.log('[TAILSCALE REVIEW] Secure Review URL ready: '+tailscaleOrigin);
      console.log('[TAILSCALE REVIEW] Public Review: '+tailscaleOrigin+'/?review=TOKEN');
      console.log('[TAILSCALE REVIEW] Review links remain: '+tailscaleOrigin+'/?review=TOKEN');
      return tailscaleOrigin;
    }catch(e){
      console.warn('[TAILSCALE REVIEW] Funnel setup failed:',e.message);
      console.warn('[TAILSCALE REVIEW] PowerShell: .\\CONNECT-TAILSCALE-REVIEW.ps1');
      return '';
    }
  })();
  try{return await starting;}finally{starting=null;}
}
function getPublicOrigin(){return tailscaleOrigin;}
module.exports={startPublicReviewTunnel,getPublicOrigin};

module.exports.isSafeMReviewSubmitPath=function(pathname){ return /^\/api\/reviews\/[A-Za-z0-9_-]{20,80}\/(?:approve|parse|m-submit)$/.test(String(pathname||'')); };
