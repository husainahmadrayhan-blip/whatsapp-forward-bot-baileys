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
function listOffices(){
  const seen=new Set();
  return allOffices().filter(item=>{const key=String(item.id||item.name||'').trim();if(!key||seen.has(key))return false;seen.add(key);return true;}).map(item=>({id:String(item.id||''),name:String(item.name||'').trim()}));
}
const http = require('http');
const net = require('net');
const https = require('https');
const {spawn, spawnSync} = require('child_process');
const path = require('path');
const fs = require('fs');
const publicReviewTunnel = require('./public-review-tunnel');

const digits = value => String(value).replace(/[০-৯]/g, c => String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
const tidy = value => digits(String(value || '')).toLowerCase().replace(/[\s‐‑–—-]+/g, '').replace(/মুহাম্মদপুর/g, 'মোহাম্মদপুর').replace(/^(?:জুন|জোন|জোন্|zone|zon|june|jun|অঞ্চল)/, 'zone');

function findOffice(name) {
  const key = tidy(name);
  const offices = allOffices();
  const exact = offices.filter(item => tidy(item.name) === key || tidy(item.id) === key);
  if (exact.length === 1) return exact[0];
  const zone = key.match(/^(?:zone|june?)0*(\d{1,2})$/i);
  if (!zone) throw new Error('অফিস পাওয়া যায়নি: ' + name);
  const matches = offices.filter(item => {
    const numericName = digits(tidy(item.name)).match(/^(?:zone)?0*(\d{1,2})$/i) || digits(String(item.name||'').trim()).match(/^0*(\d{1,2})$/);
    if (numericName && Number(numericName[1]) === Number(zone[1])) return true;
    const area = digits(item.address?.area || item.name);
    const match = area.match(/(?:অঞ্চল|zone|zon|জুন|জোন)\s*[-–]?\s*0*(\d+)/i);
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
  let suppressCertificate = /^\/\//.test(rawCommand);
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
  // Numeric office modifiers may be combined and appear in either order:
  // /0 skips the generated certificate card, /2 selects the existing
  // React 'জন্ম + বর্তমান অফিস' behaviour, and /3 fills all three addresses.
  let all = false;
  let birthPresent = false;
  const remaining = [];
  for (const piece of pieces) {
    const selector = digits(piece);
    if (/^0+$/.test(selector)) { suppressCertificate = true; continue; }
    if (/^0*2$/.test(selector)) { birthPresent = true; continue; }
    if (/^0*3$/.test(selector)) { all = true; continue; }
    remaining.push(piece);
  }
  if (all && birthPresent) throw new Error('/২ এবং /৩ একসঙ্গে ব্যবহার করা যাবে না');

  const modifierText = remaining.join('/').trim().replace(/\s+/g, ' ');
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
  return { office, mode: all ? 'all' : birthPresent ? 'birthPresent' : 'permanentPresent', nameModifier, suppressCertificate };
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


function officeTypeForCommand(command) {
  return ['all','birthPresent'].includes(command?.mode) ? 'BIRTHPLACE' : 'PERMANENT';
}

function restoreOfficeAddressSelection(session, data) {
  const mode=session?.reviewCommand?.mode;
  if (!['all','birthPresent'].includes(mode)) return structuredClone(data || {});
  const office=session.reviewCommand.office;
  if (!office?.address || typeof office.address!=='object' || !Object.keys(office.address).length)
    throw new Error(`${mode==='all'?'৩-ঠিকানা':'/২ জন্ম + বর্তমান'} অফিসের মূল ঠিকানা পাওয়া যায়নি`);
  const result=structuredClone(data || {});
  result.birthPlace=structuredClone(office.address);
  result.presentAddress=structuredClone(office.presentAddress || office.address);
  if(mode==='all') result.permanentAddress=structuredClone(office.address);
  return result;
}

function withOffice(data, command, candidate) {
  const next = applyNameModifier(normalizeReactData(data), command.nameModifier);
  // /2 selects React's existing 'জন্ম + বর্তমান অফিস' option and
  // automatically applies the review checkbox semantics:
  // the office fills birthPlace + presentAddress, while the parsed/selected
  // address candidate is moved to permanentAddress only.
  if (command.mode === 'all' || command.mode === 'permanentPresent')
    next.permanentAddress = structuredClone(command.office.address);
  next.presentAddress = structuredClone(command.office.presentAddress || command.office.address);
  if (command.mode === 'all') {
    next.birthPlace = structuredClone(command.office.address);
  } else if (command.mode === 'birthPresent') {
    next.birthPlace = structuredClone(command.office.address);
    if (candidate) next.permanentAddress = structuredClone(candidate.address);
    else next.permanentAddress = {};
  } else if (candidate) next.birthPlace = structuredClone(candidate.address);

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

function remoteParserEnabled() {
  return String(process.env.USE_REMOTE_REACT || '').trim() === '1';
}
function remoteParserToken() {
  return String(process.env.REACT_PARSER_API_TOKEN || '').trim();
}
function parserHeaders(origin, extra={}) {
  const headers={...extra};
  if (remoteParserEnabled() && origin === configuredOrigin()) {
    const token=remoteParserToken();
    if (!token) throw new Error('Remote React Parser-এর জন্য REACT_PARSER_API_TOKEN সেট করা নেই');
    headers.Authorization='Bearer '+token;
  }
  return headers;
}
async function probeRemoteParser(origin) {
  if (!origin || isPublicReviewTunnelOrigin(origin)) return false;
  const token=remoteParserToken();
  if (!token) throw new Error('Remote React Parser API token অনুপস্থিত: REACT_PARSER_API_TOKEN');
  try {
    const res=await fetch(origin+'/api/health',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});
    if(!res.ok) return false;
    const j=await res.json().catch(()=>null);
    return !!(j && j.ok === true && String(j.version||'').trim());
  } catch (_) { return false; }
}

function isFixedLocalParserOrigin(origin) {
  try {
    const url = new URL(origin);
    return ['localhost','127.0.0.1'].includes(url.hostname) && Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === 62829;
  } catch (_) { return false; }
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

function canBindPort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function killStalePortListenersOnWindows(port) {
  if (process.platform !== 'win32') return [];
  const killedPids = [];
  const cmdStr = "$targetPort = 62829; $pids = @(); try { $pids += (Get-NetTCPConnection -LocalPort $targetPort -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess) } catch {} if (-not $pids -or $pids.Count -eq 0) {   try {     $lines = netstat -ano -p TCP | Select-String -Pattern (\":\" + $targetPort + \"\\s+.*LISTENING\\s+(\\d+)$\");     foreach ($m in $lines) { if ($m.Matches.Count -gt 0) { $pids += [int]$m.Matches[0].Groups[1].Value } }   } catch {} } $uniq = $pids | Where-Object { $_ -and $_ -gt 4 -and $_ -ne $PID } | Select-Object -Unique; foreach ($procId in $uniq) {   $p = Get-CimInstance Win32_Process -Filter (\"ProcessId=\" + $procId) -ErrorAction SilentlyContinue;   if (-not $p) { continue; }   $cmd = [string]$p.CommandLine;   $name = [string]$p.Name;   $isReactParser = ($cmd -match \"react-parser\" -and $cmd -match \"server\\.py\") -or ($name -match \"^(python|py)(\\.exe)?$\" -and $cmd -match \"62829|react-parser\");   if ($isReactParser) {     Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue;     Write-Output (\"KILLED_PID:\" + $procId + \":\" + $name);   } }".replace('62829', String(Number(port)));
  const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmdStr], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8000
  });
  const out = String(res?.stdout || '');
  const re = new RegExp('KILLED_PID:(\\d+):([^\\r\\n]+)', 'g');
  for (const m of out.matchAll(re)) {
    killedPids.push({ pid: Number(m[1]), name: m[2].trim() });
  }
  return killedPids;
}

async function freeLocalPort(preferred=62829){
  if (await canBindPort(preferred)) {
    return preferred;
  }
  if (embeddedParserProcess && embeddedParserProcess.exitCode === null) {
    try { embeddedParserProcess.kill('SIGKILL'); } catch (_) { try { embeddedParserProcess.kill(); } catch (__) {} }
    embeddedParserProcess = null;
  }
  const killed = killStalePortListenersOnWindows(preferred);
  if (killed.length) {
    console.log('[REACT] Reclaimed port ' + preferred + ' by stopping stale parser process(es): ' + killed.map(k => k.name + '#' + k.pid).join(', '));
  }
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 150));
    if (await canBindPort(preferred)) {
      return preferred;
    }
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', error => reject(new Error(`Fixed React Parser port ${preferred} is occupied: ${error.message}`)));
    server.listen(preferred, '127.0.0.1', () => server.close(() => resolve(preferred)));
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

async function startEmbeddedParserInternal(options = {}) {
  const shouldOpenBrowser = options.openBrowser === true;
  const root=path.join(__dirname,'..','react-parser');
  const server=path.join(root,'server.py');
  if (discoveredOrigin && isPublicReviewTunnelOrigin(discoveredOrigin)) {
    console.warn('[REACT] Public Review tunnel is not a private parser API; clearing stale origin:', discoveredOrigin);
    discoveredOrigin='';
  }
  if(!fs.existsSync(server)) throw new Error('Embedded React parser server.py পাওয়া যায়নি');
  if(discoveredOrigin && await probe(discoveredOrigin)){openParserBrowser(discoveredOrigin);return discoveredOrigin;}
  const preferred='http://127.0.0.1:62829';
  if(await probe(preferred)){discoveredOrigin=preferred;if(shouldOpenBrowser)openParserBrowser(preferred);return preferred;}
  // V155 fixed-port policy: never adopt a different local port.
  const port=await freeLocalPort(62829);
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
  for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,250));if(await probe(origin)){discoveredOrigin=origin;if(shouldOpenBrowser)openParserBrowser(origin);console.log('[REACT] Verified parser endpoint: '+origin);return origin;}}
  throw new Error('Embedded React parser চালু হয়নি। Python/port পরীক্ষা করুন।');
}

let embeddedParserStartup = null;
async function startEmbeddedParser(options = {}) {
  if (embeddedParserStartup) return embeddedParserStartup;
  embeddedParserStartup = startEmbeddedParserInternal(options).finally(() => { embeddedParserStartup = null; });
  return embeddedParserStartup;
}

async function localOrigin() {
  try{return await startEmbeddedParser();}catch(embeddedError){
  if (discoveredOrigin && await probe(discoveredOrigin)) return discoveredOrigin;
  const configured = configuredOrigin();
  // Render/remote URLs are deliberately ignored unless explicitly enabled.
  if (configured && isFixedLocalParserOrigin(configured)) {
    if (await probe(configured)) { discoveredOrigin=configured; return configured; }
  }
  if (String(process.env.USE_REMOTE_REACT || '').toLowerCase()==='1' && configured) {
    if (isPublicReviewTunnelOrigin(configured)) {
      throw new Error('Public Review Tunnel URL-কে Bot Parser API হিসেবে ব্যবহার করা যাবে না। Local React Parser চালু করুন; Review URL শুধু তথ্য Review-এর জন্য।');
    }
    discoveredOrigin=configured; return configured;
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
  const remoteOriginValue=remoteParserEnabled()?configuredOrigin():'';
  let origin;
  if (remoteOriginValue) {
    if (!await probeRemoteParser(remoteOriginValue)) throw new Error('Remote React Parser health check failed: '+remoteOriginValue+' (Port 10000, Funnel ও API token পরীক্ষা করুন)');
    origin=remoteOriginValue;
    console.log('[REACT PARSER CLIENT] mode=REMOTE origin='+origin);
  } else {
    origin=await localOrigin();
    console.log('[REACT PARSER CLIENT] mode=LOCAL origin='+origin);
  }
  const headers=parserHeaders(origin,{'Content-Type':'application/json'}),trace=Date.now().toString(36);
  const addressMode=String(options.addressMode||'plain');
  const forceLocalRulesOnly = options.localRulesOnly === true;
  const parseRequest=async(provider,timeoutMs=90000,useLocalSavedKey=true)=>{
    const body={raw,provider,traceId:trace,addressMode,useLocalSavedKey};
    const res=await fetch(origin+'/api/parse',{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
    const result=await res.json().catch(()=>({}));
    if(!res.ok||!result.data||typeof result.data!=='object'){
      const error=Error(result.error||'HTTP '+res.status);error.status=res.status;throw error;
    }
    const d=result.data;
    const identity=[d.person?.firstNameBn,d.person?.firstNameEn,d.person?.birthDate,d.father?.nameBn,d.father?.nameEn,d.mother?.nameBn,d.mother?.nameEn];
    return result;
  };

  if (forceLocalRulesOnly) {
    console.log('[AI GATEWAY] task=format-detect LOCAL RULES ONLY (skipping external API/AI providers)');
    const localResult=await parseRequest('',120000,false);
    discoveredOrigin=origin;
    return {origin,cookie:'',result:localResult,fallback:false,trace,provider:'rules'};
  }

  // The React Parser is the single source of truth for enabled/configured
  // providers. Never let the Bot's separate gateway configuration expand this
  // list or call providers that are unchecked in the React UI.
  const configResponse=await fetch(origin+'/api/local-ai-config',{
    headers:parserHeaders(origin),cache:'no-store',signal:AbortSignal.timeout(7000)
  });
  const config=await configResponse.json().catch(()=>({}));
  if(!configResponse.ok)throw Error(config.error||'React Parser-এর AI Provider settings পড়া যায়নি');
  if(!Array.isArray(config.enabledProviders))throw Error('React Parser-এর enabled Provider তালিকা পাওয়া যায়নি');

  const enabled=[...new Set(config.enabledProviders.filter(name=>
    ['playwright-gemini','gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','hybrid'].includes(name)
  ))];
  const configured=enabled.filter(name=>name==='playwright-gemini'||config.providers?.[name]?.configured===true);
  const selected=String(config.provider||'auto');
  const attempts=selected==='rules'?[]:
    (selected!=='auto'&&configured.includes(selected)?[selected]:configured);

  const failures=[];
  for(const provider of attempts){
    const started=Date.now();
    try{
      console.log('[AI GATEWAY] task=format provider='+provider+' START (React enabled list)');
      const result=await parseRequest(provider,90000);
      console.log('[AI GATEWAY] task=format provider='+provider+' OK ms='+(Date.now()-started));
      result.warnings=[...(result.warnings||[]),...failures.map(x=>'AI বিকল্প: '+x)];
      discoveredOrigin=origin;
      return {origin,cookie:'',result,fallback:false,trace,provider};
    }catch(error){
      const detail=provider+': '+(error.name==='AbortError'?'network/response timeout':error.message);
      failures.push(detail);
      console.warn('[AI GATEWAY] task=format provider='+provider+' FAIL ms='+(Date.now()-started)+' '+detail);
    }
  }

  console.warn('[AI GATEWAY] React Parser-এ চালু ও configured কোনো AI Provider সফল হয়নি; Local Rules fallback শুরু:',failures.join(' | ')||'কোনো AI Provider চালু নেই');
  try{
    const localBody={raw,provider:'',traceId:trace,addressMode,useLocalSavedKey:false};
    const localRes=await fetch(origin+'/api/parse',{method:'POST',headers,body:JSON.stringify(localBody),signal:AbortSignal.timeout(120000)});
    const local=await localRes.json().catch(()=>({}));
    if(!localRes.ok||!local.data||typeof local.data!=='object'){
      const err=Error(local.error||'HTTP '+localRes.status);err.status=localRes.status;throw err;
    }
    discoveredOrigin=origin;
    return {origin,cookie:'',result:local,fallback:attempts.length>0,trace,provider:'rules',fallbackReason:failures.join(' | ')};
  }catch(localError){
    console.warn('[AI GATEWAY] Local Rules fallback retry:',localError.message);
    const retryLocal=await parseRequest('',120000);
    discoveredOrigin=origin;
    return {origin,cookie:'',result:retryLocal,fallback:attempts.length>0,trace,provider:'rules',fallbackReason:failures.join(' | ')};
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
async function createReview(session){ const data=structuredClone(session.data||{}); const result=session.parserResult&&typeof session.parserResult==='object'?session.parserResult:{data,addressCandidates:[]}; return reviewApi('/api/reviews','POST',{raw:String(session.raw||''),result,data,office:String(session.reviewCommand?.office?.name||session.officeName||'BDRIS আবেদন').slice(0,200)}); }

const mReviewCallbacks = new Map();
function registerMReviewCallback(token, cb){ if(token && typeof cb==='function') mReviewCallbacks.set(String(token), cb); }
function getMReviewCallback(token){ return mReviewCallbacks.get(String(token||'')) || null; }
async function createMReview(mSession){ const bn=String.fromCharCode(2454,2455,2456,2457,2458,2459,2460,2461,2462,2463); const brn=String((mSession&&mSession.brn)||'').trim().replace(/[\u09E6-\u09EF]/g,c=>String(bn.indexOf(c))); const payload={workflow:'m-brn-pdf',sessionId:String((mSession&&mSession.id)||''),brn,addressBn:String((mSession&&mSession.addressBn)||''),addressEn:String((mSession&&mSession.addressEn)||''),format:String((mSession&&mSession.format)||'make'),chatJid:String((mSession&&mSession.chatJid)||''),updatedAt:Date.now()}; const created=await createReview({raw:'/m '+brn,data:payload,officeName:payload.format==='office'?'/m Office Format':'/m Make Server Format'}); const token=(created&&(created.token||(created.review&&created.review.token)||created.id))||''; return Object.assign({},created,{token,mPayload:payload}); }
async function submitMReviewEdit(token, patch, regenerateFn){ const p=patch||{}; const bn=String.fromCharCode(2454,2455,2456,2457,2458,2459,2460,2461,2462,2463); const cur=await getReview(token).catch(()=>({})); const prev=(cur&&cur.review&&cur.review.data)||(cur&&cur.data)||{}; const next={sessionId:String(p.sessionId!=null?p.sessionId:(prev.sessionId||'')),brn:String(p.brn!=null?p.brn:(prev.brn||'')).trim().replace(/[\u09E6-\u09EF]/g,c=>String(bn.indexOf(c))),addressBn:String(p.addressBn!=null?p.addressBn:(prev.addressBn||'')).trim(),addressEn:String(p.addressEn!=null?p.addressEn:(prev.addressEn||'')).trim(),format:(String(p.format!=null?p.format:(prev.format||'make')).toLowerCase()==='office'?'office':'make'),chatJid:String(p.chatJid!=null?p.chatJid:(prev.chatJid||''))}; if(!/^[0-9]{17}$/.test(next.brn))throw new Error('BRN must be exactly 17 digits'); const cb=(typeof regenerateFn==='function')?regenerateFn:getMReviewCallback(token); const pdfResult=cb?await cb(next,token):null; return {ok:true,token,data:next,pdfResult}; }
async function getReview(token){ return reviewApi('/api/reviews/'+encodeURIComponent(token),'GET'); }
async function autoApproveReview(token){ return reviewApi('/api/reviews/'+encodeURIComponent(token)+'/approve-auto','POST',{consent:'reaction'}); }
function siteUrl(){ const configured=configuredOrigin(); return discoveredOrigin || (configured && !isFixedLocalParserOrigin(configured) ? configured : 'http://127.0.0.1:62829'); }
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
module.exports={createMReview,submitMReviewEdit,registerMReviewCallback,getMReviewCallback,districtFallbackCandidate,countryFallbackCandidate,createReview,getReview,autoApproveReview,parseCommand,findOffice,listOffices,applyNameModifier,withOffice,officeTypeForCommand,restoreOfficeAddressSelection,requestParser,siteUrl,reviewSiteUrl,localReviewUrl,presets,startEmbeddedParser};
