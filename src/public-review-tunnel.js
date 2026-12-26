const http=require('http');
const fs=require('fs');
const path=require('path');
const {spawn,execFileSync}=require('child_process');

const PORT=Number(process.env.PUBLIC_REVIEW_PROXY_PORT||10059);
let upstreamOrigin='';
let proxyServer=null,tunnelProcess=null,fallbackProcess=null,publicOrigin='',candidateOrigin='';
let starting=null,recoveryTimer=null,lastFailureAt=0;
const FAILURE_COOLDOWN_MS=Math.max(30000,Number(process.env.PUBLIC_REVIEW_TUNNEL_COOLDOWN_MS||60000));
const tokenRe=/^[A-Za-z0-9_-]{20,80}$/;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function safePublicRequest(req){
  const u=new URL(req.url,'http://127.0.0.1');
  if(req.method==='GET' && (u.pathname==='/'||u.pathname==='/index.html')) return tokenRe.test(u.searchParams.get('review')||'');
  if(req.method==='GET' && (/^\/assets\//.test(u.pathname)||u.pathname==='/favicon.ico'||u.pathname==='/api/version'||u.pathname==='/api/health'||u.pathname==='/api/geo/districts'||u.pathname==='/api/geo/tree'||u.pathname==='/api/local-ai-config')) return true;
  if(req.method==='GET' && /^\/api\/reviews\/[A-Za-z0-9_-]{20,80}$/.test(u.pathname)) return true;
  if(req.method==='GET' && /^\/m\/review\/[A-Za-z0-9_-]{6,12}$/.test(u.pathname)) return true;
  if(req.method==='GET' && /^\/api\/m-review\/[A-Za-z0-9_-]{6,12}$/.test(u.pathname)) return true;
  if(req.method==='POST' && /^\/api\/m-review\/[A-Za-z0-9_-]{6,12}\/(?:update|submit)$/.test(u.pathname)) return true;
  if(req.method==='POST' && /^\/api\/reviews\/[A-Za-z0-9_-]{20,80}\/(?:approve|parse)$/.test(u.pathname)) return true;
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
        if(!safePublicRequest(req)){res.writeHead(403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify({error:'এই public link অনুমোদিত নয়।'}));}
        if(!upstreamOrigin)throw new Error('React review server এখনও নির্বাচন হয়নি');
        const requestUrl=new URL(req.url,'http://127.0.0.1');
        if(req.method==='GET' && (requestUrl.pathname==='/'||requestUrl.pathname==='/index.html')){
          const html=fs.readFileSync(path.join(__dirname,'..','react-parser','dist','index.html'));
          res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':String(html.length),'Cache-Control':'no-store'});return res.end(html);
        }
        const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks);
        const headers={};if(req.headers['content-type'])headers['Content-Type']=req.headers['content-type'];
        const isMReview=requestUrl.pathname.startsWith('/m/review/')||requestUrl.pathname.startsWith('/api/m-review/');
        const makeOrigin=String(process.env.MAKE_SERVER_URL||'http://127.0.0.1:'+String(process.env.MAKE_SERVER_PORT||3000)).replace(/\/+$/,'');
        let targetUrl=(isMReview?makeOrigin:upstreamOrigin)+req.url, targetBody=body;
        const parseMatch=requestUrl.pathname.match(/^\/api\/reviews\/([A-Za-z0-9_-]{20,80})\/parse$/);
        if(parseMatch && req.method==='POST'){
          const check=await fetch(upstreamOrigin+'/api/reviews/'+encodeURIComponent(parseMatch[1]),{cache:'no-store',signal:AbortSignal.timeout(8000)});
          const review=await check.json().catch(()=>({}));
          if(!check.ok||review.status!=='pending') {res.writeHead(409,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify({error:'এই Review লিংক আর সক্রিয় নেই।'}));}
          let input;try{input=JSON.parse(body.toString('utf8'));}catch{input={};}
          if(typeof input.raw!=='string'||!input.raw.trim()||!['gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','rules'].includes(input.provider)) {res.writeHead(400,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify({error:'Format text এবং বৈধ API Provider নির্বাচন করুন।'}));}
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
function findCloudflared(){
  const root=path.join(__dirname,'..'),bundled=path.join(root,'tools',process.platform==='win32'?'cloudflared.exe':'cloudflared');
  if(fs.existsSync(bundled))return bundled;
  try{return execFileSync(process.platform==='win32'?'where':'which',['cloudflared'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/).find(Boolean)||'';}catch{return '';}
}
function downloadCloudflared(){
  if(process.platform!=='win32')return '';
  const root=path.join(__dirname,'..'),dir=path.join(root,'tools'),dest=path.join(dir,'cloudflared.exe');fs.mkdirSync(dir,{recursive:true});if(fs.existsSync(dest))return dest;
  console.log('[PUBLIC REVIEW] cloudflared পাওয়া যায়নি; official binary download হচ্ছে (শুধু প্রথমবার)...');
  const ps=`$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile '${dest.replace(/'/g,"''")}'`;
  try{execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',ps],{stdio:'inherit',windowsHide:true,timeout:180000});return fs.existsSync(dest)?dest:'';}catch(e){console.warn('[PUBLIC REVIEW] cloudflared download failed:',e.message);return '';}
}
function stopTunnel(){if(tunnelProcess){try{tunnelProcess.kill();}catch(_){} tunnelProcess=null;}if(fallbackProcess){try{fallbackProcess.kill();}catch(_){} fallbackProcess=null;}publicOrigin='';candidateOrigin='';}
async function launchTunnel(exe){
  stopTunnel();let candidate='';
  const child=spawn(exe,['tunnel','--url',`http://127.0.0.1:${PORT}`,'--no-autoupdate'],{windowsHide:true,stdio:['ignore','pipe','pipe']});tunnelProcess=child;
  const inspect=d=>{const s=String(d),m=s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);if(m&&!candidate){candidate=m[0];candidateOrigin=candidate;console.log('[PUBLIC REVIEW] candidate: '+candidate);}};
  child.stdout.on('data',d=>{inspect(d);process.stdout.write('[TUNNEL] '+d)});child.stderr.on('data',d=>{inspect(d);process.stderr.write('[TUNNEL] '+d)});
  child.on('exit',()=>{if(tunnelProcess===child){tunnelProcess=null;lastFailureAt=Date.now();if(publicOrigin)console.warn('[PUBLIC REVIEW] tunnel বন্ধ হয়েছে');publicOrigin='';scheduleRecovery();}});
  for(let i=0;i<24&&!candidate&&child.exitCode===null;i++)await sleep(250); // max 6s
  return candidate;
}

function findSsh(){
  try{return execFileSync(process.platform==='win32'?'where':'which',['ssh'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/).find(Boolean)||'';}catch{return '';}
}
async function launchLocalhostRun(){
  const ssh=findSsh(); if(!ssh)return '';
  if(fallbackProcess && fallbackProcess.exitCode===null && !fallbackProcess.killed && publicOrigin)return publicOrigin;
  let candidate='';
  console.log('[PUBLIC REVIEW] Cloudflare unavailable; localhost.run fallback starting...');
  const child=spawn(ssh,['-o','StrictHostKeyChecking=no','-o','ServerAliveInterval=30','-o','ExitOnForwardFailure=yes','-R',`80:127.0.0.1:${PORT}`,'nokey@localhost.run'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  fallbackProcess=child;
  // localhost.run prints service/admin links before the actual ephemeral tunnel.
  // Only accept the unique *.lhr.life URL from the "tunneled with tls termination" line.
  // Keep a rolling buffer because stdout/stderr chunks can split that line mid-URL.
  let inspectBuffer='';
  const inspect=d=>{
    inspectBuffer=(inspectBuffer+String(d)).slice(-8192);
    const lines=inspectBuffer.split(/\r?\n/);
    inspectBuffer=lines.pop()||'';
    for(const line of lines){
      if(!/tunneled with tls termination/i.test(line))continue;
      const m=line.match(/https:\/\/[a-z0-9-]+\.lhr\.life(?:\/[^\s]*)?/i);
      if(m&&!candidate){
        candidate=m[0].replace(/[),.;]+$/,'').replace(/\/$/,'');
        candidateOrigin=candidate;
        console.log('[PUBLIC REVIEW] FALLBACK candidate: '+candidate);
      }
    }
  };
  child.stdout.on('data',d=>{inspect(d);process.stdout.write('[FALLBACK TUNNEL] '+d)});
  child.stderr.on('data',d=>{inspect(d);process.stderr.write('[FALLBACK TUNNEL] '+d)});
  child.on('exit',()=>{if(fallbackProcess===child){fallbackProcess=null;if(publicOrigin===candidate)publicOrigin='';}});
  for(let i=0;i<40&&!candidate&&child.exitCode===null;i++)await sleep(250);
  if(candidate && child.exitCode===null){publicOrigin=candidate;console.log('[PUBLIC REVIEW] FALLBACK HTTPS ready: '+candidate);return candidate;}
  try{child.kill();}catch(_){} if(fallbackProcess===child)fallbackProcess=null; return '';
}

function childAlive(){return !!(tunnelProcess && tunnelProcess.exitCode===null && !tunnelProcess.killed);}
async function establishTunnel(){
  if(starting)return starting;
  if(lastFailureAt && Date.now()-lastFailureAt < FAILURE_COOLDOWN_MS){
    const remain=Math.ceil((FAILURE_COOLDOWN_MS-(Date.now()-lastFailureAt))/1000);
    console.warn(`[PUBLIC REVIEW] Cloudflare cooldown active (${remain}s); duplicate tunnel spawn skipped`);
    scheduleRecovery();
    return '';
  }
  starting=(async()=>{
    if(!upstreamOrigin||!await verifyLocal(upstreamOrigin))return '';
    await startProxy();if(!await verifyProxy())return '';
    if(publicOrigin&&(childAlive()||(fallbackProcess&&fallbackProcess.exitCode===null&&!fallbackProcess.killed))){if(await verifyPublic(publicOrigin))return publicOrigin;console.warn('[PUBLIC REVIEW] existing URL health failed; restarting tunnel');stopTunnel();}
    const exe=findCloudflared()||downloadCloudflared();if(!exe)return '';
    for(let attempt=1;attempt<=1;attempt++){
      console.log(`[PUBLIC REVIEW] tunnel attempt ${attempt}/1 -> ${upstreamOrigin}`);
      const candidate=await launchTunnel(exe);
      if(candidate){
        // Quick Tunnels can be externally reachable even when this same Windows PC
        // cannot immediately fetch its own trycloudflare URL. Keep one tunnel alive
        // and publish its URL after a short propagation grace period; verification is
        // best-effort and must not destroy a valid candidate or create duplicate tunnels.
        for(let check=0;check<4;check++){
          if(await verifyPublic(candidate)){
            publicOrigin=candidate;
            console.log('[PUBLIC REVIEW] VERIFIED HTTPS ready: '+publicOrigin);
            return publicOrigin;
          }
          await sleep(check<2?400:700);
        }
        if(childAlive()){
          // Quick Tunnel DNS can be unreachable from the same Windows PC for a while
          // even though the public URL already works externally. Keep and return the
          // live candidate instead of silently dropping the Review URL.
          publicOrigin=candidate;
          console.warn('[PUBLIC REVIEW] local health verification delayed; live HTTPS candidate will be used: '+candidate);
          return publicOrigin;
        }
      }
      // Cloudflare Quick Tunnel can rate-limit account-less requests (1015/429).
      // Do not leave Review URL unavailable: fall back to Windows built-in OpenSSH + localhost.run.
      if(tunnelProcess){try{tunnelProcess.kill();}catch(_){} tunnelProcess=null;}
      await sleep(350);
    }
    const fallback=await launchLocalhostRun();
    if(fallback)return fallback;
    return '';
  })();
  try{return await starting;}finally{starting=null;}
}
function scheduleRecovery(){
  if(recoveryTimer)return;
  const wait=Math.max(1000,FAILURE_COOLDOWN_MS-(Date.now()-lastFailureAt)); recoveryTimer=setTimeout(()=>{recoveryTimer=null;establishTunnel().catch(e=>console.warn('[PUBLIC REVIEW] background recovery:',e.message));},wait);
  recoveryTimer.unref?.();
}
async function startPublicReviewTunnel(localOrigin,options={}){
  if(localOrigin)upstreamOrigin=String(localOrigin).replace(/\/$/,'');
  if(!upstreamOrigin||!await verifyLocal(upstreamOrigin)){console.warn('[PUBLIC REVIEW] React server healthy নয়');return '';}
  await startProxy();if(!await verifyProxy())return '';
  if(publicOrigin&&(childAlive()||(fallbackProcess&&fallbackProcess.exitCode===null&&!fallbackProcess.killed))){if(await verifyPublic(publicOrigin))return publicOrigin;console.warn('[PUBLIC REVIEW] existing URL health failed; restarting tunnel');stopTunnel();}
  if(lastFailureAt && Date.now()-lastFailureAt < FAILURE_COOLDOWN_MS){
    const remain=Math.ceil((FAILURE_COOLDOWN_MS-(Date.now()-lastFailureAt))/1000);
    console.warn(`[PUBLIC REVIEW] cooldown ${remain}s; existing recovery process will retry, new spawn blocked`);
    scheduleRecovery();
    return '';
  }
  const maxWaitMs=Math.max(0,Number(options.maxWaitMs??3500));
  const work=establishTunnel();
  if(!maxWaitMs)return work;
  const quick=await Promise.race([work,sleep(maxWaitMs).then(()=>'')]);
  if(!quick){console.warn(`[PUBLIC REVIEW] ${maxWaitMs}ms foreground budget শেষ; recovery background-এ চলবে`);scheduleRecovery();}
  return quick;
}
function getPublicOrigin(){return publicOrigin;}
module.exports={startPublicReviewTunnel,getPublicOrigin};
