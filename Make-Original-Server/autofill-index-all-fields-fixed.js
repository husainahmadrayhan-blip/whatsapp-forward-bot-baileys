const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Keep Puppeteer cache identical during build and runtime. This must be set
// BEFORE requiring Puppeteer so its configuration resolves the same cache.
process.env.PUPPETEER_CACHE_DIR = path.join(__dirname, '.cache', 'puppeteer');
const puppeteer = require('puppeteer');
const crypto = require('crypto');
const cors = require('cors');
const app = express();

app.use(cors());
app.use((req,res,next)=>{
  if(req.path==='/' || req.path.endsWith('.html') || req.path.startsWith('/api/')){
    res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma','no-cache');
    res.setHeader('Expires','0');
  }
  next();
});
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));
// Explicit font route for Render/deployment environments where nested static
// assets may not be resolved consistently.
app.get('/fonts/:file', (req, res) => {
  const file = path.basename(req.params.file || '');
  const allowed = new Set([
    'NotoSerifBengali-Regular-subset.woff2',
    'NotoSerifBengali-Regular.ttf',
    'NotoSerifBengali-Medium.ttf',
    'NotoSerifBengali-SemiBold.ttf',
    'NotoSerifBengali-Bold.ttf',
    'NotoSansBengali-Regular.ttf',
    'NotoSerifBengali-Condensed.ttf'
  ]);
  if (!allowed.has(file)) return res.status(404).send('Not found');
  res.sendFile(path.join(__dirname, 'fonts', file));
});

const sessions = new Map();
const LOCAL_DIRECT_MODE = true;

/* =========================================================
   NEXTSOFT BIRTH-GET API
   Optional fast source. If it fails, the existing BDRIS
   CAPTCHA flow continues unchanged.
========================================================= */
const NEXTSOFT_BIRTH_API_URL = process.env.NEXTSOFT_BIRTH_API_URL || 'https://nextsoft27.top/user/account/birth-get';
const NEXTSOFT_XSRF_TOKEN = process.env.NEXTSOFT_XSRF_TOKEN || '';
const NEXTSOFT_COOKIE = process.env.NEXTSOFT_COOKIE || '';

function normalizeBirthGetDate(value){
  const v = String(value || '').trim();
  const m = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (m) return `${m[1].padStart(2,'0')}/${m[2].padStart(2,'0')}/${m[3]}`;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[3].padStart(2,'0')}/${iso[2].padStart(2,'0')}/${iso[1]}`;
  return v;
}

function extractGeoFromRegisteredOfficeLocation(locationText){
  const localClean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const raw = localClean(locationText).replace(/\r/g, ' ').replace(/\n+/g, ' ').trim();
  if (!raw) return null;
  const cleanLocation = raw
    .replace(/everify\.bdris\.gov\.bd\s+is\s+the\s+official.*$/i, '')
    .replace(/Back\s+to\s+Previous\s+Page.*$/i, '')
    .replace(/©\s*2026.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = cleanLocation.split(',').map(v => clean(v).replace(/[.]+$/g, '').trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const cityIdx = parts.findIndex(v => /city\s+corporation|সিটি\s*কর্পোরেশন/i.test(v));
  if (cityIdx >= 0) {
    const district = parts[cityIdx + 1] || parts[parts.length - 1] || '';
    return { type:'city', localOffice:parts[0] || '', cityCorporation:parts[cityIdx], upazila:'', district };
  }
  if (parts.length >= 3) {
    return { type:'local', localOffice:parts[0], upazila:parts[1], district:parts[2] };
  }
  return { type:'local', localOffice:parts[0], upazila:'', district:parts[1] };
}

function extractGeoFromVerifyAddress(addressEn, addressBn){
  const sources = [String(addressEn || '').trim(), String(addressBn || '').trim()].filter(Boolean);
  for (const raw of sources) {
    const text = raw.replace(/\r/g, '').split(/\n+/).map(v => clean(v)).filter(Boolean).join(', ');
    const parts = text.split(',').map(v => clean(v)).filter(Boolean);
    if (!parts.length) continue;
    const unionIdx = parts.findIndex(v => /\bunion(?:\s+parishad)?\b/i.test(v) || /ইউনিয়ন|ইউনিয়ন/i.test(v));
    const pourIdx = parts.findIndex(v => /\bpou(?:ro|rash)shava\b/i.test(v) || /পৌরসভা/i.test(v));
    if (unionIdx >= 0 && parts[unionIdx + 1] && parts[unionIdx + 2]) {
      return { type:'union', localOffice:clean(parts[unionIdx]), upazila:clean(parts[unionIdx + 1]), district:clean(parts[unionIdx + 2]) };
    }
    if (pourIdx >= 0 && parts[pourIdx + 1] && parts[pourIdx + 2]) {
      return { type:'pourashava', localOffice:clean(parts[pourIdx]), upazila:clean(parts[pourIdx + 1]), district:clean(parts[pourIdx + 2]) };
    }
  }
  return null;
}

function cleanPersonNameValue(value){
  return String(value ?? '').replace(/\s{2,}/g, ' ').trim().replace(/[`']+$/g, '').trim();
}

function mapNextsoftBirthData(payload, fallbackBrn, fallbackDob){
  const src = payload?.data || payload;
  if (!src || typeof src !== 'object') return null;
  const data = {
    nameBn: cleanPersonNameValue(src.nameBn),
    nameEn: cleanPersonNameValue(src.nameEn),
    fatherBn: cleanPersonNameValue(src.fatherNameBn),
    fatherEn: cleanPersonNameValue(src.fatherNameEn),
    fatherNationalityBn: src.fatherNationalityBn || '',
    fatherNationalityEn: src.fatherNationalityEn || '',
    motherBn: cleanPersonNameValue(src.motherNameBn),
    motherEn: cleanPersonNameValue(src.motherNameEn),
    motherNationalityBn: src.motherNationalityBn || '',
    motherNationalityEn: src.motherNationalityEn || '',
    pobBn: src.placeOfBirthBn || '',
    pobEn: src.placeOfBirthEn || '',
    dob: src.dateOfBirth || fallbackDob || '',
    sex: src.gender || '',
    brn: src.registrationNumber || fallbackBrn || '',
    regDate: src.registrationDate || '',
    issuanceDate: src.issuanceDate || '',
    registrationOffice: src.registrationOffice || src.registerOfficeLocation || '',
    registerOfficeLocation: src.registerOfficeLocation || src.registrationOffice || '',
    permanentAddressEn: src.permanentAddressEn || '',
    permanentAddressBn: src.permanentAddressBn || '',
    upazilaPouroshavaUnion: src.upazilaPouroshavaUnion || '',
    qrLink: src.qrLink || src.verificationUrl || src.verifyUrl || '',
    qrLabel: src.qrSecret || '',
    allFields: []
  };
  const ok = payload?.status === 'success' || payload?.ok === true || data.nameBn || data.nameEn || data.brn;
  return ok ? data : null;
}

async function fetchNextsoftBirthData(birthId, birthDate){
  if (!birthId || !birthDate || typeof fetch !== 'function') return null;
  const body = new URLSearchParams({
    birthId: String(birthId).trim(),
    birthDate: normalizeBirthGetDate(birthDate)
  });
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'Accept': 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest'
  };
  if (NEXTSOFT_XSRF_TOKEN) headers['X-XSRF-TOKEN'] = NEXTSOFT_XSRF_TOKEN;
  if (NEXTSOFT_COOKIE) headers['Cookie'] = NEXTSOFT_COOKIE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    let r = await fetch(NEXTSOFT_BIRTH_API_URL, {method:'POST', headers, body:body.toString(), signal:controller.signal});
    let text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch (_) { json = null; }
    if (r.ok && json) return mapNextsoftBirthData(json, birthId, birthDate);

    // Some Laravel/AJAX deployments accept JSON instead of form data. Retry
    // with the same values while preserving the optional XSRF/cookie headers.
    const jsonHeaders = {...headers, 'Content-Type':'application/json'};
    r = await fetch(NEXTSOFT_BIRTH_API_URL, {
      method:'POST', headers:jsonHeaders,
      body:JSON.stringify({birthId:String(birthId).trim(), birthDate:normalizeBirthGetDate(birthDate)}),
      signal:controller.signal
    });
    text = await r.text();
    try { json = JSON.parse(text); } catch (_) { return null; }
    if (!r.ok) return null;
    return mapNextsoftBirthData(json, birthId, birthDate);
  } catch (_) {
    return null;
  } finally { clearTimeout(timer); }
}

app.post('/api/birth-get', async (req,res)=>{
  const {birthId, birthDate} = req.body || {};
  if (!birthId || !birthDate) return res.status(400).json({ok:false,error:'birthId এবং birthDate প্রয়োজন।'});
  const data = await fetchNextsoftBirthData(birthId, birthDate);
  if (!data) return res.status(502).json({ok:false,error:'birth-get API থেকে তথ্য পাওয়া যায়নি।', fallback:true});
  return res.json({ok:true,data,source:'nextsoft-birth-get'});
});

// LOCAL DIRECT FINAL: main application APIs never require a user login.
// Admin endpoints remain protected separately by requireAdmin.
app.use('/api', (req, res, next) => {
  if (LOCAL_DIRECT_MODE && !req.path.startsWith('/auth/admin') && !req.path.startsWith('/admin/')) {
    req.auth = {kind:'local', userId:'local', username:'local', name:'Local User', accessToken:'LOCAL', createdAt:Date.now()};
  }
  next();
});

const AUTH_DIR = path.join(__dirname, '.private');
const AUTH_FILE = path.join(AUTH_DIR, 'users.json');
fs.mkdirSync(AUTH_DIR, { recursive: true });
function hashPassword(password){return crypto.createHash('sha256').update(String(password)).digest('hex');}
function authSecret(){return crypto.createHash('sha256').update(String(process.env.AUTH_SECRET||process.env.ADMIN_PASSWORD||'BDRIS-AUTO-FILL-AUTH-SECRET')).digest();}
function sealUserPayload(user){const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',authSecret(),iv);const plain=Buffer.from(JSON.stringify({id:user.id,username:user.username,name:user.name||'',passwordHash:user.passwordHash,accessToken:user.accessToken,enabled:user.enabled!==false,createdAt:user.createdAt||Date.now(),balance:Number(user.balance)||0}),'utf8');const enc=Buffer.concat([cipher.update(plain),cipher.final()]);const tag=cipher.getAuthTag();return Buffer.concat([iv,tag,enc]).toString('base64url');}
function openUserPayload(value){try{const b=Buffer.from(String(value||''),'base64url');if(b.length<28)return null;const decipher=crypto.createDecipheriv('aes-256-gcm',authSecret(),b.subarray(0,12));decipher.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString('utf8'));}catch(_){return null;}}
function loadAuthStore(){try{return JSON.parse(fs.readFileSync(AUTH_FILE,'utf8'));}catch(_){const store={users:[],admin:{username:process.env.ADMIN_USERNAME||'admin',passwordHash:hashPassword(process.env.ADMIN_PASSWORD||'change-this-admin-password')}};fs.writeFileSync(AUTH_FILE,JSON.stringify(store,null,2));return store;}}
function saveAuthStore(store){fs.writeFileSync(AUTH_FILE,JSON.stringify(store,null,2));}
const authStore=loadAuthStore();
for(const u of (authStore.users||[])){ if(!Number.isFinite(Number(u.balance))) u.balance=0; }
saveAuthStore(authStore);
const authSessions=new Map();

// Bangladesh administrative Geo JSON fallback for Union offices.
// The BDRIS result page sometimes leaves the Upazila/District portion blank.
// In that case we resolve the Union -> Upazila -> District hierarchy from a
// cached bilingual Bangladesh geo dataset. The cache is refreshed only when
// needed, so normal Auto Fill remains fast.
const BD_GEO_URL = 'https://iqbalhasandev.github.io/bangladesh-geo-json/bangladesh-geo.json';
const BD_GEO_CACHE = path.join(__dirname, 'data', 'bangladesh-geo.json');
let bdGeoMemory = null;
let bdGeoLoading = null;
function geoNorm(value){
  return String(value ?? '').toLowerCase().normalize('NFKC').replace(/[\u200c\u200d]/g,'').replace(/[^a-z0-9\u0980-\u09ff]+/g,'');
}
function geoClean(value){ return String(value ?? '').replace(/\s+/g,' ').trim(); }
async function loadBangladeshGeo(){
  if (Array.isArray(bdGeoMemory)) return bdGeoMemory;
  if (bdGeoLoading) return bdGeoLoading;
  bdGeoLoading = (async()=>{
    try {
      if (fs.existsSync(BD_GEO_CACHE)) {
        const cached = JSON.parse(fs.readFileSync(BD_GEO_CACHE,'utf8'));
        if (Array.isArray(cached) && cached.length) {
          bdGeoMemory = cached;
          return cached;
        }
      }
    } catch (_) {}
    try {
      if (typeof fetch !== 'function') return [];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const r = await fetch(BD_GEO_URL, { headers:{'Accept':'application/json'}, signal:controller.signal });
        if (!r.ok) throw new Error(`Geo data HTTP ${r.status}`);
        const data = await r.json();
        if (!Array.isArray(data) || !data.length) throw new Error('Geo data empty');
        fs.mkdirSync(path.dirname(BD_GEO_CACHE), {recursive:true});
        fs.writeFileSync(BD_GEO_CACHE, JSON.stringify(data), 'utf8');
        bdGeoMemory = data;
        return data;
      } finally { clearTimeout(timer); }
    } catch (_) {
      return [];
    }
  })().finally(()=>{bdGeoLoading=null;});
  return bdGeoLoading;
}
async function resolveUnionGeo(unionValue){
  const wanted = geoNorm(String(unionValue || '').replace(/\bunion\s+parishad\b/ig,'').replace(/\bunion\b/ig,'').replace(/ইউনিয়ন\s*পরিষদ|ইউনিয়ন\s*পরিষদ|ইউনিয়ন|ইউনিয়ন/gi,''));
  if (!wanted) return null;
  const tree = await loadBangladeshGeo();
  if (!Array.isArray(tree)) return null;
  let best = null;
  for (const div of tree) {
    for (const district of (div?.districts || [])) {
      for (const upazila of (district?.upazilas || [])) {
        for (const u of (upazila?.unions || [])) {
          const n = geoNorm(u?.name);
          const bn = geoNorm(u?.bn_name);
          if (wanted === n || wanted === bn) return {union:u, upazila, district, division:div};
          if (!best && ((n && (n.includes(wanted) || wanted.includes(n))) || (bn && (bn.includes(wanted) || wanted.includes(bn))))) {
            best = {union:u, upazila, district, division:div};
          }
        }
      }
    }
  }
  return best;
}
async function applyUnionGeoFallback(data){
  if (!data || typeof data !== 'object') return data;
  const office = geoClean(data.registrationOffice);
  const fields = Array.isArray(data.allFields) ? data.allFields : [];
  const isUnion = /union\s*(parishad)?|ইউনিয়ন|ইউনিয়ন/i.test(office) || fields.some(r => /union|ইউনিয়ন|ইউনিয়ন/i.test(`${r?.label||''} ${r?.englishLabel||''}`));
  if (!isUnion) return data;

  let unionName = '';
  const unionRow = fields.find(r => /^(union|ইউনিয়ন|ইউনিয়ন)$/i.test(geoClean(r?.englishLabel || r?.label)) || /^(ইউনিয়ন|ইউনিয়ন)$/i.test(geoClean(r?.label)));
  if (unionRow) unionName = geoClean(unionRow.englishValue || unionRow.value);
  if (!unionName) unionName = office;
  const hit = await resolveUnionGeo(unionName);
  if (!hit) return data;

  const upEn = geoClean(hit.upazila?.name);
  const distEn = geoClean(hit.district?.name);
  const current = geoClean(data.upazilaPouroshavaUnion);
  const currentNorm = geoNorm(current);
  const pieces = [];
  if (upEn && !currentNorm.includes(geoNorm(upEn))) pieces.push(upEn);
  if (distEn && !currentNorm.includes(geoNorm(distEn))) pieces.push(distEn);
  // Only fill what is missing. Never overwrite an already populated value.
  if (!current && (upEn || distEn)) data.upazilaPouroshavaUnion = [upEn, distEn].filter(Boolean).join(' ');
  else if (pieces.length) data.upazilaPouroshavaUnion = [current, ...pieces].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  data.geoResolved = {source:'bangladesh-geo-json', union:geoClean(hit.union?.name || hit.union?.bn_name), upazila:upEn, district:distEn};
  return data;
}

app.get('/api/health',(req,res)=>res.json({ok:true,service:'BDRIS AutoFill',time:Date.now()}));
app.get('/api/runtime/browser',(req,res)=>res.json({ok:true,cacheDir:process.env.PUPPETEER_CACHE_DIR,serviceDir:__dirname,node:process.version}));

// Public lightweight health-check endpoint for uptime monitoring.
// Kept outside authentication so monitoring services can reach it.
app.get('/ping',(req,res)=>res.status(200).send('Server is active'));

// Git-tracked PDF Image library.
// Unlike the old data/ location, this folder is intentionally kept inside the
// project so Image + saved position can be committed to GitHub and survive
// Render deployments.
const PDF_IMAGE_DIR = path.join(__dirname, 'pdf-images');
const PDF_IMAGE_INDEX = path.join(PDF_IMAGE_DIR, 'library.json');
fs.mkdirSync(PDF_IMAGE_DIR, { recursive: true });
function loadPDFImageLibrary(){
  try { return JSON.parse(fs.readFileSync(PDF_IMAGE_INDEX,'utf8')); }
  catch(_){ return {images:[]}; }
}
function savePDFImageLibrary(store){ fs.writeFileSync(PDF_IMAGE_INDEX, JSON.stringify(store,null,2)); }
function safeImageName(name){ return String(name||'').trim().replace(/[\\/:*?"<>|]/g,'_').replace(/\s+/g,' ').slice(0,120); }
const DEFAULT_PDF_IMAGE_NAMES = ['জুন-০৭','জুন-০৮','জুন-০৯','উত্তর','চট্টগ্রাম সিটি zon-03','zon-2','zon-01','zon-05','union'];
let pdfImageStore = loadPDFImageLibrary();
if(!Array.isArray(pdfImageStore.images)) pdfImageStore={images:[]};
let changedDefaultImages=false;
for(const name of DEFAULT_PDF_IMAGE_NAMES){
  if(!pdfImageStore.images.some(x=>x.name===name)){
    pdfImageStore.images.push({id:crypto.randomBytes(12).toString('hex'),name,fileName:'',mimeType:'',createdAt:Date.now(),updatedAt:Date.now()});
    changedDefaultImages=true;
  }
}
if(changedDefaultImages) savePDFImageLibrary(pdfImageStore);
function pdfImageMeta(x){ return {id:x.id,name:x.name,fileName:x.fileName||'',mimeType:x.mimeType||'',hasImage:!!x.fileName,createdAt:x.createdAt,updatedAt:x.updatedAt,position:x.position&&typeof x.position==='object'?{x:Number(x.position.x),y:Number(x.position.y),z:Number(x.position.z),w:Number(x.position.w),h:Number(x.position.h)}:null}; }

function normalizePDFOfficeName(value){
  let s = String(value || '').trim();
  s = s.replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).toLowerCase();
  s = s.replace(/[‐‑‒–—]/g, '-').replace(/অঞ্চল/g, 'zone').replace(/জোন/g, 'zone');
  s = s.replace(/\bzon\b/g, 'zone');
  return s.replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
}
function extractPDFOfficeZone(value){
  const s = String(value || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).toLowerCase();
  const m = s.match(/(?:অঞ্চল|জোন|zon|zone)\s*[-_/ ]*\s*(\d{1,2})/i);
  return m ? `zone-${Number(m[1])}` : '';
}

// Full office identity matching: Zone number alone is never sufficient.
function scorePDFImageName(requestText, imageName){
  const request = normalizePDFOfficeName(requestText);
  const name = normalizePDFOfficeName(imageName);
  if(!request || !name) return -1;
  if(request === name) return 1000;
  if(request.includes(name)) return 900 + name.length;

  const rawName = String(imageName || '').toLowerCase();
  const rawRequest = String(requestText || '').toLowerCase();
  const zone = extractPDFOfficeZone(rawName);
  if(!zone || extractPDFOfficeZone(rawRequest) !== zone) return -1;
  const nameWithoutZone = normalizePDFOfficeName(rawName.replace(/(?:অঞ্চল|জোন|zon|zone)\s*[-_/ ]*\s*\d{1,2}/i, ''));
  const requestWithoutZone = normalizePDFOfficeName(rawRequest.replace(/(?:অঞ্চল|জোন|zon|zone)\s*[-_/ ]*\s*\d{1,2}/ig, ''));
  if(nameWithoutZone && requestWithoutZone && requestWithoutZone.includes(nameWithoutZone)) return 800 + nameWithoutZone.length;
  return -1;
}

app.get('/api/bot/pdf-image-match',(req,res)=>{
  const registeredOffice = String(req.query?.registeredOffice || '').trim();
  if(!registeredOffice) return res.json({ok:true,matched:false,image:null});
  const store = loadPDFImageLibrary();
  const images = Array.isArray(store.images) ? store.images.filter(x => x?.fileName) : [];
  let best = null, bestScore = -1;
  for(const image of images){
    const score = scorePDFImageName(registeredOffice, image.name);
    if(score > bestScore){ best = image; bestScore = score; }
  }
  const matched = !!best && bestScore >= 800;
  return res.json({ok:true,matched,image:matched ? pdfImageMeta(best) : null});
});
function newToken(){return crypto.randomBytes(32).toString('hex');}
function authUser(req){const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');const session=authSessions.get(token);if(!session)return null;if(Date.now()-session.createdAt>7*24*60*60*1000){authSessions.delete(token);return null;}return session;}
app.post('/api/auth/login',(req,res)=>{
  const {username,password,accessToken,deviceId,userId,auth}=req.body||{};
  if(!username||!password||!deviceId) return res.status(400).json({ok:false,error:'Username, password এবং device তথ্য প্রয়োজন।'});
  let user=null;
  if(accessToken) user=authStore.users.find(u=>u.accessToken===accessToken);
  if(!user&&userId) user=authStore.users.find(u=>u.id===String(userId));
  if(!user&&auth){const r=openUserPayload(auth);if(r&&(!accessToken||r.accessToken===accessToken)&&(!userId||r.id===String(userId||r.id))&&r.username===username&&r.enabled!==false&&r.passwordHash===hashPassword(password)){user={...r,deviceId:'',lastLoginAt:null,balance:Number(r.balance)||0};const i=authStore.users.findIndex(u=>u.id===user.id);if(i>=0)authStore.users[i]=user;else authStore.users.push(user);saveAuthStore(authStore);}}
  if(!user) user=authStore.users.find(u=>u.username===username);
  if(!user||!user.enabled) return res.status(403).json({ok:false,error:'এই User account সক্রিয় নেই।'});
  if(user.username!==username||user.passwordHash!==hashPassword(password)) return res.status(401).json({ok:false,error:'Username বা Password ভুল।'});
  if(user.deviceId&&user.deviceId!==deviceId) return res.status(403).json({ok:false,error:'এই User account অন্য একটি device-এর সাথে যুক্ত আছে।'});
  if(!user.deviceId) user.deviceId=deviceId;
  user.lastLoginAt=Date.now(); saveAuthStore(authStore);
  const token=newToken();
  authSessions.set(token,{kind:'user',userId:user.id,username:user.username,name:user.name||'',accessToken:user.accessToken,createdAt:Date.now()});
  res.json({ok:true,token,auth:sealUserPayload(user),balance:Number(user.balance)||0,user:{id:user.id,username:user.username,name:user.name||''}});
});
app.post('/api/auth/admin-login',(req,res)=>{const {username,password}=req.body||{};if(username!==authStore.admin.username||hashPassword(password||'')!==authStore.admin.passwordHash)return res.status(401).json({ok:false,error:'Admin username বা password ভুল।'});const token=newToken();authSessions.set(token,{kind:'admin',username,createdAt:Date.now()});res.json({ok:true,token});});
function requireAuth(req,res,next){
  // LOCAL DIRECT MODE: never require a user account for the main local application.
  // Admin endpoints are still protected by requireAdmin.
  if (LOCAL_DIRECT_MODE) {
    req.auth={kind:'local',userId:'local',username:'local',name:'Local User',accessToken:'LOCAL',createdAt:Date.now()};
    return next();
  }
  const session=authUser(req);
  if(!session) return res.status(401).json({ok:false,error:'Login required.'});
  req.auth=session;
  next();
}
function requireAdmin(req,res,next){const session=authUser(req);if(!session||session.kind!=='admin')return res.status(403).json({ok:false,error:'Admin access required.'});req.auth=session;next();}
app.get('/api/auth/me',requireAuth,(req,res)=>res.json({ok:true,session:req.auth}));app.get('/api/balance',requireAuth,(req,res)=>res.json({ok:true,balance:0,charged:0,local:true}));
app.post('/api/balance/charge',requireAuth,(req,res)=>res.json({ok:true,balance:0,charged:0,local:true}));

app.get('/api/admin/users',requireAdmin,(req,res)=>res.json({ok:true,users:authStore.users.map(u=>{const {passwordHash,...safe}=u;safe.auth=sealUserPayload(u);return safe;})}));
app.post('/api/admin/users',requireAdmin,(req,res)=>{const {username,password,name=''}=req.body||{};if(!username||!password)return res.status(400).json({ok:false,error:'Username এবং password দিন।'});if(authStore.users.some(u=>u.username===username))return res.status(409).json({ok:false,error:'Username already exists.'});const user={id:newToken().slice(0,16),username,name,passwordHash:hashPassword(password),accessToken:newToken(),enabled:true,deviceId:'',createdAt:Date.now(),lastLoginAt:null,balance:0};authStore.users.push(user);saveAuthStore(authStore);const {passwordHash,...safe}=user;res.json({ok:true,user:safe,link:`?access=${user.accessToken}&uid=${encodeURIComponent(user.id)}&auth=${encodeURIComponent(sealUserPayload(user))}`});});
app.patch('/api/admin/users/:id',requireAdmin,(req,res)=>{const user=authStore.users.find(u=>u.id===req.params.id);if(!user)return res.status(404).json({ok:false,error:'User not found.'});if(typeof req.body.enabled==='boolean')user.enabled=req.body.enabled;if(req.body.resetDevice)user.deviceId='';if(req.body.newPassword)user.passwordHash=hashPassword(req.body.newPassword);if(req.body.setBalance!==undefined){const n=Number(req.body.setBalance);if(!Number.isFinite(n)||n<0)return res.status(400).json({ok:false,error:'Invalid balance.'});user.balance=Math.round(n*100)/100;}if(req.body.addBalance!==undefined){const n=Number(req.body.addBalance);if(!Number.isFinite(n))return res.status(400).json({ok:false,error:'Invalid balance amount.'});user.balance=Math.round(((Number(user.balance)||0)+n)*100)/100;}saveAuthStore(authStore);const {passwordHash,...safe}=user;safe.auth=sealUserPayload(user);res.json({ok:true,user:safe});});
app.delete('/api/admin/users/:id',requireAdmin,(req,res)=>{const i=authStore.users.findIndex(u=>u.id===req.params.id);if(i<0)return res.status(404).json({ok:false,error:'User not found.'});authStore.users.splice(i,1);saveAuthStore(authStore);res.json({ok:true});});
app.use('/api',(req,res,next)=>{if(req.path.startsWith('/auth/'))return next();return requireAuth(req,res,next);});


/* =========================================================
   SHARED PDF IMAGE LIBRARY
========================================================= */

// Minimal ZIP writer (store method) so "Prepare for GitHub" needs no extra npm package.
function crc32Buffer(buf){
  let c=0xffffffff;
  for(const b of buf){ c ^= b; for(let k=0;k<8;k++) c=(c>>>1)^((c&1)?0xedb88320:0); }
  return (c^0xffffffff)>>>0;
}
function zipLocalFile(nameBuf,data,offset){
  const crc=crc32Buffer(data), size=data.length;
  const h=Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50,0); h.writeUInt16LE(20,4); h.writeUInt16LE(0x0800,6);
  h.writeUInt16LE(0,8); h.writeUInt16LE(0,10); h.writeUInt16LE(0,12);
  h.writeUInt32LE(crc,14); h.writeUInt32LE(size,18); h.writeUInt32LE(size,22);
  h.writeUInt16LE(nameBuf.length,26); h.writeUInt16LE(0,28);
  return Buffer.concat([h,nameBuf,data]);
}
function zipCentralFile(nameBuf,data,offset){
  const crc=crc32Buffer(data), size=data.length;
  const h=Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50,0); h.writeUInt16LE(20,4); h.writeUInt16LE(20,6); h.writeUInt16LE(0x0800,8);
  h.writeUInt16LE(0,10); h.writeUInt16LE(0,12); h.writeUInt16LE(0,14);
  h.writeUInt32LE(crc,16); h.writeUInt32LE(size,20); h.writeUInt32LE(size,24);
  h.writeUInt16LE(nameBuf.length,28); h.writeUInt16LE(0,30); h.writeUInt16LE(0,32);
  h.writeUInt16LE(0,34); h.writeUInt16LE(0,36); h.writeUInt32LE(0,38); h.writeUInt32LE(offset,42);
  return Buffer.concat([h,nameBuf]);
}
function makePDFImageGitHubZip(){
  const store=loadPDFImageLibrary();
  const files=[];
  const library=Buffer.from(JSON.stringify(store,null,2)+'\n','utf8');
  files.push({name:'pdf-images/library.json',data:library});
  for(const image of (store.images||[])){
    if(!image.fileName) continue;
    const fileName=path.basename(image.fileName);
    const fp=path.join(PDF_IMAGE_DIR,fileName);
    if(fs.existsSync(fp)) files.push({name:'pdf-images/'+fileName,data:fs.readFileSync(fp)});
  }
  const parts=[], central=[]; let offset=0;
  for(const f of files){
    const nb=Buffer.from(f.name,'utf8'); const local=zipLocalFile(nb,f.data,offset);
    parts.push(local); central.push(zipCentralFile(nb,f.data,offset)); offset+=local.length;
  }
  const centralBuf=Buffer.concat(central); const centralOffset=offset;
  const eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0); eocd.writeUInt16LE(0,4); eocd.writeUInt16LE(0,6);
  eocd.writeUInt16LE(files.length,8); eocd.writeUInt16LE(files.length,10);
  eocd.writeUInt32LE(centralBuf.length,12); eocd.writeUInt32LE(centralOffset,16); eocd.writeUInt16LE(0,20);
  return Buffer.concat([...parts,centralBuf,eocd]);
}

app.get('/api/pdf-images/export', (req,res)=>{
  try{
    const zip=makePDFImageGitHubZip();
    res.set('Content-Type','application/zip');
    res.set('Content-Disposition','attachment; filename=BDRIS_PDF_IMAGES_GITHUB_READY.zip');
    res.set('Content-Length',String(zip.length));
    res.send(zip);
  }catch(e){ res.status(500).json({ok:false,error:'GitHub bundle তৈরি করা যায়নি: '+e.message}); }
});

app.get('/api/pdf-images', (req,res)=>{
  res.set('Cache-Control','no-store');
  const store=loadPDFImageLibrary();
  res.json({ok:true,images:(store.images||[]).map(pdfImageMeta)});
});

app.post('/api/pdf-images', (req,res)=>{
  const {name,dataUrl}=req.body||{};
  const cleanName=safeImageName(name);
  if(!cleanName) return res.status(400).json({ok:false,error:'Image-এর নাম দিন।'});
  let store=loadPDFImageLibrary();
  const requestedId = String(req.body?.id || '').trim();
  let image = requestedId ? store.images.find(x=>x.id===requestedId) : null;
  if(!image) image=store.images.find(x=>x.name===cleanName);
  if(!image){
    image={id:crypto.randomBytes(12).toString('hex'),name:cleanName,fileName:'',mimeType:'',createdAt:Date.now(),updatedAt:Date.now()};
    store.images.push(image);
  }
  if(!dataUrl){ savePDFImageLibrary(store); return res.json({ok:true,image:pdfImageMeta(image),needsUpload:!image.fileName}); }
  const match=String(dataUrl).match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
  if(!match) return res.status(400).json({ok:false,error:'শুধু PNG, JPG/JPEG অথবা WEBP image upload করা যাবে।'});
  const mime=match[1].toLowerCase()==='image/jpg'?'image/jpeg':match[1].toLowerCase();
  const buffer=Buffer.from(match[2],'base64');
  if(!buffer.length || buffer.length>12*1024*1024) return res.status(400).json({ok:false,error:'Image সর্বোচ্চ 12 MB হতে পারবে।'});
  const ext=mime==='image/png'?'png':mime==='image/webp'?'webp':'jpg';
  const fileName=image.id+'.'+ext;
  for(const ext2 of ['png','jpg','webp']){ const old=path.join(PDF_IMAGE_DIR,image.id+'.'+ext2); if(old!==path.join(PDF_IMAGE_DIR,fileName)) try{fs.unlinkSync(old)}catch(_){} }
  fs.writeFileSync(path.join(PDF_IMAGE_DIR,fileName),buffer);
  image.fileName=fileName; image.mimeType=mime; image.updatedAt=Date.now();
  savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});

app.patch('/api/pdf-images/:id/position', (req,res)=>{
  let store=loadPDFImageLibrary();
  const image=store.images.find(x=>x.id===req.params.id);
  if(!image) return res.status(404).json({ok:false,error:'Image পাওয়া যায়নি।'});
  const n=(v,def,min,max)=>{ const q=Number(v); return Number.isFinite(q)?Math.max(min,Math.min(max,q)):def; };
  image.position={
    x:n(req.body?.x,105,0,210),
    y:n(req.body?.y,247,0,297),
    z:n(req.body?.z,100,50,300),
    w:n(req.body?.w,24,4,80),
    h:n(req.body?.h,10,3,40)
  };
  image.updatedAt=Date.now();
  savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});

app.patch('/api/pdf-images/:id', (req,res)=>{
  const requested=safeImageName(req.body?.name);
  if(!requested) return res.status(400).json({ok:false,error:'নতুন Image-এর নাম দিন।'});
  let store=loadPDFImageLibrary();
  const image=store.images.find(x=>x.id===req.params.id);
  if(!image) return res.status(404).json({ok:false,error:'Image পাওয়া যায়নি।'});
  const duplicate=store.images.find(x=>x.name===requested && x.id!==image.id);
  if(duplicate) return res.status(409).json({ok:false,error:'এই নামে আরেকটি Image আগে থেকেই আছে।'});
  image.name=requested; image.updatedAt=Date.now();
  savePDFImageLibrary(store);
  res.json({ok:true,image:pdfImageMeta(image)});
});

app.get('/api/pdf-images/:id', (req,res)=>{
  res.set('Cache-Control','no-store');
  const store=loadPDFImageLibrary();
  const image=(store.images||[]).find(x=>x.id===req.params.id);
  if(!image) return res.status(404).json({ok:false,error:'Image পাওয়া যায়নি।'});
  if(!image.fileName) return res.status(404).json({ok:false,error:'এই নামের জন্য এখনো Image upload করা হয়নি।'});
  const filePath=path.join(PDF_IMAGE_DIR,image.fileName);
  if(!fs.existsSync(filePath)) return res.status(404).json({ok:false,error:'Image file পাওয়া যায়নি।'});
  if(String(req.query.raw||'')==='1') return res.type(image.mimeType||'image/jpeg').sendFile(filePath);
  const data=fs.readFileSync(filePath).toString('base64');
  res.json({ok:true,id:image.id,name:image.name,updatedAt:image.updatedAt,mimeType:image.mimeType||'image/jpeg',dataUrl:`data:${image.mimeType||'image/jpeg'};base64,${data}`});
});

const browserLaunchOptions = {
    headless: true,
    args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
    ]
};

// Puppeteer 25 may expose executablePath() as a Promise in some environments.
// Resolve it before passing it to launch(), otherwise Chromium receives
// "[object Promise]" as the executable path.
async function launchBrowser() {
    const cacheDir = path.join(__dirname, '.cache', 'puppeteer');
    process.env.PUPPETEER_CACHE_DIR = cacheDir;
    const candidates = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_PATH,
        process.env.CHROMIUM_PATH,
        process.platform === 'win32' ? path.join(process.env.PROGRAMFILES || 'C:\\Program Files','Google','Chrome','Application','chrome.exe') : null,
        process.platform === 'win32' ? path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)','Google','Chrome','Application','chrome.exe') : null,
        '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
    ].filter(Boolean);
    let executablePath = candidates.find(p => typeof p === 'string' && fs.existsSync(p)) || null;
    if (!executablePath) {
        try {
            const resolved = await puppeteer.executablePath();
            if (typeof resolved === 'string' && resolved && fs.existsSync(resolved)) executablePath = resolved;
        } catch (_) {}
    }
    const options = { ...browserLaunchOptions };
    if (executablePath) options.executablePath = executablePath;
    try {
        return await puppeteer.launch(options);
    } catch (firstError) {
        if (executablePath) {
            try { return await puppeteer.launch({ ...browserLaunchOptions }); } catch (_) {}
        }
        throw new Error('Chrome/Chromium could not be started. Install Chrome or run `npx puppeteer browsers install chrome`. Original error: ' + (firstError?.message || firstError));
    }
}

async function findFirst(page, selectors, timeout = 10000) {
    // Check all candidate selectors in one browser-side poll instead of waiting
    // sequentially for every selector. This avoids several 5-10s waits when BDRIS
    // changes an element id/name.
    try {
        const found = await page.waitForFunction((sels) => {
            for (const selector of sels) {
                try {
                    const el = document.querySelector(selector);
                    if (el) return selector;
                } catch (_) {}
            }
            return false;
        }, { timeout, polling: 100 }, selectors);
        const selector = await found.jsonValue();
        if (!selector) return null;
        const element = await page.$(selector);
        return element ? { element, selector } : null;
    } catch (_) {
        return null;
    }
}

// Use one warm Chromium process for both BDRIS lookup and PDF rendering.
// Starting two separate Chrome processes on Render Free wastes memory and makes
// the first Certificate Preview unnecessarily slow.
let sharedBrowser = null;
let sharedBrowserPromise = null;
async function getSharedBrowser() {
    if (sharedBrowser) {
        try { if (sharedBrowser.connected) return sharedBrowser; } catch (_) {}
        sharedBrowser = null;
    }
    if (sharedBrowserPromise) return sharedBrowserPromise;
    sharedBrowserPromise = (async()=>{
        try {
            sharedBrowser = await launchBrowser();
            return sharedBrowser;
        } finally {
            sharedBrowserPromise = null;
        }
    })();
    return sharedBrowserPromise;
}
async function getSharedPDFBrowser() { return getSharedBrowser(); }
async function getSharedBDRISBrowser() { return getSharedBrowser(); }

async function setInputValue(element, value) {
    await element.evaluate((input, nextValue) => {
        const descriptor =
            Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value'
            );

        if (descriptor && descriptor.set) {
            descriptor.set.call(input, nextValue);
        } else {
            input.value = nextValue;
        }

        input.dispatchEvent(
            new Event('input', { bubbles: true })
        );

        input.dispatchEvent(
            new Event('change', { bubbles: true })
        );
    }, value);
}


/* =========================================================
   PDF GENERATE
========================================================= */



app.post('/api/generate-pdf', async (req, res) => {
    const { html } = req.body;

    if (!html) {
        return res.status(400).json({
            ok: false,
            error: 'HTML content required'
        });
    }

    let browser;
    let page;

    try {
        // Reuse a warm Chromium process. Starting Chrome for every preview was
        // the main source of the noticeable delay on Render.
        browser = await getSharedPDFBrowser();
        page = await browser.newPage();

        // PDF print uses CSS A4 dimensions; a large deviceScaleFactor is not
        // required and only adds rasterization work. Keep text/SVG vector and
        // let the source image determine image quality.
        await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1 });

        await page.setContent(html, {
            waitUntil: 'domcontentloaded'
        });

        // The generated HTML embeds the exact Bengali font as a data URL, so
        // one font-readiness wait is enough; four separate font.load() calls
        // were unnecessary work on every preview.
        await page.evaluate(async () => {
            if (document.fonts && document.fonts.ready) await document.fonts.ready;
        });

        await page.emulateMediaType('print');

        const pdf = await page.pdf({
            printBackground: true,
            preferCSSPageSize: true,
            scale: 1,
            margin: {
                top: '0mm',
                bottom: '0mm',
                left: '0mm',
                right: '0mm'
            }
        });

        // Keep Puppeteer's native PDF output. Text and SVG remain vector.
        // The certificate background is supplied as a 300-DPI high-quality JPEG
        // to keep the downloaded PDF compact without rasterizing the text.
        // If the native PDF is below 550 KB, harmless PDF comment padding is
        // added before %%EOF so the downloaded file is approximately 550 KB.
        // This padding does not change the certificate content.
        const TARGET_PDF_BYTES = 550 * 1024;
        let finalPdf = Buffer.from(pdf);
        if (finalPdf.length < TARGET_PDF_BYTES) {
            const eof = finalPdf.lastIndexOf(Buffer.from('%%EOF'));
            if (eof > 0) {
                const needed = TARGET_PDF_BYTES - finalPdf.length;
                const prefix = Buffer.from('% BDRIS quality-size padding\n');
                const chunks = [];
                let remaining = needed;
                while (remaining > 0) {
                    const n = Math.min(remaining, prefix.length);
                    chunks.push(prefix.subarray(0, n));
                    remaining -= n;
                }
                finalPdf = Buffer.concat([finalPdf.subarray(0, eof), ...chunks, finalPdf.subarray(eof)]);
            }
        }

        await page.close().catch(() => {});

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'inline; filename=Birth_Certificate.pdf',
            'Content-Length': String(finalPdf.length),
            'Cache-Control': 'no-store'
        });
        res.status(200).send(finalPdf);

    } catch (err) {

        if (page) await page.close().catch(() => {});

        res.status(500).json({
            ok: false,
            error: err.message
        });
    }
});


/* =========================================================
   STEP 1
   BDRIS OPEN + BRN + DOB + CAPTCHA
========================================================= */

app.post('/api/init-search', async (req, res) => {

    const { brn, dob } = req.body;

    if (!brn || !dob) {
        return res.status(400).json({
            ok: false,
            error: 'BRN এবং জন্ম তারিখ প্রদান করুন।'
        });
    }

    let browser;
    let page;

    try {

        browser = await getSharedBDRISBrowser();

        page = await browser.newPage();

        await page.goto(
            'https://everify.bdris.gov.bd/',
            {
                waitUntil: 'domcontentloaded',
                timeout: 30000
            }
        );

        // Do not wait for a generic input. The CAPTCHA selector below is the only
        // element we actually need, so the search can continue as soon as the
        // eVerify page exposes it.

        /* BRN */

        const brnField = await findFirst(page, [

            '#ubrn',

            '#RegistrationNumber',

            'input[name="RegistrationNumber"]',

            'input[name="UBRN"]',

            'input[maxlength="17"]',

            'input[id*="Registration"]'

        ]);


        /* DOB */

        const dobField = await findFirst(page, [

            '#BirthDate',

            '#RecordDateOfBirth',

            'input[name="BirthDate"]',

            'input[name="RecordDateOfBirth"]',

            'input[type="date"]',

            'input[id*="DateOfBirth"]'

        ]);


        if (!brnField || !dobField) {

            await page.close().catch(() => {});

            const missing = [

                !brnField && 'BRN',

                !dobField && 'জন্ম তারিখ'

            ]
                .filter(Boolean)
                .join(' ও ');

            return res.status(500).json({
                ok: false,
                error:
                    `BDRIS-এর ${missing} field পাওয়া যায়নি।`
            });
        }


        await setInputValue(
            brnField.element,
            brn
        );

        await setInputValue(
            dobField.element,
            dob
        );


        /* CAPTCHA */

        const captcha = await findFirst(page, [

            '#CaptchaImage',

            '#captchaImage',

            'img[id*="captcha" i]',

            'img[src*="captcha" i]',

            'img[alt*="captcha" i]'

        ], 5000);


        if (!captcha) {

            await page.close().catch(() => {});

            return res.status(500).json({
                ok: false,
                error:
                    'BDRIS-এর captcha ইমেজ পাওয়া যায়নি।'
            });
        }


        // CAPTCHA image can exist in the DOM a moment before it gets a real
        // layout box. Puppeteer throws `Node has 0 width` when screenshot() is
        // called during that short window. Wait only until the image is loaded
        // and has a non-zero box, then retry once if the layout changes.
        const captchaReady = await page.waitForFunction(() => {
            const candidates = [
                document.querySelector('#CaptchaImage'),
                document.querySelector('#captchaImage'),
                document.querySelector('img[id*="captcha" i]'),
                document.querySelector('img[src*="captcha" i]'),
                document.querySelector('img[alt*="captcha" i]')
            ].filter(Boolean);
            return candidates.some(img => {
                const rect = img.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0 &&
                    (img.complete === undefined || img.complete || img.naturalWidth > 0);
            });
        }, { timeout: 5000, polling: 50 }).catch(() => null);

        if (!captchaReady) {
            throw new Error('BDRIS-এর captcha ইমেজটি সঠিকভাবে render হয়নি। আবার চেষ্টা করুন।');
        }

        let captchaBase64;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const box = await captcha.element.boundingBox();
                if (!box || box.width <= 0 || box.height <= 0) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                    continue;
                }
                captchaBase64 = await captcha.element.screenshot({
                    encoding: 'base64'
                });
                if (captchaBase64) break;
            } catch (err) {
                if (attempt === 2) throw err;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }

        if (!captchaBase64) {
            throw new Error('BDRIS-এর captcha ইমেজ পাওয়া গেল না। আবার চেষ্টা করুন।');
        }


        const sessionId =
            crypto.randomUUID();


        sessions.set(
            sessionId,
            {
                browser,
                page,
                brn: String(brn).trim(),
                dob
            }
        );


        /* 3 মিনিট session */

        setTimeout(() => {

            if (sessions.has(sessionId)) {

                const session =
                    sessions.get(sessionId);

                session.page
                    .close()
                    .catch(() => {});

                sessions.delete(sessionId);
            }

        }, 3 * 60 * 1000);


        res.json({

            ok: true,

            sessionId,

            captchaImage:
                `data:image/png;base64,${captchaBase64}`

        });


    } catch (err) {

        if (browser) {
            if (page) await page.close().catch(() => {});
        }

        res.status(500).json({
            ok: false,
            error: err.message
        });
    }
});


/* =========================================================
   STEP 2
   CAPTCHA SUBMIT + DATA EXTRACTION
========================================================= */


/* =========================================================
   GEO DEBUG REPORT - browser -> CMD diagnostic bridge
   Does not change autofill logic. It only reports why the
   District/Upazila field did or did not reach the DOM.
========================================================= */
app.post('/api/debug-geo', async (req, res) => {
    try {
        const d = req.body || {};
        const mark = (v) => {
            try { return JSON.stringify(v, null, 2); } catch (_) { return String(v); }
        };
        console.log('\n================ GEO DEBUG =================');
        console.log('[GEO][CLIENT] source:', d.source || 'unknown');
        console.log('[EVERIFY][LOCATION] Location Of the Registered Office:', d.registerOfficeLocation || 'EMPTY');
        console.log('[EVERIFY][LOCATION] Registration Office:', d.registrationOffice || 'EMPTY');
        console.log('[GEO][CLIENT] permanentAddressEn:', d.permanentAddressEn || 'EMPTY');
        console.log('[GEO][CLIENT] permanentAddressBn:', d.permanentAddressBn || 'EMPTY');
        console.log('[GEO][CLIENT] verifyGeo:', mark(d.verifyGeo || null));
        console.log('[GEO][CLIENT] resolved.upazilaPouroshavaUnion:', d.resolvedValue || 'EMPTY');
        console.log('[GEO][CLIENT] DOM field exists:', !!d.domFieldExists);
        console.log('[GEO][CLIENT] DOM value BEFORE:', d.domBefore || 'EMPTY');
        console.log('[GEO][CLIENT] DOM value AFTER :', d.domAfter || 'EMPTY');
        console.log('[GEO][CLIENT] matching allFields:', mark(d.matchingRows || []));
        if (!d.domFieldExists) console.log('[GEO][FAIL] HTML target #in_upazilaPouroshavaUnion পাওয়া যায়নি।');
        else if (!d.resolvedValue) console.log('[GEO][FAIL] Backend response-এ upazilaPouroshavaUnion EMPTY।');
        else if (d.domAfter !== d.resolvedValue) console.log('[GEO][FAIL] Value response থেকে DOM-এ বসেনি।');
        else console.log('[GEO][OK] District/Upazila value DOM-এ successfully বসেছে।');
        console.log('=============== END GEO DEBUG ===============\n');
        res.json({ ok: true });
    } catch (err) {
        console.error('[GEO][DEBUG ERROR]', err.message);
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/submit-captcha', async (req, res) => {

    const {
        sessionId,
        captcha
    } = req.body;


    if (!sessions.has(sessionId)) {

        return res.status(400).json({

            ok: false,

            error:
                'সেশন এক্সপায়ার হয়ে গেছে। আবার চেষ্টা করুন।'

        });
    }


    const {
        browser,
        page,
        brn: sessionBrn,
        dob: sessionDob
    } = sessions.get(sessionId);


    try {

        // CAPTCHA submission always uses the same eVerify page/session that
        // produced the CAPTCHA. This keeps the source consistent and avoids
        // waiting on an unrelated optional birth-get service.

        /* CAPTCHA INPUT */

        const captchaField =
            await findFirst(page, [

                '#CaptchaInputText',

                '#CaptchaText',

                'input[name="CaptchaInputText"]',

                'input[name="CaptchaText"]',

                'input[id*="Captcha" i]',

                'input[name*="captcha" i]'

            ]);


        if (!captchaField) {

            throw new Error(
                'BDRIS-এর captcha input field পাওয়া যায়নি।'
            );
        }


        await setInputValue(
            captchaField.element,
            captcha
        );


        /* SEARCH BUTTON */

        const clicked =
            await page.evaluate(() => {

                const candidates =
                    [
                        ...document.querySelectorAll(
                            'button, input[type="submit"], input[type="button"]'
                        )
                    ];


                const button =
                    candidates.find(element => {

                        const text =
                            `${element.innerText || ''} ${element.value || ''}`
                                .toLowerCase();

                        return (

                            element.id === 'btnSearch' ||

                            element.id === 'btnVerify' ||

                            /search|verify|সার্চ|যাচাই/
                                .test(text)

                        );

                    }) || candidates[0];


                if (!button) {
                    return false;
                }


                button.click();

                return true;

            });


        if (!clicked) {

            throw new Error(
                'BDRIS-এর search button পাওয়া যায়নি।'
            );
        }


        /* RESULT LOAD — FAST / AJAX FRIENDLY */
        // BDRIS can return the result through navigation OR AJAX. Waiting for
        // networkidle2 and then waiting for two exact table rows caused a hard
        // 20-second timeout even when the CAPTCHA was correct. Detect any real
        // result/error signal first, then let the extractor decide what fields
        // are actually available.
        await Promise.race([
            page.waitForNavigation({
                waitUntil: 'domcontentloaded',
                timeout: 8000
            }).catch(() => {}),

            page.waitForFunction(() => {
                const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
                const html = document.documentElement?.innerHTML || '';
                const hasRows = document.querySelectorAll('table tr').length > 1;
                const hasResultContainer = !!document.querySelector('#result, .result, .details, [class*="result" i], [id*="result" i]');
                const hasKnownResult = /নিবন্ধিত ব্যক্তির নাম|পিতার নাম|মাতার নাম|registered person|father.?s name|mother.?s name/i.test(text);
                const hasCaptchaError = /captcha|ক্যাপচা|invalid|incorrect|সঠিক নয়|সঠিক নয়|ভুল কোড|verification failed/i.test(text);
                return hasRows || hasResultContainer || hasKnownResult || hasCaptchaError || /certificate\/verify/i.test(html);
            }, { timeout: 8000, polling: 100 }).catch(() => {})
        ]);

        // Give a fast AJAX response a very small settling window. This is not a
        // fixed 20-second wait and does not block on unrelated network requests.
        await new Promise(resolve => setTimeout(resolve, 150));

        // BDRIS sometimes renders the result table in stages. Do a short,
        // targeted poll for the parent rows/nationality values so extraction
        // does not race the AJAX-rendered data.
        await page.waitForFunction(() => {
            const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
            const norm = v => clean(v).replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
            const targets = [
                norm('পিতার নাম'), norm("Father's Name"),
                norm('পিতার জাতীয়তা'), norm('পিতার জাতীয়তা'), norm("Father's Nationality"),
                norm('মাতার নাম'), norm("Mother's Name"),
                norm('মাতার জাতীয়তা'), norm('মাতার জাতীয়তা'), norm("Mother's Nationality")
            ];
            const rows = [...document.querySelectorAll('table tr')];
            let found = 0;
            for (const row of rows) {
                const cells = [...row.querySelectorAll('td,th')].map(c => clean(c.textContent));
                if (cells.length < 2) continue;
                const ns = cells.map(norm);
                if (ns.some(x => targets.includes(x))) {
                    const labelIndexes = ns.map((x,i) => targets.includes(x) ? i : -1).filter(i => i >= 0);
                    if (labelIndexes.some(i => cells.slice(i + 1).some(v => v))) found++;
                }
            }
            return found >= 4;
        }, { timeout: 2500, polling: 75 }).catch(() => {});

        /* RESULT CHECK */
        const pageSignal = await page.evaluate(() => {
            const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
            return {
                text,
                hasRows: document.querySelectorAll('table tr').length > 1,
                hasKnownResult: /নিবন্ধিত ব্যক্তির নাম|পিতার নাম|মাতার নাম|registered person|father.?s name|mother.?s name/i.test(text),
                hasCaptchaError: /captcha|ক্যাপচা|invalid|incorrect|সঠিক নয়|সঠিক নয়|ভুল কোড|verification failed/i.test(text)
            };
        }).catch(() => ({text:'',hasRows:false,hasKnownResult:false,hasCaptchaError:false}));

        if (pageSignal.hasCaptchaError && !pageSignal.hasKnownResult && !pageSignal.hasRows) {
            throw new Error('CAPTCHA সঠিক হয়নি অথবা BDRIS যাচাই সম্পন্ন করতে পারেনি। নতুন CAPTCHA নিয়ে আবার চেষ্টা করুন।');
        }


        /* =====================================================
           MAIN EXTRACTION
        ===================================================== */

        const data = await page.evaluate(() => {


            function clean(value) {

                // Browser page.evaluate must return serializable values. If a future
                // extractor accidentally produces a Promise-like object, never expose
                // its default string representation as "[object Promise]".
                if (value && typeof value === 'object' && typeof value.then === 'function') {
                    return '';
                }

                return String(
                    value ?? ''
                )
                    .replace(/\s+/g, ' ')
                    .trim();

            }


            // Browser-context cleaner for Bangla and English names.
            // Remove only trailing backtick/apostrophe; preserve internal apostrophes.
            function cleanPersonNameValue(value) {
                return String(value ?? '')
                    .replace(/\s{2,}/g, ' ')
                    .trim()
                    .replace(/[`']+$/g, '')
                    .trim();
            }


            function norm(value) {

                return clean(value)
                    .toLowerCase()
                    .replace(
                        /[^a-z0-9\u0980-\u09ff]+/g,
                        ''
                    );

            }


            /* সব table row */

            const rows =
                [
                    ...document.querySelectorAll(
                        'table tr'
                    )
                ];


            const records = [];


            /*
             BDRIS-এর detail row:

             বাংলা Label
             বাংলা Value
             English Label
             English Value
            */

            for (const row of rows) {

                const cells =
                    [
                        ...row.querySelectorAll(
                            'td, th'
                        )
                    ].map(cell =>
                        clean(cell.textContent)
                    );


                if (cells.length >= 4) {
                    records.push({
                        label: cells[0],
                        value: cells[1],
                        englishLabel: cells[2],
                        englishValue: cells[3]
                    });
                } else if (cells.length >= 2) {
                    // Some BDRIS responses briefly render 2/3-cell rows. Keep
                    // those rows as a fallback instead of discarding them.
                    records.push({
                        label: cells[0] || '',
                        value: cells[1] || '',
                        englishLabel: cells[2] || '',
                        englishValue: cells[3] || ''
                    });
                }

            }


            /*
             সবচেয়ে গুরুত্বপূর্ণ অংশ:

             একই row থেকে বাংলা + English
             value নেওয়া হচ্ছে।
            */

            function findRow(
                bengaliLabel,
                englishLabel
            ) {

                const bn =
                    norm(bengaliLabel);

                const en =
                    norm(englishLabel);


                return records.find(row => {
                    return norm(row.label) === bn && norm(row.englishLabel) === en;
                }) || records.find(row => {
                    const rbn = norm(row.label);
                    const ren = norm(row.englishLabel);
                    return (rbn === bn && ren.includes(en)) || (rbn.includes(bn) && ren === en);
                }) || null;

            }


            /* ============================
               PERSON NAME
            ============================ */

            const person =
                findRow(
                    'নিবন্ধিত ব্যক্তির নাম',
                    'Registered Person Name'
                );


            /* ============================
               FATHER
            ============================ */

            const fatherName =
                findRow(
                    'পিতার নাম',
                    "Father's Name"
                );


            const fatherNationality =
                findRow(
                    'পিতার জাতীয়তা',
                    "Father's Nationality"
                )
                ||
                findRow(
                    'পিতার জাতীয়তা',
                    "Father's Nationality"
                );


            /* ============================
               MOTHER
            ============================ */

            const motherName =
                findRow(
                    'মাতার নাম',
                    "Mother's Name"
                );


            const motherNationality =
                findRow(
                    'মাতার জাতীয়তা',
                    "Mother's Nationality"
                )
                ||
                findRow(
                    'মাতার জাতীয়তা',
                    "Mother's Nationality"
                );


            /* ============================
               PLACE OF BIRTH
            ============================ */

            const pob =
                findRow(
                    'জন্মস্থান',
                    'Place of Birth'
                );


            /* ============================
               RESULT
            ============================ */

            // DEBUG ONLY: capture the exact eVerify
            // "Location of the Register office" text from the rendered page.
            // This is intentionally kept separate from the existing autofill logic
            // so the diagnostic cannot change what the app fills.
            const eVerifyRawText = String(document.body?.innerText || document.documentElement?.innerText || '');
            const eVerifyVisibleText = clean(eVerifyRawText);
            let registerOfficeLocation = '';
            const locationPatterns = [
                /Location\s+of\s+the\s+Register(?:ed)?\s+office\s*[:：]\s*([\s\S]*?)(?=everify\.bdris\.gov\.bd\s+is\s+the\s+official|Back\s+to\s+Previous\s+Page|©|$)/i,
                /Location\s+of\s+the\s+Register(?:ed)?\s+office\s*[:：]\s*([^\r\n]+)/i,
                /রেজিস্টার(?:িং)?\s*অফিসের\s*অবস্থান\s*[:：]\s*([\s\S]*?)(?=everify\.bdris\.gov\.bd|পূর্ববর্তী|©|$)/i
            ];
            for (const re of locationPatterns) {
                const m = eVerifyRawText.match(re);
                if (m?.[1]) { registerOfficeLocation = clean(m[1]); break; }
            }

            const result = {

                nameBn:
                    person?.value || '',

                nameEn:
                    person?.englishValue || '',


                fatherBn:
                    fatherName?.value || '',

                fatherEn:
                    fatherName?.englishValue || '',


                fatherNationalityBn:
                    fatherNationality?.value || '',

                fatherNationalityEn:
                    fatherNationality?.englishValue || '',


                motherBn:
                    motherName?.value || '',

                motherEn:
                    motherName?.englishValue || '',


                motherNationalityBn:
                    motherNationality?.value || '',

                motherNationalityEn:
                    motherNationality?.englishValue || '',


                pobBn:
                    pob?.value || '',

                pobEn:
                    pob?.englishValue || '',


                dob: '',

                sex: '',

                brn: '',

                regDate: '',

                issuanceDate: '',

                registrationOffice: '',

                // Exact eVerify page text. Diagnostic only; autofill logic below
                // continues to use its existing fields and rules.
                registerOfficeLocation,

                upazilaPouroshavaUnion: '',

                // QR target: first try to capture the verification/QR URL
                // exposed by the actual BDRIS result page.
                qrLink: (() => {
                    // Prefer the exact BDRIS certificate verification URL that eVerify
                    // exposes. Do not accidentally select the generic eVerify search page.
                    const html = document.documentElement?.innerHTML || '';
                    const exact = html.match(/https?:\/\/bdris\.gov\.bd\/certificate\/verify\?key=[^\"'<>\s]+/i);
                    if (exact && exact[0]) return exact[0].replace(/&amp;/g, '&');

                    const nodes = [...document.querySelectorAll('a[href], img[src], iframe[src]')];
                    const candidates = nodes.map(el => el.href || el.src || '').filter(Boolean);
                    const preferred = candidates.find(url => /bdris\.gov\.bd\/certificate\/verify\?/i.test(url));
                    if (preferred) return preferred;
                    const hit = candidates.find(url => /qr|verify|verification|ubrn/i.test(url));
                    return hit || '';
                })(),

                // Keep the small code printed under the QR tied to the same
                // verification QR returned by eVerify, when the page exposes it.
                qrLabel: (() => {
                    const html = document.documentElement?.innerHTML || '';
                    const urlMatch = html.match(/https?:\/\/bdris\.gov\.bd\/certificate\/verify\?key=[^\"'<>\s]+/i);
                    const url = urlMatch ? urlMatch[0] : '';
                    const nodes = [...document.querySelectorAll('[data-code], [data-qr-code], [data-qr-label]')];
                    for (const el of nodes) {
                        const raw = el.getAttribute('data-code') || el.getAttribute('data-qr-code') || el.getAttribute('data-qr-label') || '';
                        if (/^[A-Za-z]{4,5}$/.test(raw.trim())) return raw.trim().toUpperCase();
                    }
                    // If the source page does not expose a printed code, leave it
                    // empty so the browser can derive one from the exact QR URL.
                    return '';
                })(),

                allFields:
                    records

            };


            /* =================================================
               SUMMARY TABLE
            ================================================= */

            const tables =
                [
                    ...document.querySelectorAll(
                        'table'
                    )
                ];


            if (tables.length) {

                const summaryRows =
                    [
                        ...tables[0]
                            .querySelectorAll('tr')
                    ];


                for (
                    let i = 0;
                    i + 1 < summaryRows.length;
                    i++
                ) {

                    const labels =
                        [
                            ...summaryRows[i]
                                .querySelectorAll(
                                    'td, th'
                                )
                        ].map(cell =>
                            clean(cell.textContent)
                        );


                    const values =
                        [
                            ...summaryRows[i + 1]
                                .querySelectorAll(
                                    'td, th'
                                )
                        ].map(cell =>
                            clean(cell.textContent)
                        );


                    if (
                        !labels.length ||
                        labels.length !== values.length
                    ) {
                        continue;
                    }


                    labels.forEach(
                        (label, index) => {

                            const value =
                                values[index];


                            const key =
                                norm(label);


                            if (
                                key ===
                                norm('Date of Birth')
                            ) {
                                result.dob =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Birth Registration Number'
                                )
                            ) {
                                result.brn =
                                    value;
                            }


                            if (
                                key ===
                                norm('Sex')
                            ) {
                                result.sex =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Registration Date'
                                )
                            ) {
                                result.regDate =
                                    value;
                            }


                            if (
                                key ===
                                norm(
                                    'Issuance Date'
                                )
                            ) {
                                result.issuanceDate =
                                    value;
                            }


                            if (
                                key === norm('Registration Office') ||
                                key === norm('নিবন্ধন অফিস') ||
                                key === norm('নিবন্ধন কার্যালয়') ||
                                key === norm('নিবন্ধন কার্যালয়')
                            ) {
                                result.registrationOffice = value;
                            }

                            if (
                                key === norm('Upazila/Pouroshava/City Corporation, Zila') ||
                                key === norm('উপজেলা/পৌরসভা/সিটি কর্পোরেশন, জেলা') ||
                                key === norm('Upazila/Pouroshava/Union') ||
                                key === norm('উপজেলা/পৌরসভা/ইউনিয়ন') ||
                                key === norm('Upazila') ||
                                key === norm('উপজেলা') ||
                                key === norm('Pouroshava') ||
                                key === norm('Pourashava') ||
                                key === norm('পৌরসভা') ||
                                key === norm('Union') ||
                                key === norm('ইউনিয়ন') ||
                                key === norm('ইউনিয়ন') ||
                                key === norm('City Corporation') ||
                                key === norm('সিটি কর্পোরেশন')
                            ) {
                                if (!result.upazilaPouroshavaUnion && value) {
                                    result.upazilaPouroshavaUnion = value;
                                }
                            }

                        }
                    );

                }

            }


            /* =====================================================
               ROBUST MISSING-FIELD RECOVERY
               Recover only genuinely missing fields. Never let a broad label
               match copy another field (especially parent nationality).
            ===================================================== */
            const fieldAliases = {
                dob: ['Date of Birth', 'Birth Date', 'জন্ম তারিখ', 'জন্মতারিখ'],
                brn: ['Birth Registration Number', 'Birth Registration No', 'Birth Reg. Number', 'জন্ম নিবন্ধন নম্বর', 'জন্ম নিবন্ধন নং'],
                sex: ['Sex', 'Gender', 'লিঙ্গ'],
                regDate: ['Registration Date', 'Date of Registration', 'নিবন্ধনের তারিখ'],
                issuanceDate: ['Issuance Date', 'Issue Date', 'Date of Issuance', 'সনদ প্রদানের তারিখ', 'প্রদানের তারিখ'],
                registrationOffice: ['Registration Office', 'Location of Registration Office', 'নিবন্ধন অফিস', 'নিবন্ধন কার্যালয়', 'নিবন্ধন কার্যালয়'],
                upazilaPouroshavaUnion: [
                    'Upazila/Pouroshava/City Corporation, Zila',
                    'Upazila/Pouroshava/Union',
                    'উপজেলা/পৌরসভা/সিটি কর্পোরেশন, জেলা',
                    'উপজেলা/পৌরসভা/ইউনিয়ন', 'উপজেলা/পৌরসভা/ইউনিয়ন'
                ],
                nameBn: ['নিবন্ধিত ব্যক্তির নাম'], nameEn: ['Registered Person Name'],
                fatherBn: ['পিতার নাম'], fatherEn: ["Father's Name", 'Fathers Name'],
                fatherNationalityBn: ['পিতার জাতীয়তা', 'পিতার জাতীয়তা'], fatherNationalityEn: ["Father's Nationality", 'Fathers Nationality'],
                motherBn: ['মাতার নাম'], motherEn: ["Mother's Name", 'Mothers Name'],
                motherNationalityBn: ['মাতার জাতীয়তা', 'মাতার জাতীয়তা'], motherNationalityEn: ["Mother's Nationality", 'Mothers Nationality'],
                pobBn: ['জন্মস্থান'], pobEn: ['Place of Birth']
            };

            const exactAliasMap = new Map();
            for (const [key, aliases] of Object.entries(fieldAliases)) {
                for (const alias of aliases) exactAliasMap.set(norm(alias), key);
            }

            const bnKeys = new Set(['nameBn','fatherBn','motherBn','fatherNationalityBn','motherNationalityBn','pobBn']);
            const enKeys = new Set(['nameEn','fatherEn','motherEn','fatherNationalityEn','motherNationalityEn','pobEn']);
            const pairs = {
                nameBn:'nameEn', nameEn:'nameBn',
                fatherBn:'fatherEn', fatherEn:'fatherBn',
                fatherNationalityBn:'fatherNationalityEn', fatherNationalityEn:'fatherNationalityBn',
                motherBn:'motherEn', motherEn:'motherBn',
                motherNationalityBn:'motherNationalityEn', motherNationalityEn:'motherNationalityBn',
                pobBn:'pobEn', pobEn:'pobBn'
            };

            const putIfEmpty = (key, value) => {
                const v = clean(value);
                if (v && !String(result[key] || '').trim()) result[key] = v;
            };

            for (const row of document.querySelectorAll('table tr')) {
                const cells = [...row.querySelectorAll('td,th')].map(c => clean(c.textContent));
                if (cells.length < 2) continue;
                const ns = cells.map(norm);

                // Standard BDRIS row: BN label | BN value | EN label | EN value.
                if (cells.length >= 4) {
                    const bnKey = exactAliasMap.get(ns[0]);
                    const enKey = exactAliasMap.get(ns[2]);
                    if (bnKey && bnKeys.has(bnKey)) {
                        putIfEmpty(bnKey, cells[1]);
                        if (pairs[bnKey]) putIfEmpty(pairs[bnKey], cells[3]);
                    }
                    if (enKey && enKeys.has(enKey)) {
                        putIfEmpty(enKey, cells[3]);
                        if (pairs[enKey]) putIfEmpty(pairs[enKey], cells[1]);
                    }
                    // Non-name fields may use the same 4-cell structure.
                    if (bnKey && !bnKeys.has(bnKey) && !enKeys.has(bnKey)) putIfEmpty(bnKey, cells[1]);
                    if (enKey && !bnKeys.has(enKey) && !enKeys.has(enKey)) putIfEmpty(enKey, cells[3]);
                    continue;
                }

                // 2/3-cell rows: use the exact label's language and adjacent value.
                for (let i = 0; i < ns.length; i++) {
                    const key = exactAliasMap.get(ns[i]);
                    if (!key) continue;
                    const next = cells[i + 1] || '';
                    if (!next) continue;
                    if (bnKeys.has(key)) putIfEmpty(key, next);
                    else if (enKeys.has(key)) putIfEmpty(key, next);
                    else putIfEmpty(key, next);
                }
            }

            // Some result templates are rendered as label/value lines instead of
            // table cells. Only accept an exact normalized label, never a partial one.
            const lines = String(document.body?.innerText || '')
                .split(/\r?\n/)
                .map(clean)
                .filter(Boolean);
            for (const [key, aliases] of Object.entries(fieldAliases)) {
                if (String(result[key] || '').trim()) continue;
                for (const alias of aliases) {
                    const a = norm(alias);
                    const idx = lines.findIndex(line => norm(line) === a);
                    if (idx < 0) continue;
                    const next = lines[idx + 1] || '';
                    if (next && !Object.values(fieldAliases).flat().some(x => norm(x) === norm(next))) {
                        putIfEmpty(key, next);
                    }
                    if (String(result[key] || '').trim()) break;
                }
            }

            /* =====================================================
               OFFICE / LOCAL GOVERNMENT MAPPING

               Rules:
               1) City Corporation:
                  Registration Office = ZONE - NN,
                  Upazila/Pouroshava/Union = CITY CORPORATION name

               2) Union:
                  Registration Office = online Registration Office name
                  Upazila/Pouroshava/Union = Upazila + District

               3) Pourashava:
                  Registration Office = online Registration Office name
                  Upazila/Pouroshava/Union = District + Upazila
            ===================================================== */
            const officeRaw = clean(result.registrationOffice);

            // Address/office values are not always returned in separate rows by
            // eVerify. Prefer exact field labels first, then fall back to a
            // combined label. This prevents a combined "Upazila/Pouroshava/Union"
            // value from being mistaken for the union office itself.
            const findRows = (tests) => {
                const wanted = tests.map(norm).filter(Boolean);
                return records.filter(r => {
                    const bn = norm(r.label);
                    const en = norm(r.englishLabel);
                    return wanted.some(w => w && (bn === w || en === w));
                });
            };
            const findFieldValue = (tests, options = {}) => {
                const exact = findRows(tests)[0];
                if (exact) return clean(exact.englishValue || exact.value || '');
                const wanted = tests.map(norm).filter(Boolean);
                const row = records.find(r => {
                    const bn = norm(r.label);
                    const en = norm(r.englishLabel);
                    return wanted.some(w => w && (bn.includes(w) || en.includes(w)));
                });
                return clean(row?.englishValue || row?.value || '');
            };

            // Geo hierarchy fields must be exact-label only. The generic BDRIS
            // label `Upazila/Pouroshava/City Corporation, Zila` contains both
            // `Upazila` and `Zila`; partial matching here incorrectly copies the
            // combined value into District/Upazila.
            const exactFieldValue = (tests) => {
                const row = findRows(tests)[0];
                return clean(row?.englishValue || row?.value || '');
            };
            const district = exactFieldValue(['District', 'Zila', 'জেলা']);
            const upazila = exactFieldValue(['Upazila', 'উপজেলা']);
            const unionRows = findRows(['Union', 'ইউনিয়ন', 'ইউনিয়ন']);
            const pourRows = findRows(['Pouroshava', 'Pourashava', 'পৌরসভা']);
            const cityRows = findRows(['City Corporation', 'সিটি কর্পোরেশন']);

            // BDRIS sometimes returns only the combined field
            // `Upazila/Pouroshava/Union` instead of separate Upazila/Union rows.
            // Keep the combined value available as a fallback, but do not use its
            // label for City/Union/Pourashava classification.
            const combinedGeoRows = findRows([
                'Upazila/Pouroshava/Union',
                'উপজেলা/পৌরসভা/ইউনিয়ন',
                'উপজেলা/পৌরসভা/ইউনিয়ন',
                'Upazila/Pouroshava/City Corporation, Zila',
                'উপজেলা/পৌরসভা/সিটি কর্পোরেশন, জেলা'
            ]);
            const combinedGeoValue = clean(combinedGeoRows[0]?.englishValue || combinedGeoRows[0]?.value || '');
            const unionName = clean(
                unionRows[0]?.englishValue || unionRows[0]?.value ||
                findFieldValue(['Union', 'ইউনিয়ন', 'ইউনিয়ন'])
            );
            const pourashavaName = clean(
                pourRows[0]?.englishValue || pourRows[0]?.value ||
                findFieldValue(['Pouroshava', 'Pourashava', 'পৌরসভা'])
            );

            const allText = records.map(r => clean(r.englishValue || r.value || '')).filter(Boolean).join(' | ');
            const allBnText = records.map(r => clean(r.value || '')).filter(Boolean).join(' | ');
            const allLabels = records.map(r => `${clean(r.label)} | ${clean(r.englishLabel)}`).join(' | ');
            const textForOffice = `${officeRaw} | ${registerOfficeLocation} | ${allText} | ${allBnText} | ${allLabels}`;

            function stripKnownLocationParts(value) {
                let v = clean(value);
                for (const part of [upazila, district]) {
                    if (!part) continue;
                    const re = new RegExp(`(?:^|[ ,/-])${String(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[ ,/-])`, 'ig');
                    v = v.replace(re, ' ');
                }
                return v.replace(/^[,\s-]+|[,\s-]+$/g, '').replace(/\s*,\s*/g, ', ').trim();
            }

            function normalizeUnionBase(value) {
                let v = stripKnownLocationParts(value);
                v = v.replace(/\bunion\s+parishad\b/ig, '')
                     .replace(/\bunion\b/ig, '')
                     .replace(/ইউনিয়ন\s*পরিষদ|ইউনিয়ন\s*পরিষদ|ইউনিয়ন|ইউনিয়ন/gi, '')
                     .replace(/\s*,\s*/g, ', ')
                     .trim();
                // Known BDRIS spelling correction requested for the union example.
                v = v.replace(/\bmahmupur\b/ig, 'Mahmud Pur')
                     .replace(/মাহমুপুর/gi, 'মাহমুদ পুর');
                const parts = v.split(',').map(clean).filter(Boolean);
                return parts[0] || v;
            }

            function formatUnionOffice(value) {
                const base = normalizeUnionBase(value);
                if (!base) return '';
                if (/ইউনিয়ন|ইউনিয়ন/i.test(value)) {
                    return /পরিষদ/i.test(value) ? clean(value) : `${base} ইউনিয়ন পরিষদ`;
                }
                return `${base} Union Parishad`.replace(/\s+/g, ' ').trim();
            }

            function extractCityCorporation(text) {
                const t = clean(text);
                const en = t.match(/(?:Dhaka\s+(?:South|North)\s+|[A-Z][A-Za-z.&'()\/-]*\s+)*City\s+Corporation/i);
                if (en) {
                    const v = clean(en[0]);
                    if (/dhaka\s+south/i.test(v)) return 'Dhaka South City Corporation';
                    if (/dhaka\s+north/i.test(v)) return 'Dhaka North City Corporation';
                    if (/mymensingh/i.test(v)) return 'Mymensingh City Corporation';
                    return v.replace(/\s+/g, ' ').trim();
                }
                const bn = t.match(/[^|,]*সিটি\s*কর্পোরেশন/);
                if (bn) return clean(bn[0]);
                return '';
            }

            let cityCorporation = '';
            // City Corporation detection must never scan every field/label.
            // A generic field label can contain the words `City Corporation`
            // even for Union/Pouroshava registrations. Only the actual City row
            // value and registration-office value are authoritative here.
            for (const candidate of [
                clean(cityRows[0]?.englishValue || cityRows[0]?.value || ''),
                officeRaw,
                clean(registerOfficeLocation)
            ]) {
                cityCorporation = extractCityCorporation(candidate);
                if (cityCorporation) break;
            }

            const zoneMatch = officeRaw.match(/(?:ZON(?:E)?|জোন)\s*[- ]?\s*(\d{1,2})/i);
            const isZoneOffice = !!zoneMatch;
            // IMPORTANT: Do not classify by labels alone. The combined BDRIS label
            // `Upazila/Pouroshava/City Corporation, Zila` contains all three words,
            // so using textForOffice here makes ordinary Union records look like City
            // Corporation records. That causes the City branch to run first and leaves
            // District/Upazila blank. Classification must be based on actual values or
            // the registration-office value.
            // eVerify may expose the local-government information only in the
            // rendered `Location Of the Registered Office` text, e.g.
            // `WARD-31, CHATTOGRAM CITY CORPORATION, CHATTOGRAM.`. In that case
            // registrationOffice itself is only `WARD-31`, so classification must
            // also consider the exact eVerify location string.
            const officeLocationCity = extractCityCorporation(registerOfficeLocation);
            const officeLocationParts = registerOfficeLocation.split(',').map(clean).filter(Boolean);
            // Browser-context parser: Node-side helpers are not visible inside page.evaluate().
            // Parse eVerify's own `Location Of the Registered Office` locally here.
            const officeLocationGeo = (() => {
                const raw = String(registerOfficeLocation || '').replace(/\r/g, ' ').replace(/\n+/g, ' ').trim();
                if (!raw) return null;
                const cleanLocation = raw
                    .replace(/everify\.bdris\.gov\.bd\s+is\s+the\s+official.*$/i, '')
                    .replace(/Back\s+to\s+Previous\s+Page.*$/i, '')
                    .replace(/©\s*2026.*$/i, '')
                    .replace(/\s+/g, ' ').trim();
                const parts = cleanLocation.split(',').map(v => clean(v).replace(/[.]+$/g, '').trim()).filter(Boolean);
                if (parts.length < 2) return null;
                const cityIdx = parts.findIndex(v => /city\s+corporation|সিটি\s*কর্পোরেশন/i.test(v));
                if (cityIdx >= 0) {
                    return { type:'city', localOffice:parts[0] || '', cityCorporation:parts[cityIdx], upazila:'', district:parts[cityIdx + 1] || parts[parts.length - 1] || '' };
                }
                if (parts.length >= 3) return { type:'local', localOffice:parts[0], upazila:parts[1], district:parts[2] };
                return { type:'local', localOffice:parts[0], upazila:'', district:parts[1] };
            })();
            const officeLocationDistrict = officeLocationGeo?.district || (officeLocationParts.length ? officeLocationParts[officeLocationParts.length - 1].replace(/[.]+$/g, '').trim() : '');
            const hasCityOffice = !!cityCorporation || !!officeLocationCity || officeLocationGeo?.type === 'city' || isZoneOffice || /city\s+corporation|সিটি\s*কর্পোরেশন/i.test(registerOfficeLocation);
            const hasUnionOffice = !!unionName || /union\s*(parishad)?|ইউনিয়ন|ইউনিয়ন/i.test(`${officeRaw} | ${unionRows[0]?.englishValue || unionRows[0]?.value || ''}`);
            const hasPourOffice = !!pourashavaName || /pouroshava|pourashava|পৌরসভা/i.test(`${officeRaw} | ${pourRows[0]?.englishValue || pourRows[0]?.value || ''}`);

            if (hasCityOffice) {
                const zoneNumber = zoneMatch?.[1] || '';
                const zone = zoneNumber ? `Zone - ${String(zoneNumber).padStart(2, '0')}` : clean(officeRaw);
                let city = cityCorporation || extractCityCorporation(registerOfficeLocation) || clean(officeRaw);
                const textForCity = `${officeRaw} | ${registerOfficeLocation} | ${allText} | ${allBnText}`;
                if (/dhaka\s+south|ঢাকা\s*দক্ষিণ|দক্ষিণ\s*সিটি/i.test(textForCity)) city = 'Dhaka South City Corporation';
                else if (/dhaka\s+north|ঢাকা\s*উত্তর|উত্তর\s*সিটি/i.test(textForCity)) city = 'Dhaka North City Corporation';
                else if (/mymensingh\s+city|ময়মনসিংহ.*সিটি|ময়মনসিংহ.*সিটি/i.test(textForCity)) city = 'Mymensingh City Corporation';
                if (!/city\s+corporation|সিটি\s*কর্পোরেশন/i.test(city)) city = `${city} City Corporation`;
                city = clean(city).replace(/\s+/g, ' ').trim();
                const cityName = city
                    .replace(/\s+(?:South|North)\s+City\s+Corporation$/i, '')
                    .replace(/\s+City\s+Corporation$/i, '')
                    .trim() || 'Dhaka';
                result.registrationOffice = zone ? `${zone}, ${city}` : city;
                result.upazilaPouroshavaUnion = officeLocationDistrict
                    ? `${city}, ${officeLocationDistrict}`
                    : `${city}, ${cityName}`;
            } else if (officeLocationGeo?.type === 'local' && officeLocationGeo.upazila && officeLocationGeo.district) {
                // eVerify's own Registered Office Location is authoritative for this
                // path. Example: GAZNAPUR, NABIGANJ, HABIGANJ.
                result.registrationOffice = officeLocationGeo.localOffice || officeRaw;
                result.upazilaPouroshavaUnion = [officeLocationGeo.upazila, officeLocationGeo.district]
                    .filter(Boolean).join(' ').trim();
            } else if (hasUnionOffice) {
                const unionSource = unionName || officeRaw;
                const formatted = formatUnionOffice(unionSource);
                if (formatted) result.registrationOffice = formatted;
                result.upazilaPouroshavaUnion = [upazila, district].filter(Boolean).join(' ').trim();
                if (!result.upazilaPouroshavaUnion && combinedGeoValue) {
                    result.upazilaPouroshavaUnion = combinedGeoValue;
                }
            } else if (hasPourOffice) {
                const office = pourashavaName || officeRaw;
                result.registrationOffice = office;
                result.upazilaPouroshavaUnion = [district, upazila].filter(Boolean).join(' ').trim();
                if (!result.upazilaPouroshavaUnion && combinedGeoValue) {
                    result.upazilaPouroshavaUnion = combinedGeoValue;
                }
            } else {
                result.registrationOffice = officeRaw;
                // If the source gives a combined local-government field but no
                // separate classification, retain its value instead of blanking it.
                if (!result.upazilaPouroshavaUnion) {
                    result.upazilaPouroshavaUnion = combinedGeoValue || findFieldValue([
                        'Upazila/Pouroshava/City Corporation, Zila',
                        'উপজেলা/পৌরসভা/সিটি কর্পোরেশন, জেলা',
                        'Upazila/Pouroshava/Union',
                        'উপজেলা/পৌরসভা/ইউনিয়ন',
                        'উপজেলা/পৌরসভা/ইউনিয়ন'
                    ]);
                }
            }
            result.nameBn = cleanPersonNameValue(result.nameBn);
            result.nameEn = cleanPersonNameValue(result.nameEn);
            result.fatherBn = cleanPersonNameValue(result.fatherBn);
            result.fatherEn = cleanPersonNameValue(result.fatherEn);
            result.motherBn = cleanPersonNameValue(result.motherBn);
            result.motherEn = cleanPersonNameValue(result.motherEn);

            return result;

        });


        // eVerify occasionally paints the Father/Mother rows a little after the
        // first result signal. Do a very short, targeted retry instead of making
        // the whole extraction wait. This fixes intermittent blank parent fields
        // without adding a visible long delay.
        const parentNeedsRetry = !String(data?.fatherBn || '').trim() ||
            !String(data?.fatherEn || '').trim() ||
            !String(data?.motherBn || '').trim() ||
            !String(data?.motherEn || '').trim() ||
            !String(data?.fatherNationalityBn || '').trim() ||
            !String(data?.fatherNationalityEn || '').trim() ||
            !String(data?.motherNationalityBn || '').trim() ||
            !String(data?.motherNationalityEn || '').trim();

        if (parentNeedsRetry) {
            await page.waitForFunction(() => {
                const t = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
                return /পিতার নাম|father.?s name/i.test(t) && /মাতার নাম|mother.?s name/i.test(t) &&
                    /পিতার (?:জাতীয়তা|জাতীয়তা)|father.?s nationality/i.test(t) &&
                    /মাতার (?:জাতীয়তা|জাতীয়তা)|mother.?s nationality/i.test(t);
            }, {timeout: 1800, polling: 60}).catch(() => {});

            const parentFallback = await page.evaluate(() => {
                const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
                const norm = v => clean(v).toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
                const bn = {
                    father: [norm('পিতার নাম')],
                    fatherNat: [norm('পিতার জাতীয়তা'), norm('পিতার জাতীয়তা')],
                    mother: [norm('মাতার নাম')],
                    motherNat: [norm('মাতার জাতীয়তা'), norm('মাতার জাতীয়তা')]
                };
                const en = {
                    father: [norm("Father's Name")],
                    fatherNat: [norm("Father's Nationality")],
                    mother: [norm("Mother's Name")],
                    motherNat: [norm("Mother's Nationality")]
                };
                const out = {};
                const rows = [...document.querySelectorAll('table tr')];
                for (const row of rows) {
                    const cells = [...row.querySelectorAll('td,th')].map(c => clean(c.textContent));
                    if (cells.length < 2) continue;
                    const ns = cells.map(norm);
                    for (let i=0; i<ns.length; i++) {
                        const key = ns[i];
                        let type = '';
                        if (bn.father.includes(key) || en.father.includes(key)) type='father';
                        else if (bn.fatherNat.includes(key) || en.fatherNat.includes(key)) type='fatherNat';
                        else if (bn.mother.includes(key) || en.mother.includes(key)) type='mother';
                        else if (bn.motherNat.includes(key) || en.motherNat.includes(key)) type='motherNat';
                        if (!type) continue;

                        // Standard BDRIS row: BN label, BN value, EN label, EN value.
                        if (cells.length >= 4) {
                            if (bn.father.includes(key) || bn.mother.includes(key) || bn.fatherNat.includes(key) || bn.motherNat.includes(key)) {
                                out[type+'Bn'] = out[type+'Bn'] || cells[i+1] || '';
                                out[type+'En'] = out[type+'En'] || cells[i+3] || '';
                            } else {
                                out[type+'En'] = out[type+'En'] || cells[i+1] || '';
                                out[type+'Bn'] = out[type+'Bn'] || cells[i+3] || '';
                            }
                        } else {
                            const next = cells[i+1] || '';
                            if (bn.father.includes(key) || bn.mother.includes(key) || bn.fatherNat.includes(key) || bn.motherNat.includes(key)) out[type+'Bn'] = out[type+'Bn'] || next;
                            else out[type+'En'] = out[type+'En'] || next;
                        }
                    }
                }
                return out;
            }).catch(() => ({}));

            for (const key of ['fatherBn','fatherEn','fatherNationalityBn','fatherNationalityEn','motherBn','motherEn','motherNationalityBn','motherNationalityEn']) {
                if (!String(data[key] || '').trim() && String(parentFallback[key] || '').trim()) data[key] = parentFallback[key];
            }
            data.fatherBn = cleanPersonNameValue(data.fatherBn);
            data.fatherEn = cleanPersonNameValue(data.fatherEn);
            data.motherBn = cleanPersonNameValue(data.motherBn);
            data.motherEn = cleanPersonNameValue(data.motherEn);
        }

        /* =====================================================
           INPUT / RESULT CONSISTENCY CHECK
           Never treat an unverified/mismatched BRC or DOB as success.
        ===================================================== */
        const cleanDigits = v => String(v || '').replace(/[^0-9]/g, '');
        const inputBrn = cleanDigits(sessionBrn);
        const resultBrn = cleanDigits(data?.brn);
        const normalizeDate = v => {
            const raw = String(v || '').trim();
            const ymd = raw.match(/^(\d{4})[-/]([0-9]{1,2})[-/]([0-9]{1,2})$/);
            if (ymd) return `${ymd[3].padStart(2,'0')}${ymd[2].padStart(2,'0')}${ymd[1]}`;
            const dmy = raw.match(/^([0-9]{1,2})[-/]([0-9]{1,2})[-/](\d{4})$/);
            if (dmy) return `${dmy[1].padStart(2,'0')}${dmy[2].padStart(2,'0')}${dmy[3]}`;
            const d = cleanDigits(raw);
            return d.length === 8 ? d : '';
        };
        const inputDobNorm = normalizeDate(sessionDob);
        const resultDobNorm = normalizeDate(data?.dob);

        if (!resultBrn) {
            throw new Error('BDRIS result-এ জন্ম নিবন্ধন নম্বর পাওয়া যায়নি। তথ্যটি নিশ্চিত করা যায়নি, তাই AutoFill বন্ধ করা হয়েছে।');
        }
        if (!inputBrn || resultBrn !== inputBrn) {
            throw new Error('BRC/জন্ম নিবন্ধন নম্বর মিলেনি। সঠিক BRC নম্বর দিয়ে আবার চেষ্টা করুন।');
        }
        if (!resultDobNorm) {
            throw new Error('BDRIS result-এ জন্ম তারিখ পাওয়া যায়নি। তথ্যটি নিশ্চিত করা যায়নি, তাই AutoFill বন্ধ করা হয়েছে।');
        }
        if (!inputDobNorm || resultDobNorm !== inputDobNorm) {
            throw new Error('জন্ম তারিখ মিলেনি। সঠিক BRC ও জন্ম তারিখ দিয়ে আবার চেষ্টা করুন।');
        }

        /* =====================================================
           CHECK
        ===================================================== */

        if (
            !data.allFields.length &&
            !data.nameBn &&
            !data.nameEn &&
            !data.brn
        ) {

            throw new Error(
                'BDRIS থেকে কোনো result data পাওয়া যায়নি। captcha সঠিক ছিল কি না যাচাই করুন।'
            );
        }


        // DIRECT eVerify GEO FIX: resolve District/Upazila from eVerify's own
        // `Location Of the Registered Office` after page.evaluate() returns.
        // This is intentionally outside page.evaluate so the Node-side parser is
        // always available and does not depend on browser-context scope.
        try {
            const locationGeo = extractGeoFromRegisteredOfficeLocation(data?.registerOfficeLocation || '');
            if (locationGeo) {
                data.verifyGeo = locationGeo;
                if (locationGeo.type === 'city') {
                    const city = String(locationGeo.cityCorporation || '').replace(/\s+/g, ' ').trim();
                    const district = String(locationGeo.district || '').replace(/\s+/g, ' ').trim();
                    if (city) {
                        data.upazilaPouroshavaUnion = district ? `${city}, ${district}` : city;
                    }
                } else if (locationGeo.type === 'local') {
                    data.upazilaPouroshavaUnion = [locationGeo.upazila, locationGeo.district]
                        .filter(Boolean).join(' ').trim();
                    if (!data.registrationOffice && locationGeo.localOffice) {
                        data.registrationOffice = locationGeo.localOffice;
                    }
                }
            }
            console.log('[EVERIFY][GEO] Direct Location parser:', JSON.stringify({
                location: data?.registerOfficeLocation || '',
                parsed: data?.verifyGeo || null,
                finalValue: data?.upazilaPouroshavaUnion || ''
            }, null, 2));
        } catch (geoErr) {
            console.warn('[EVERIFY][GEO] Direct Location parse failed:', geoErr.message);
        }

        // Union records can omit the Upazila/District value. Fill only the missing
        // pieces from the cached Bangladesh administrative Geo JSON. City Corporation
        // and Pourashava behaviour is intentionally left unchanged.
        await applyUnionGeoFallback(data);

        /* =====================================================
           CLOSE
        ===================================================== */

        await page.close().catch(() => {});

        sessions.delete(sessionId);


        res.json({

            ok: true,

            data

        });


    } catch (err) {

        sessions.delete(sessionId);

        await browser
            .close()
            .catch(() => {});


        res.status(500).json({

            ok: false,

            error: err.message

        });

    }

});



/* =========================================================
   QR GENERATOR
   ---------------------------------------------------------
   No Python dependency. Node 18+ built-in fetch is used to
   obtain a PNG from the QR generator service, then the image
   is returned as a data URL so Puppeteer can embed it in the
   PDF without loading any external resource.
========================================================= */
app.post('/api/qr', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'QR Link দিন।' });

    try {
        const endpoint =
            'https://api.qrserver.com/v1/create-qr-code/?size=600x600&format=png&margin=4&data=' +
            encodeURIComponent(text);

        const response = await fetch(endpoint, {
            method: 'GET',
            headers: { 'Accept': 'image/png' },
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) {
            throw new Error(`QR service HTTP ${response.status}`);
        }

        const contentType = response.headers.get('content-type') || '';
        if (!contentType.toLowerCase().includes('image/png')) {
            throw new Error('QR service returned an invalid image');
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length) throw new Error('QR image is empty');

        return res.json({
            ok: true,
            dataUrl: 'data:image/png;base64,' + buffer.toString('base64')
        });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            error: 'QR তৈরি করা যায়নি: ' + (err?.message || 'QR service error')
        });
    }
});

app.get('/admin.html',(req,res)=>res.sendFile(path.join(__dirname,'admin.html')));

/* =========================================================
   HOME
========================================================= */

app.get('/', (req, res) => {

    res.sendFile(
        path.join(
            __dirname,
            'index.html'
        )
    );

});


/* =========================================================
   SERVER
========================================================= */

const port =
    process.env.PORT || 3000;


app.listen(
    port,
    '0.0.0.0',
    () => {

        console.log('');
        console.log(
            '=========================================='
        );
        console.log(
            '🚀 BDRIS SMART AUTO FILL READY'
        );
        console.log(
            '=========================================='
        );
        console.log(
            `🌐 Local: http://localhost:${port}`
        );
        console.log(`📱 Same-device: http://127.0.0.1:${port}`);
        console.log('ℹ️ If running on a PC, open the PC LAN IP from the phone.');
        console.log('');
        // Warm Chrome immediately after the HTTP server is ready. This removes
        // the cold Chromium launch from the first CAPTCHA request. The request
        // path still has the normal lazy fallback if warm-up is not finished yet.
        getSharedBrowser().catch(() => {});

    }
);