const presets = require('./react-office-presets.json');
const CUSTOM_OFFICES_FILE = pathSafeCustomOfficeFile();
function pathSafeCustomOfficeFile(){ return require('path').join(__dirname,'react-custom-offices.json'); }
function customOffices(){
  try {
    const rows=JSON.parse(require('fs').readFileSync(CUSTOM_OFFICES_FILE,'utf8'));
    return Array.isArray(rows)?rows.filter(x=>x&&typeof x.name==='string'&&x.address&&typeof x.address==='object'):[];
  } catch (_) { return []; }
}
function officeNameOverrides(){
  try { const rows=JSON.parse(fs.readFileSync(path.join(__dirname,'react-office-name-overrides.json'),'utf8')); return rows&&typeof rows==='object'&&!Array.isArray(rows)?rows:{}; }
  catch (_) { return {}; }
}
function allOffices(){
  const names=officeNameOverrides();
  return [...presets,...customOffices()].map(item=>({...item,name:String(names[item.id]||item.name)}));
}
const http = require('http');
const net = require('net');
const https = require('https');
const {execFileSync, spawn, spawnSync} = require('child_process');
const path = require('path');
const fs = require('fs');
const publicReviewTunnel = require('./public-review-tunnel');

const digits = value => String(value).replace(/[০-৯]/g, c => String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
const tidy = value => digits(String(value || '')).toLowerCase()
  .normalize('NFKC')
  .replace(/উওর/g, 'উত্তর')
  .replace(/উত্তোর/g, 'উত্তর')
  .replace(/উত্?তর/g, 'উত্তর')
  .replace(/[\s‐‑–—-]+/g, '')
  .replace(/মুহাম্মদপুর/g, 'মোহাম্মদপুর')
  .replace(/^(?:জুন|জোন|জোন্|zone|zon|june|jun|অঞ্চল)/, 'zone');

function findOffice(name) {
  const key = tidy(name);
  const offices = allOffices();
  const exact = offices.filter(item => tidy(item.name) === key || tidy(item.id) === key);
  if (exact.length === 1) return exact[0];
  const zone = key.match(/^(?:zone|june?)0*(\d{1,2})$/i);
  if (!zone) throw new Error('অফিস পাওয়া যায়নি: ' + name);
  const matches = offices.filter(item => {
    const area = digits(item.address?.area || item.name);
    const match = area.match(/(?:অঞ্চল|zone|zon)\s*[-–]?\s*0*(\d+)/i);
    return match && Number(match[1]) === Number(zone[1]);
  });
  if (matches.length !== 1) throw new Error(matches.length ? 'একই নম্বরের একাধিক অফিস আছে; পূর্ণ অফিসের নাম লিখুন: ' + matches.map(x=>x.name).join(', ') : 'অফিস পাওয়া যায়নি: ' + name);
  return matches[0];
}

function parseCommand(text) {
  // A double-leading slash is an explicit request to skip certificate/testimonial
  // generation while keeping the normal V153 application command semantics.
  // Accept //আবেদন ... and //9/... shortcuts after normalization by the caller.
  const rawCommand = String(text || '').trim();
  const suppressCertificate = /^\/\//.test(rawCommand);
  const normalizedCommand = suppressCertificate ? rawCommand.slice(1) : rawCommand;
  const match = normalizedCommand.match(/^\/?\s*(?:আবেদন|abedon)\s+(.+)$/i);
  if (!match) return null;
  const pieces = match[1].split('/').map(x => x.trim()).filter((x,i)=>i===0 || x !== '');
  let officeName = pieces.shift();
  // Office names themselves may contain '/'. Only consume the next piece when
  // it forms a real preset office name. Address mode (/3) and name modifiers
  // are parsed independently afterwards.
  while (pieces.length && !/^0*3$/.test(digits(pieces[0]))) {
    const candidate = officeName + ' / ' + pieces[0];
    if (!allOffices().some(x => tidy(x.name) === tidy(candidate))) break;
    officeName = candidate; pieces.shift();
  }
  const office = findOffice(officeName);
  let all = false;
  if (/^0*3$/.test(digits(pieces[0] || ''))) { all = true; pieces.shift(); }

  const modifierText = pieces.join('/').trim().replace(/\s+/g, ' ');
  let nameModifier = null;
  if (modifierText) {
    let m;
    if ((m = modifierText.match(/^['’]\s*([FM])$/i))) {
      nameModifier = { kind:'apostrophe', target:m[1].toUpperCase() };
    } else if ((m = modifierText.match(/^হাইড\s*([FM])$/i))) {
      nameModifier = { kind:'hidden', target:m[1].toUpperCase() };
    } else if (/^হাইড$/i.test(modifierText)) {
      // No F/M means the applicant's own name.
      nameModifier = { kind:'hidden', target:'P' };
    } else if (/^['’]$/.test(modifierText)) {
      // Preserve the old single-mark behaviour for existing commands.
      nameModifier = { kind:'legacy-apostrophe', target:'AUTO' };
    } else {
      throw new Error("নাম modifier বুঝা যায়নি। ব্যবহার করুন: /'F, /'M, /হাইড F, /হাইড M অথবা /হাইড");
    }
  }
  return { office, mode: all ? 'all' : 'permanentPresent', nameModifier, suppressCertificate };
}

const HIDDEN_BN = '\u3164\u3164'; // exact ㅤㅤ requested by user
const HIDDEN_EN = '\u00AD'; // exact Soft Hyphen U+00AD; F/M are selectors only

function stripCommandSelectorLeak(value, modifier) {
  // F/M are selectors in the command only. If an earlier parser accidentally
  // carried that selector into the selected parent's name, remove ONLY that
  // command-tail token before applying the requested suffix.
  let text = String(value ?? '');
  if (!modifier || !['F','M'].includes(modifier.target)) return text;
  const selector = modifier.target;
  // Examples removed at the very end only: " F", "' F", "’F".
  // We do not remove an F/M that is part of a normal word/name.
  const re = new RegExp("(?:\\s*['’]\\s*)?\\s+" + selector + "\\s*$", 'i');
  return text.replace(re, '');
}

function appendExactNameSuffix(next, role, suffixBn, suffixEn, modifier=null) {
  const append = (field, suffix) => {
    const value = next?.[role]?.[field];
    if (typeof value !== 'string' || !value.trim() || !suffix) return;
    const clean = stripCommandSelectorLeak(value, modifier);
    // For apostrophe mode, normalize a leaked trailing selector/apostrophe so
    // the final result is exactly ORIGINAL_NAME + apostrophe, never + F/M.
    const base = modifier?.kind === 'apostrophe' ? clean.replace(/\s*['’]\s*$/, '') : clean;
    next[role][field] = base.endsWith(suffix) ? base : base + suffix;
  };
  if (role === 'person') {
    const bnField = next.person?.lastNameBn?.trim() ? 'lastNameBn' : 'firstNameBn';
    const enField = next.person?.lastNameEn?.trim() ? 'lastNameEn' : 'firstNameEn';
    append(bnField, suffixBn); append(enField, suffixEn);
  } else {
    append('nameBn', suffixBn); append('nameEn', suffixEn);
  }
}

function assertSelectorNotAppended(before, after, modifier) {
  if (!modifier || !['F','M'].includes(modifier.target)) return after;
  const role = modifier.target === 'F' ? 'father' : 'mother';
  for (const field of ['nameBn','nameEn']) {
    const value = String(after?.[role]?.[field] || '');
    if (!value) continue;
    // Final hard guard: selector F/M may never remain as a standalone tail.
    after[role][field] = value.replace(new RegExp('\\s+' + modifier.target + '\\s*$', 'i'), '');
  }
  return after;
}

function applyNameModifier(data, modifier) {
  if (!modifier) return data;
  const next = structuredClone(data);
  if (modifier.kind === 'apostrophe') {
    appendExactNameSuffix(next, modifier.target === 'F' ? 'father' : 'mother', "'", "'", modifier);
    return assertSelectorNotAppended(data, next, modifier);
  }
  if (modifier.kind === 'hidden') {
    if (modifier.target === 'P') {
      const dobSource = next?.person?.birthDate ?? next?.birthDate ?? next?.dateOfBirth ?? '';
      const yearMatch = digits(String(dobSource)).match(/(?:19|20)\d{2}/);
      const year = yearMatch ? Number(yearMatch[0]) : 0;
      if (year >= 2013) appendExactNameSuffix(next, 'person', HIDDEN_BN, '\u00AD');
      return next;
    }
    const role = modifier.target === 'F' ? 'father' : 'mother';
    appendExactNameSuffix(next, role, HIDDEN_BN, HIDDEN_EN, modifier);
    return assertSelectorNotAppended(data, next, modifier);
  }
  if (modifier.kind === 'legacy-apostrophe') {
    const dobSource = next?.person?.birthDate ?? next?.birthDate ?? next?.dateOfBirth ?? '';
    const yearMatch = digits(String(dobSource)).match(/(?:19|20)\d{2}/);
    const year = yearMatch ? Number(yearMatch[0]) : 0;
    if (!year) return next;
    appendExactNameSuffix(next, year <= 2012 ? 'father' : 'person', "'", "'");
  }
  return next;
}

function normalizeReactData(data) {
  const next=structuredClone(data);
  // Character/script cleanup is intentionally limited to the three address text fields.
  // Person/father/mother names come from the parser/Gemini and must remain byte-for-byte
  // intact apart from the existing Bangla colon normalization below. In particular U+00AD
  // and the configured hidden-name suffixes must never be stripped from name fields.
  const english=value=>String(value).normalize('NFKD').replace(/[’‘]/g,"'").replace(/[–—−]/g,'-').replace(/[^\x20-\x7E]/g,'').trim();
  const ADDRESS_EN_CLEAN_FIELDS=new Set(['postOfficeEn','villageEn','houseRoadEn']);
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    for(const [key,value] of Object.entries(node)){
      if(typeof value==='string'){
        if(ADDRESS_EN_CLEAN_FIELDS.has(key))node[key]=english(value);
        else if(/^(?:firstNameBn|lastNameBn|nameBn)$/.test(key))node[key]=value.replace(/([\u0980-\u09ff])[ \t]*[:：]/g,'$1ঃ');
      }else visit(value);
    }
  };
  visit(next);return next;
}

function withOffice(data, command, candidate) {
  const next = applyNameModifier(normalizeReactData(data), command.nameModifier);
  const legacy = command.office.address || {};
  const birthPlace = command.office.birthPlace || command.office.permanentAddress || legacy;
  const permanentAddress = command.office.permanentAddress || legacy;
  const presentAddress = command.office.presentAddress || command.office.permanentAddress || legacy;
  next.permanentAddress = structuredClone(permanentAddress);
  next.presentAddress = structuredClone(presentAddress);
  if (command.mode === 'all') next.birthPlace = structuredClone(birthPlace);
  else if (candidate) next.birthPlace = structuredClone(candidate.address);

  // FINAL hidden-name guard: U+00AD is intentionally non-ASCII and must survive
  // every English-name sanitizer. Re-assert it immediately before this JSON leaves
  // the React application layer. F/M remain selectors only and are never appended.
  const mod = command?.nameModifier;
  if (mod?.kind === 'hidden') {
    let role = null;
    if (mod.target === 'F') role = 'father';
    else if (mod.target === 'M') role = 'mother';
    else if (mod.target === 'P') {
      const dobSource = next?.person?.birthDate ?? next?.birthDate ?? next?.dateOfBirth ?? '';
      const yearMatch = digits(String(dobSource)).match(/(?:19|20)\d{2}/);
      if (yearMatch && Number(yearMatch[0]) >= 2013) role = 'person';
    }
    if (role === 'person') {
      const enField = next.person?.lastNameEn?.trim() ? 'lastNameEn' : 'firstNameEn';
      if (next.person?.[enField]) next.person[enField] = String(next.person[enField]).replace(/\u00AD+$/u, '') + HIDDEN_EN;
    } else if (role && next?.[role]?.nameEn) {
      next[role].nameEn = String(next[role].nameEn).replace(/\u00AD+$/u, '') + HIDDEN_EN;
    }
  }
  // Office/candidate addresses are assigned after the first normalization pass, so run the
  // field-scoped normalizer once more. It cleans only Post Office/Village/House-Road EN
  // address fields; name EN fields (including U+00AD) are intentionally untouched.
  return normalizeReactData(next);
}

let discoveredOrigin = '';
let embeddedParserProcess = null;
// Public Review URLs are intentionally restricted to review-page/API routes.
// Never reuse an ephemeral public tunnel as the Bot's private parser/verification
// API origin. Doing so sends /api/parse and review actions through the public
// review allow-list, which correctly answers 403.
function isPublicReviewTunnelOrigin(origin) {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === 'trycloudflare.com' || host.endsWith('.trycloudflare.com') ||
      host === 'lhr.life' || host.endsWith('.lhr.life') ||
      host === 'localhost.run' || host.endsWith('.localhost.run');
  } catch (_) { return false; }
}

function configuredOrigin() {
  const raw = String(process.env.REACT_PARSER_URL || '').trim();
  if (!raw) return '';
  const url = new URL(raw);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || (url.protocol==='http:' && !['localhost','127.0.0.1'].includes(url.hostname)))
    throw new Error('REACT_PARSER_URL অবশ্যই HTTPS অথবা নিজের localhost হতে হবে');
  return url.origin;
}

function listeningPorts() {
  const ports = new Set([10058,10000,10001,3000,3001,4173,5173,8000,8080,8787,8788,8790,8791]);
  try {
    const cmd = process.platform === 'win32' ? ['-ano','-p','tcp'] : ['-ltn'];
    const out = process.platform === 'win32'
      ? execFileSync('netstat',cmd,{encoding:'utf8',windowsHide:true,timeout:5000})
      : execFileSync('sh',['-lc','ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null'],{encoding:'utf8',timeout:5000});
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]|\*):([0-9]{2,5})\b/);
      if (m) ports.add(Number(m[1]));
    }
  } catch (_) {}
  return [...ports].filter(p=>p>0&&p<65536);
}

function parserInstallationId(){
  const root=fs.realpathSync(path.join(__dirname,'..','react-parser'));
  return require('crypto').createHash('sha256').update(process.platform==='win32'?root.toLowerCase():root).digest('hex');
}

async function probe(origin) {
  if (isPublicReviewTunnelOrigin(origin)) return false;
  try {
    const res=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1800)});
    if(!res.ok) return false;
    const j=await res.json().catch(()=>null);
    const compatible=!!(j && j.ok === true && String(j.version||'').trim() && j.installationId === parserInstallationId());
    if (compatible && String(j.version) !== EMBEDDED_PARSER_VERSION) {
      console.log('[REACT] Compatible parser version detected; keeping Bot version '+EMBEDDED_PARSER_VERSION+' and reusing server '+j.version+' at '+origin);
    }
    return compatible;
  } catch (_) { return false; }
}

function freeLocalPort(preferred=10058){
  return new Promise((resolve,reject)=>{
    const first=net.createServer(); first.unref();
    first.on('error',()=>{
      const fallback=net.createServer(); fallback.unref(); fallback.on('error',reject);
      fallback.listen(0,'127.0.0.1',()=>{const port=fallback.address().port;fallback.close(()=>resolve(port));});
    });
    first.listen(preferred,'127.0.0.1',()=>first.close(()=>resolve(preferred)));
  });
}

const EMBEDDED_PARSER_VERSION='v337-ai-usage-geo-ward-20261016';

let parserBrowserOpened=false;
function openParserBrowser(origin){
  if(parserBrowserOpened)return; parserBrowserOpened=true;
  const url=origin+'/index.html?v=337';
  try{
    if(process.platform==='win32')spawn('cmd',['/c','start','',''+url],{detached:true,stdio:'ignore',windowsHide:true}).unref();
    else if(process.platform==='darwin')spawn('open',[url],{detached:true,stdio:'ignore'}).unref();
    else spawn('xdg-open',[url],{detached:true,stdio:'ignore'}).unref();
    console.log('[REACT] Browser opened: '+url);
  }catch(e){console.warn('[REACT] Browser auto-open failed: '+e.message);}
}

async function startEmbeddedParser() {
  const root=path.join(__dirname,'..','react-parser');
  const server=path.join(root,'server.py');
  if (discoveredOrigin && isPublicReviewTunnelOrigin(discoveredOrigin)) {
    console.warn('[REACT] Public Review tunnel is not a private parser API; clearing stale origin:', discoveredOrigin);
    discoveredOrigin='';
  }
  if(!fs.existsSync(server)) throw new Error('Embedded React parser server.py পাওয়া যায়নি');
  if(discoveredOrigin && await probe(discoveredOrigin)){openParserBrowser(discoveredOrigin);return discoveredOrigin;}
  const preferred='http://127.0.0.1:10058';
  if(await probe(preferred)){discoveredOrigin=preferred;openParserBrowser(preferred);return preferred;}
  // Reuse any already-running compatible local parser before spawning another
  // embedded Python process. Version labels may differ across safe parser updates;
  // installationId binds the server to this exact project installation.
  for (const candidatePort of listeningPorts()) {
    if (candidatePort === 10058) continue;
    const candidate='http://127.0.0.1:'+candidatePort;
    if (await probe(candidate)) {
      discoveredOrigin=candidate;
      console.log('[REACT] Reusing compatible local parser without changing Bot version: '+candidate);
      openParserBrowser(candidate);
      return candidate;
    }
  }
  const port=await freeLocalPort(10058);
  const origin='http://127.0.0.1:'+port;
  if(!embeddedParserProcess || embeddedParserProcess.exitCode!==null){
    let python='python3', pythonArgs=[server];
    if(process.platform==='win32'){
      // Match RUN-LOCAL-WINDOWS.bat: prefer the Windows Python launcher, then python.exe.
      const py=spawnSync('py',['-3','--version'],{windowsHide:true,stdio:'ignore'});
      if(!py.error && py.status===0){ python='py'; pythonArgs=['-3',server]; }
      else {
        const pe=spawnSync('python',['--version'],{windowsHide:true,stdio:'ignore'});
        if(pe.error || pe.status!==0) throw new Error('Python 3 পাওয়া যায়নি। আগে INSTALL-REACT-FAST.bat চালান।');
        python='python'; pythonArgs=[server];
      }
    }
    console.log('[REACT] Starting with '+python+' '+pythonArgs.slice(0,-1).join(' ')+' on '+origin);
    embeddedParserProcess=spawn(python,pythonArgs,{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),NO_BROWSER:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'},windowsHide:true,stdio:['ignore','pipe','pipe']});
    embeddedParserProcess.stdout.on('data',d=>process.stdout.write('[REACT] '+d));
    embeddedParserProcess.stderr.on('data',d=>process.stderr.write('[REACT LOG] '+d));
    embeddedParserProcess.on('error',e=>console.error('[REACT START ERROR]',e.message));
  }
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,250));if(await probe(origin)){discoveredOrigin=origin;openParserBrowser(origin);console.log('[REACT] Verified parser endpoint: '+origin);return origin;}}
  throw new Error('Embedded React parser চালু হয়নি। Python/port পরীক্ষা করুন।');
}

async function localOrigin() {
  try{return await startEmbeddedParser();}catch(embeddedError){
  if (discoveredOrigin && await probe(discoveredOrigin)) return discoveredOrigin;
  const configured = configuredOrigin();
  // Render/remote URLs are deliberately ignored unless explicitly enabled.
  if (configured && (configured.startsWith('http://127.0.0.1') || configured.startsWith('http://localhost'))) {
    if (await probe(configured)) { discoveredOrigin=configured; return configured; }
  }
  if (String(process.env.USE_REMOTE_REACT || '').toLowerCase()==='1' && configured) {
    if (isPublicReviewTunnelOrigin(configured)) {
      throw new Error('Public Review Tunnel URL-কে Bot Parser API হিসেবে ব্যবহার করা যাবে না। Local React Parser চালু করুন; Review URL শুধু তথ্য Review-এর জন্য।');
    }
    discoveredOrigin=configured; return configured;
  }
  for (const port of listeningPorts()) {
    const origin='http://127.0.0.1:'+port;
    if (await probe(origin)) { discoveredOrigin=origin; return origin; }
  }
  throw new Error('Embedded React parser পাওয়া যায়নি: '+embeddedError.message);
  }
}

async function loginAndCookie(origin) {
  // Local V=58 parser now permits its local Bot parser endpoint from loopback.
  // Do not guess or submit React account credentials.
  return '';
}

async function getLocalGeminiKey(origin) {
  try {
    const res=await fetch(origin+'/api/local-gemini-key',{signal:AbortSignal.timeout(5000)});
    if(!res.ok) return '';
    const j=await res.json();
    // The server intentionally never returns the key itself. The Bot asks the
    // parser to use its locally stored key through the dedicated parse endpoint.
    return j.configured ? '__LOCAL_SAVED_KEY__' : '';
  } catch (_) { return ''; }
}

// FORMAT FLOW RULES 4–8:
// Resolve and health-check the local parser, let ai_provider_gateway choose the live
// configured provider/fallback order, POST the original raw format to /api/parse,
// validate the returned personal fields, then return the result for session.data.
// Keep the existing provider and concurrency behavior unchanged.
async function requestParser(raw, options={}) {
  const origin=await localOrigin(),headers={'Content-Type':'application/json'},trace=Date.now().toString(36);
  const addressMode=String(options.addressMode||'plain');
  const parseRequest=async(provider,apiKey='',timeoutMs=180000)=>{
    const body={raw,provider,apiKey,traceId:trace,addressMode};
    const res=await fetch(origin+'/api/parse',{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
    const result=await res.json().catch(()=>({}));
    if(!res.ok||!result.data){const error=Error(result.error||'HTTP '+res.status);error.status=res.status;throw error;}
    const d=result.data;
    const identity=[d.person?.firstNameBn,d.person?.firstNameEn,d.person?.birthDate,d.father?.nameBn,d.father?.nameEn,d.mother?.nameBn,d.mother?.nameEn];
    if(!(options.classificationOnly?identity.every(v=>String(v||'').trim()):identity.some(v=>String(v||'').trim())))throw Error('Parser প্রয়োজনীয় personal fields দিতে পারেনি');
    return result;
  };
  let attempts=[];
  try{
    const chosen=await require('../../ai_provider_gateway').runTask({task:'format',operation:async(provider,key,config)=>parseRequest(provider,key,config?.timeoutMs||90000)});
    chosen.value.warnings=[...(chosen.value.warnings||[]),...chosen.failures.map(x=>'AI বিকল্প: '+x)];
    discoveredOrigin=origin;return {origin,cookie:'',result:chosen.value,fallback:false,trace,provider:chosen.provider};
  }catch(error){
    attempts=(error.attempts||[error.message]).filter(Boolean);
    console.warn('[AI GATEWAY] সব configured API ব্যর্থ/timeout; Local Rules fallback শুরু:',attempts.join(' | '));
  }
  // provider='' selects the parser's built-in, source-anchored local rules engine.
  // It is not another external API and never fabricates values absent from source.
  try{
    const local=await parseRequest('','',120000);
    local.warnings=[...(local.warnings||[]),'⚠️ সব API থেকে Response পাওয়া যায়নি। Local Rules দিয়ে মূল লেখার তথ্য নেওয়া হয়েছে।'];
    local.providerStatus='সব AI API ব্যর্থ/timeout; Local Rules fallback সফল।';
    discoveredOrigin=origin;
    return {origin,cookie:'',result:local,fallback:true,trace,provider:'rules',fallbackReason:attempts.join(' | ')};
  }catch(localError){
    console.error('[AI GATEWAY] Local Rules fallback failed:',localError.message);
    throw new Error('সব API ব্যর্থ এবং Local Rules-ও কাজ করেনি। আবেদন থামানো হয়েছে; কোনো তথ্য অনুমান করা হয়নি। '+attempts.join(' | ')+' | Local Rules: '+localError.message);
  }
}

async function reviewApi(path, method, body) {
  const origin=await localOrigin();
  const cookie=await loginAndCookie(origin);
  const res=await fetch(origin+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
  const result=await res.json();
  if(!res.ok)throw new Error(result.error||'Local React review HTTP '+res.status);
  return result;
}
async function createReview(session){ return reviewApi('/api/reviews','POST',{raw:session.raw,result:session.parserResult,data:session.data,office:session.reviewCommand.office.name}); }
async function getReview(token){ return reviewApi('/api/reviews/'+encodeURIComponent(token),'GET'); }
async function autoApproveReview(token){ return reviewApi('/api/reviews/'+encodeURIComponent(token)+'/approve-auto','POST',{consent:'reaction'}); }
function siteUrl(){ return discoveredOrigin || configuredOrigin() || 'http://127.0.0.1:10058'; }
async function reviewSiteUrl(options={}){
  const origin=await localOrigin();
  return await publicReviewTunnel.startPublicReviewTunnel(origin,options);
}


async function localReviewUrl(){ return await localOrigin(); }

// V291: district-only recovery from the bundled authoritative Geo hierarchy.
// The chosen child branch is explicitly a proposal, not a verified birth address.
function districtFallbackCandidate(name){
  // Normalize spelling variants for district lookup only; never modify person fields.
  const districtAlias = value => {
    const key=tidy(String(value||'').replace(/^(?:জেলা|district)\s*[:ঃ-]?\s*/iu,''));
    const aliases={
      'টাংগাইল':'টাঙ্গাইল', 'টাঙ্গাইল':'টাঙ্গাইল',
      'নেএকোনা':'নেত্রকোণা','নেএকোণা':'নেত্রকোণা',
      'নেত্রকোনা':'নেত্রকোণা','নেত্রকোণা':'নেত্রকোণা',
      'নারায়নগন্জ':'নারায়ণগঞ্জ','নারায়নগঞ্জ':'নারায়ণগঞ্জ',
      'নারায়ণগন্জ':'নারায়ণগঞ্জ','নারায়ণগঞ্জ':'নারায়ণগঞ্জ'
    };
    return aliases[key]||key;
  };
  const key=districtAlias(name);
  if(!key)return null;
  const geo=require('../react-parser/BDRIS_MASTER_GEO.json');
  const matches=[];
  for(const division of geo.divisions||[])for(const district of division.districts||[]){
    const aliases=[district.nameBn,district.nameEn].map(districtAlias);
    if(aliases.includes(key))matches.push({division,district});
  }
  if(matches.length!==1)return null;
  const {division,district}=matches[0];
  const ups=district.upazilas||[];
  const up=ups.find(u=>(u.unions||[]).some(un=>(un.wards||[]).length))||ups.find(u=>(u.unions||[]).length);
  const union=up?.unions?.find(un=>(un.wards||[]).length)||up?.unions?.[0];
  const ward=union?.wards?.[0];
  const wardText=String(ward?.wardNumber||ward?.nameBn?.match(/[০-৯0-9]+/)?.[0]||'').replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
  const address={country:'1',division:division.nameBn,district:district.nameBn,
    ...(up?{upazila:up.nameBn.trim()}:{}),...(union?{union:union.nameBn.trim()}:{}),
    ...(wardText?{ward:wardText}:{}),postOfficeBn:'চন্দ্রনগর',postOfficeEn:'Chondon Nogor',villageBn:'সাতকাপন',villageEn:'Satkapon'};
  const sources=Object.fromEntries(Object.keys(address).map(k=>[k,{source:['postOfficeBn','postOfficeEn','villageBn','villageEn'].includes(k)?'default':'geo'}]));
  return {id:`fallback-${district.id}`,districtId:district.id,label:`${district.nameBn} — Geo প্রস্তাব`,address,sources,
    warnings:['জেলা ছাড়া অন্যান্য ঠিকানা Geo থেকে প্রস্তাব করা হয়েছে; আবেদনকারীর প্রকৃত জন্মস্থান যাচাই করুন।'],input:`জেলা: ${district.nameBn}`};
}
// V309: Detect a foreign country embedded in a free-form birthplace/address.
// Country is only proposed here; the WhatsApp reaction handler asks for user confirmation.
function countryFallbackCandidate(input){
  const geo=require('../react-parser/BDRIS_MASTER_GEO.json');
  const normalize=v=>String(v||'').normalize('NFKC').toLocaleLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g,'')
    .replace(/^(?:দেশ|country|দেশের\s*নাম|জন্মস্থান|birthplace|birth place)\s*[:ঃ=\-–—]?\s*/iu,'')
    .replace(/[()[\]{}.,;।:ঃ_\-–—/\\]+/gu,' ')
    .replace(/\s+/gu,' ').trim();
  const source=normalize(input);
  if(!source)return null;
  const aliases={
    'ইটালি':'ITALY','ইতালি':'ITALY','ইটালী':'ITALY','ইংল্যান্ড':'UNITED KINGDOM',
    'ব্রিটেন':'UNITED KINGDOM','যুক্তরাজ্য':'UNITED KINGDOM','আমেরিকা':'UNITED STATES',
    'যুক্তরাষ্ট্র':'UNITED STATES','ইউএসএ':'UNITED STATES','usa':'UNITED STATES','u.s.a.':'UNITED STATES','united states of america':'UNITED STATES','সৌদি আরব':'SAUDI ARABIA',
    'সৌদিআরব':'SAUDI ARABIA','দুবাই':'UNITED ARAB EMIRATES','ইউএই':'UNITED ARAB EMIRATES'
  };
  const normAlias=v=>normalize(v);
  const editSimilarity=(a,b)=>{
    if(!a||!b)return 0;
    const aa=Array.from(a),bb=Array.from(b); let prev=Array.from({length:bb.length+1},(_,i)=>i);
    for(let i=1;i<=aa.length;i++){
      const cur=[i];
      for(let j=1;j<=bb.length;j++)cur[j]=Math.min(cur[j-1]+1,prev[j]+1,prev[j-1]+(aa[i-1]===bb[j-1]?0:1));
      prev=cur;
    }
    return 1-prev[bb.length]/Math.max(aa.length,bb.length,1);
  };
  const countries=(geo.countries||[]).filter(c=>String(c.id)!=='1');
  const countryByEnglish=new Map(countries.map(c=>[normalize(c.nameEn),c]));
  // Check known Bengali/short aliases and exact country names before fuzzy matching.
  for(const [alias,target] of Object.entries(aliases)){
    const aliasKey=normalize(alias), targetKey=normalize(target);
    if(aliasKey && (source===aliasKey || source.includes(aliasKey))){
      const c=countryByEnglish.get(targetKey);
      if(c)return {id:'country-'+c.id,label:c.nameBn+' — বিদেশি জন্মস্থান',address:{country:String(c.id),division:'',district:'',upazila:'',union:'',ward:'',postOfficeBn:'',postOfficeEn:'',villageBn:'',villageEn:''},matchScore:100,sources:{country:{source:'geo',detail:'BDRIS country alias'}},warnings:['বিদেশি জন্মস্থান হিসেবে দেশটি প্রস্তাব করা হয়েছে; Reaction দেওয়ার পর Review-তে বাকি ঠিকানা যাচাই/পূরণ করুন।'],input:String(input||'')};
    }
  }
  let best=null;
  for(const c of countries){
    const names=[c.nameBn,c.nameEn].filter(Boolean).map(normAlias);
    for(const name of names){
      if(!name)continue;
      let score=0;
      if(source===name)score=1;
      else if(source.includes(name))score=Math.min(1,name.length/Math.max(1,source.length)*0.15+0.85);
      else {
        // Compare the country name with contiguous token windows in the address.
        // This catches common misspellings without treating arbitrary short tokens as countries.
        const words=source.split(' ').filter(Boolean), nw=name.split(' ').filter(Boolean);
        const sizes=[Math.max(1,nw.length-1),nw.length,nw.length+1];
        for(const size of sizes){
          for(let i=0;i<=words.length-size;i++){
            const phrase=words.slice(i,i+size).join(' ');
            if(Math.min(phrase.length,name.length)<4)continue;
            const phraseWords=phrase.split(' ').filter(Boolean), nameWords=name.split(' ').filter(Boolean);
            const tokenSimilarity=Math.max(0,...phraseWords.flatMap(pw=>nameWords.map(nw=>editSimilarity(pw,nw))));
            const candidateScore=editSimilarity(phrase,name);
            // 50% overall match is the requested floor, but require one strong token
            // match too, so a common address word such as "kandi" does not suggest Canada.
            if(tokenSimilarity>=0.70)score=Math.max(score,candidateScore);
          }
        }
      }
      if(score>=0.5&&(!best||score>best.score))best={country:c,score};
    }
  }
  if(!best)return null;
  const c=best.country;
  const address={country:String(c.id),division:'',district:'',upazila:'',union:'',ward:'',postOfficeBn:'',postOfficeEn:'',villageBn:'',villageEn:''};
  return {id:'country-'+c.id,label:c.nameBn+' — বিদেশি জন্মস্থান',address,
    matchScore:Math.round(best.score*100),
    sources:{country:{source:'geo',detail:'BDRIS_COUNTRIES match'}},
    warnings:['বিদেশি জন্মস্থান হিসেবে দেশটি প্রস্তাব করা হয়েছে; Reaction দেওয়ার পর Review-তে বাকি ঠিকানা যাচাই/পূরণ করুন।'],input:String(input||'')};
}
module.exports={districtFallbackCandidate,countryFallbackCandidate,createReview,getReview,autoApproveReview,parseCommand,findOffice,applyNameModifier,withOffice,requestParser,siteUrl,reviewSiteUrl,localReviewUrl,presets,startEmbeddedParser};
