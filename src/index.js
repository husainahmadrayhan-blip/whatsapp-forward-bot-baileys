const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
// Resolve from this Bot folder, not the terminal's current directory. A blank
// value in one file must not hide a real value in another Notepad-saved file.
for (const filename of ['.env', '.env.txt', '.env.local', '.env.example']) {
  const file = path.join(__dirname, '..', filename);
  if (fs.existsSync(file)) {
    try {
      const parsed = dotenv.parse(fs.readFileSync(file));
      let used = 0;
      for (const [key, value] of Object.entries(parsed)) {
        // The example is normally a template, but a user may have edited it.
        if (filename === '.env.example' && !key.startsWith('REACT_PARSER_')) continue;
        if (!String(process.env[key] || '').trim() && String(value || '').trim() &&
            !/^আপনার[-\s]|^your[-_\s]/i.test(value)) {
          process.env[key] = value;
          used++;
        }
      }
      console.log('Bot settings checked: ' + path.join('Bot', filename) + ' (nonempty settings used: ' + used + ')');
    } catch (error) { console.warn(filename + ' পড়া যায়নি: ' + error.message); }
  }
}
console.log('Local React parser: auto-discovery enabled (V=59); React JSON does NOT require Chrome CDP 9222.');
console.log('React parser config: local URL ' + (process.env.REACT_PARSER_URL ? 'yes' : 'auto') +
  ', USER ' + (process.env.REACT_PARSER_USER ? 'yes' : 'missing') +
  ', PASSWORD ' + (process.env.REACT_PARSER_PASSWORD ? 'yes' : 'missing'));
const http = require('http');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const { spawn } = require('child_process');
const P = require('pino');
const qrcode = require('qrcode-terminal');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const puppeteer = require('puppeteer-core');
const sharp = require('sharp');
const { WebSocketServer, WebSocket } = require('ws');
const { parseParentCertificateText, parentRoleFromCaption } = require('./parent-certificate');
const reactApplication = require('./react-application');

const HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.BRIDGE_PORT || 8791);
const sessions = new Map();
const applicationSessions = new Map();
// Every accepted incoming Format gets its own durable serial, even before an application is submitted.
const formatIntakeRecords = new Map();
const formatIntakeDeletedIds = new Set();
let nextFormatIntakeSerial = 1;
const readyQueues = new Map();
const activeDocuments = new Map();
const activeOtpSessions = new Map();
const userProfileAssignments = new Map();
const profileDisplayNames = new Map();
const profileEmails = new Map();
const FIXED_PROFILE_EMAILS = ['husainahmadrayhan@gmail.com','mirajgpt57@gmail.com','rayhanttp817@gmail.com'];
const commands = [];
function revokeSessionAuthority(jid, session, reason='terminal') {
  if (!session) return session;
  session.commandAuthorized=false;
  session.authorizedJid='';
  session.commandEndedAt=Date.now();
  session.commandEndReason=reason;
  sessions.set(jid,session);
  return session;
}
// Office command menu: message-id -> exact existing /আবেদন command.
// Reaction emoji is only confirmation; the reacted message selects the command.
const officeCommandReactionMap = new Map();
const submittedApplicationReactionMap = new Map();
let socket;
let whatsappStarting = false;
let whatsappReconnectTimer = null;
let whatsappGeneration = 0;
let whatsappConnectionState = 'closed';
let whatsappLockFd = null;
const uploadLocks = new Map();
const extensionSockets = new Set();
const extensionRequests = new Map();
const extensionProfiles = new Map();
// HTTP profile registry: independent of WebSocket/service-worker connection.
const httpProfileLastSeen = new Map();
const httpProfileQueues = new Map();
// Commands that are not pre-bound to a profile. The first Extension that polls
// claims the application and becomes its profile for the rest of the flow.
const anyExtensionQueue = [];
const HTTP_PROFILE_TTL_MS = 90000; // V147: MV3 alarm heartbeat is ~30s; keep profile live across worker sleep.
const formatCollageQueues = new Map();
const verifyImageQueues = new Map();
const verifyBatchTimers = new Map();
const verifyLocks = new Map();
const STATE_FILE = path.join(__dirname, '..', 'bot-state.json');
const AUTH_DIR = path.join(__dirname, '..', 'auth_info_baileys');
const AUTH_LOCK_FILE = path.join(AUTH_DIR, '.bot.lock');
const DOCUMENT_CACHE_DIR = path.join(__dirname, '..', 'prepared-documents');
const VERIFY_RESULTS_DIR = path.join(__dirname, '..', 'verification-results');
fs.mkdirSync(DOCUMENT_CACHE_DIR, {recursive:true});
fs.mkdirSync(VERIFY_RESULTS_DIR, {recursive:true});

const VERIFY_SERVER_URL = String(process.env.VERIFY_SERVER_URL || 'http://127.0.0.1:3002').replace(/\/$/, '');
const VERIFY_SERVER_TOKEN = String(process.env.VERIFY_SERVER_TOKEN || '').trim();
const VERIFY_BATCH_QUIET_MS = Number(process.env.VERIFY_BATCH_QUIET_MS || 12000);
const VERIFY_MAX_IMAGES = Number(process.env.VERIFY_MAX_IMAGES || 10000);
const VERIFY_OCR_TIMEOUT_MS = Number(process.env.VERIFY_OCR_TIMEOUT_MS || 45000);
const VERIFY_CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.VERIFY_CONCURRENCY || 6)));
const VERIFY_PROGRESS_EVERY = Math.max(25, Number(process.env.VERIFY_PROGRESS_EVERY || 100));
const VERIFY_KEEP_FAILED_IMAGES = String(process.env.VERIFY_KEEP_FAILED_IMAGES || 'false').toLowerCase() === 'true';

function verifyTerm(stage, message, extra='') {
  const ts = new Date().toLocaleTimeString('en-GB', {hour12:false});
  const suffix = extra ? ` | ${extra}` : '';
  console.log(`[VERIFY ${ts}] [${stage}] ${message}${suffix}`);
}
function verifyError(stage, message, extra='') {
  const ts = new Date().toLocaleTimeString('en-GB', {hour12:false});
  const suffix = extra ? ` | ${extra}` : '';
  console.error(`[VERIFY ${ts}] [${stage}] ❌ ${message}${suffix}`);
}
const TESSERACT_PATH = String(process.env.TESSERACT_PATH || '').trim();

// Windows may briefly block replacing an existing JSON file (EPERM/EACCES).
// A failed state save must not crash the HTTP bridge or disconnect profiles.
let stateSaveCounter = 0;
let stateSaveLastWarning = 0;
function persistState() {
  syncFormatIntakeRecords();
  const payload = {
    sessions: [...sessions],
    applications: [...applicationSessions],
    formatIntakes: [...formatIntakeRecords],
    formatIntakeDeletedIds: [...formatIntakeDeletedIds],
    nextFormatIntakeSerial,
    readyQueues: [...readyQueues],
    activeDocuments: [...activeDocuments].map(([jid, session]) => [jid, session.sessionKey]),
    activeOtpSessions: [...activeOtpSessions].map(([jid, session]) => [jid, session.sessionKey]),
    userProfileAssignments:[...userProfileAssignments],
    profileDisplayNames:[...profileDisplayNames],
    profileEmails:[...profileEmails],
    submittedApplicationReactions:[...submittedApplicationReactionMap].filter(([,v])=>Date.now()-Number(v.createdAt||0)<3*86400000)
  };
  const temp = `${STATE_FILE}.${process.pid}.${++stateSaveCounter}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2));
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(temp, STATE_FILE);
        return true;
      } catch (err) {
        if (!['EPERM','EACCES','EBUSY'].includes(err.code)) throw err;
        // Short synchronous backoff; no extra dependency or overlapping save.
        if (attempt < 3) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (attempt + 1));
      }
    }
    // Some Windows installations refuse rename-over-existing but permit overwrite.
    // Keep the temp file intact until the fallback copy has succeeded.
    fs.copyFileSync(temp, STATE_FILE);
    fs.unlinkSync(temp);
    return true;
  } catch (err) {
    // Preserve temp snapshot for manual recovery; do not terminate the bot.
    if (Date.now() - stateSaveLastWarning > 10000) {
      stateSaveLastWarning = Date.now();
      console.error(`[STATE SAVE WARNING] ${err.code || 'ERROR'}: ${err.message}; snapshot=${temp}. Bot continues; check file permissions/duplicate processes.`);
    }
    return false;
  }
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    for (const [id, value] of saved.submittedApplicationReactions || []) {
      if(value && value.applicationNumber && Date.now()-Number(value.createdAt||0)<3*86400000)submittedApplicationReactionMap.set(String(id),value);
    }
    for (const [id, value] of saved.formatIntakes || []) if(value && typeof value==='object') formatIntakeRecords.set(String(id),value);
    for (const id of saved.formatIntakeDeletedIds || []) formatIntakeDeletedIds.add(String(id));
    nextFormatIntakeSerial=Math.max(1,Number(saved.nextFormatIntakeSerial||0),...([...formatIntakeRecords.values()].map(x=>Number(x.serial||0)+1)));
    for (const [key, value] of saved.applications || []) {
      if((value?.doc||0)<2) value.preparedUploadStarted=false;
      // V102: keep a non-terminal application's profile lease across Bot restarts.
      // Chrome/Extension may still be running the original application; clearing the
      // lease here allowed a different user to be routed into the same profile.
      // Terminal sessions are free; every other persisted leased session stays BUSY
      // until its normal completion/cancel/error recovery path explicitly releases it.
      if (['cancelled','completed'].includes(value?.state)) value.profileLeaseActive=false;
      else value.profileLeaseActive = value?.profileLeaseActive === true && !!value?.profileId;
      applicationSessions.set(key, value);
    }
    for (const [jid, value] of saved.sessions || []) {
      if(value && typeof value==='object'){
        value.commandAuthorized=false;
        value.authorizedJid='';
        value.commandEndReason='startup-purge';
      }
      sessions.set(jid,value);
    }
    for (const [jid, id] of saved.userProfileAssignments || []) if(/^[a-f0-9-]{36}$/i.test(id))userProfileAssignments.set(jid,id);
    for (const [id, name] of saved.profileDisplayNames || []) if(/^[a-f0-9-]{36}$/i.test(id))profileDisplayNames.set(id,String(name).slice(0,64));
    for (const [id, email] of saved.profileEmails || []) if(/^[a-f0-9-]{36}$/i.test(id))profileEmails.set(id,String(email).trim().toLowerCase().slice(0,120));
    for (const [jid, value] of saved.readyQueues || []) readyQueues.set(jid, value);
    for (const [jid, key] of saved.activeDocuments || []) {
      const session = applicationSessions.get(key);
      if (session && session.state !== 'uploaded') activeDocuments.set(jid, session);
    }
    for (const [jid, key] of saved.activeOtpSessions || []) {
      const session = applicationSessions.get(key);
      if (session && /^awaiting-/.test(session.state || '')) activeOtpSessions.set(jid, session);
    }
  } catch (error) { console.warn('Saved Bot state load হয়নি:', error.message); }
}
loadState();

// V151: process commands sent by the WhatsApp account itself, but never re-process
// messages that this Bot generated automatically (prevents self-command loops).
const botSentMessageIds = new Map();
const processedIncomingMessageIds = new Map();
function markIncomingOnce(message){ const id=String(message?.key?.id||''); if(!id)return true; if(processedIncomingMessageIds.has(id))return false; processedIncomingMessageIds.set(id,Date.now()); const cut=Date.now()-60*60*1000; if(processedIncomingMessageIds.size>3000)for(const [k,t] of processedIncomingMessageIds)if(t<cut)processedIncomingMessageIds.delete(k); return true; }
function rememberBotSent(msg){ const id=msg?.key?.id; if(id){botSentMessageIds.set(String(id),Date.now()); if(botSentMessageIds.size>1000){const cut=Date.now()-3600000; for(const [k,t] of botSentMessageIds)if(t<cut)botSentMessageIds.delete(k);}} return msg;}
const send = async (jid, text) => rememberBotSent(await socket?.sendMessage(jid, { text }));
const sendImage = async (jid, buffer, caption) => rememberBotSent(await socket?.sendMessage(jid, { image: buffer, caption }));


function officeMenuVariants(office) {
  const n=String(office?.name||'').trim();
  // Every entry below is parsed by reactApplication.parseCommand(), so the menu
  // never invents a second implementation of application behaviour.
  return [
    [`/আবেদন ${n}`, 'স্থায়ী + বর্তমান ঠিকানা'],
    [`/আবেদন ${n}/৩`, 'জন্মস্থান + স্থায়ী + বর্তমান — ৩ ঠিকানা'],
    [`/আবেদন ${n}/'`, 'পুরোনো apostrophe নিয়ম (DOB অনুযায়ী নিজ/পিতা)'],
    [`/আবেদন ${n}/'F`, 'পিতার নামে apostrophe'],
    [`/আবেদন ${n}/'M`, 'মাতার নামে apostrophe'],
    [`/আবেদন ${n}/হাইড`, '২০১৩+ হলে নিজের নামে hidden suffix'],
    [`/আবেদন ${n}/হাইডF`, 'পিতার নামে hidden suffix'],
    [`/আবেদন ${n}/হাইডM`, 'মাতার নামে hidden suffix']
  ];
}

async function beginOfficeApplicationCommand(jid, commandText) {
  let command;
  try { command=reactApplication.parseCommand(commandText); }
  catch(error){ await send(jid,'অফিস কমান্ড বোঝা যায়নি: '+error.message); return false; }
  if(!command?.office){
    console.log('⏭️ NOT AN OFFICE APPLICATION COMMAND →', String(commandText||'').slice(0,120));
    return false;
  }
  const cancelledCount=await cancelCurrentWorkflow(jid);
  const next={state:'react-format',reviewCommand:command,suppressCertificate:command.suppressCertificate===true,commandAuthorized:true,authorizedJid:jid,commandStartedAt:Date.now()};sessions.set(jid,next);persistState();
  console.log(`[V153 COMMAND] office=${command.office.name} suppressCertificate=${next.suppressCertificate} raw=${String(commandText||'').slice(0,120)}`);
  await send(jid,(cancelledCount?'বাতিল ✓ ':'')+
    `${command.office.name} ✓`);
  return true;
}

async function showOfficeCommandMenu(jid, rawOfficeName) {
  let office;
  try { office=reactApplication.findOffice(rawOfficeName); }
  catch(error){ return false; }
  await send(jid,`🏢 ${office.name}\nReaction দিন`);
  for (const [cmd,desc] of officeMenuVariants(office)) {
    // Validate against the real parser before exposing it.
    try { reactApplication.parseCommand(cmd); } catch (_) { continue; }
    const sent=await send(jid,`${cmd}\n↳ ${desc}`);
    const id=sent?.key?.id;
    if(id) officeCommandReactionMap.set(String(id),{jid,command:cmd,createdAt:Date.now()});
  }
  // Keep memory bounded; menus older than 24h are not actionable.
  const cutoff=Date.now()-24*60*60*1000;
  for(const [id,row] of officeCommandReactionMap){ if(row.createdAt<cutoff) officeCommandReactionMap.delete(id); }
  return true;
}

// V261: The V153 process may not own the main Dashboard global. Read the
// persisted registry as a fallback, but never guess an office number.
function handleBdrisStageEvent(application,message){
  const stage=String(message.stage||'ফর্ম').slice(0,80);
  const detail=String(message.message||'BDRIS পরবর্তী ধাপে যেতে দেয়নি').replace(/\s+/g,' ').slice(0,600);
  if(/CHILD_ORDER_INPUT_REQUIRED/.test(detail)){
    if(application.pendingChildOrder && Date.now()-Number(application.childOrderRequestedAt||0)<2500)return;
    application.pendingChildOrder=true;
    application.childOrderRequestedAt=Date.now();
    applicationSessions.set(application.sessionKey,application);persistState();
    Promise.resolve(send(application.jid,`⚠️ সন্তান ক্রম (১–১১) দিন`)).catch(console.warn);
    return;
  }
  if(application.lastStageError?.stage===stage&&application.lastStageError?.detail===detail&&Date.now()-application.lastStageError.at<30000)return;
  application.lastStageError={stage,detail,at:Date.now()};
  application.retryReady=true;application.lastSubmitError=`${stage}: ${detail}`;
  applicationSessions.set(application.sessionKey,application);persistState();
  Promise.resolve(send(application.jid,`❌ ${stage}: ${detail}`)).catch(error=>console.warn('Stage error WhatsApp:',error.message));
}
function currentMainOfficeRegistry(){
  let live=[];
  try{if(typeof global.__BDRIS_GET_OFFICE_REGISTRY==='function')live=global.__BDRIS_GET_OFFICE_REGISTRY()||[];}catch(e){console.warn('[OFFICE REGISTRY] live bridge:',e.message);}
  const candidates=[
    path.join(__dirname,'..','office-registry.json'),
    path.join(__dirname,'..','..','runtime-overrides.json'),
    path.join(__dirname,'..','runtime-overrides.json'),
    path.join(__dirname,'..','..','runtime-overrides.json'),
    path.join(__dirname,'..','..','Bot','runtime-overrides.json'),
    path.join(process.cwd(),'runtime-overrides.json'),
    path.join(process.cwd(),'Bot','runtime-overrides.json'),
    // Main Bot may live outside the V153 directory. Configure the absolute path
    // to its existing registry instead of copying or hardcoding phone numbers.
    ...(process.env.BDRIS_OFFICE_REGISTRY_FILE?[path.resolve(process.env.BDRIS_OFFICE_REGISTRY_FILE)]:[]),
    ...(process.env.BDRIS_MAIN_BOT_DIR?[path.join(path.resolve(process.env.BDRIS_MAIN_BOT_DIR),'runtime-overrides.json'),path.join(path.resolve(process.env.BDRIS_MAIN_BOT_DIR),'Bot','runtime-overrides.json')]:[])
  ];
  const rows=[];
  function collect(value,depth=0){
    if(depth>5||!value||typeof value!=='object')return;
    if(Array.isArray(value)){value.forEach(x=>collect(x,depth+1));return;}
    const id=String(value.id||value.officeId||value.office_id||'').trim();
    const name=String(value.name||value.officeName||value.office_name||'').trim();
    const number=String(value.number||value.phone||value.whatsapp||value.officeNumber||value.office_number||'').trim();
    if((id||name)&&number)rows.push({...value,id,name,number});
    for(const [key,item] of Object.entries(value)){
      if(item&&typeof item==='object')collect(item,depth+1);
      else if(/^(?:ZON[_-]?\d+|zone?[_-]?\d+)$/i.test(key)&&typeof item==='string'&&/^\+?(?:880|0)?1\d{9}$/.test(item.replace(/[-\s]/g,'')))rows.push({id:key,name:key,number:item});
    }
  }
  collect(live);
  try { const mainConfig=require('../../config'); collect(mainConfig.OFFICES); } catch (_) {}
  for(const file of [...new Set(candidates)]){
    try{if(fs.existsSync(file))collect(JSON.parse(fs.readFileSync(file,'utf8')));}catch(e){console.warn('[OFFICE REGISTRY] read failed:',file,e.message);}
  }
  // A React preset is only a fallback if it explicitly contains a phone number.
  for(const file of [path.join(__dirname,'react-custom-offices.json'),path.join(__dirname,'react-office-presets.json')]){
    try{if(fs.existsSync(file))collect(JSON.parse(fs.readFileSync(file,'utf8')));}catch(_){}
  }
  return rows;
}
function normalizeOfficeToken(v){return String(v||'').toLowerCase().replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/[\s_–—-]+/g,'').replace(/অঞ্চল|zone|zon|জোন|জুন|জন/g,'')}
function officeZoneNumber(v){
  const text=String(v||'').replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d));
  const m=text.match(/(?:ZON|ZONE|অঞ্চল|জোন|জুন)\s*[_–—-]?\s*0*(\d{1,2})(?!\d)/i);
  return m?Number(m[1]):null;
}
// V337: Zone-01 and Zone-07 are application-information-only destinations.
// Resolve only from the matched office record, not arbitrary session text.
function isTextOnlyReactionOffice(office, row = {}) {
  const values = [
    office?.id, office?.name, office?.zone, office?.address?.area,
    row?.officeId, row?.officeCode, row?.officeName, row?.officeLabel,
    row?.session?.officeId, row?.session?.officeName, row?.session?.officeLabel,
    row?.session?.reviewCommand?.office?.id, row?.session?.reviewCommand?.office?.name
  ].filter(Boolean).map(value =>
    String(value).replace(/[০-৯]/g, digit => '০১২৩৪৫৬৭৮৯'.indexOf(digit))
  );
  return values.some(value =>
    /(?:^|[^a-z0-9])(?:zone?|zon|অঞ্চল|জোন|জন|জুন)\s*[-_\/ ]?\s*0?1(?![0-9])/iu.test(value) ||
    /(?:^|[^a-z0-9])(?:zone?|zon|অঞ্চল|জোন|জন|জুন)\s*[-_\/ ]?\s*0?7(?![0-9])/iu.test(value)
  );
}

function resolveReactionOffice(session){
  const rows=currentMainOfficeRegistry();
  const wanted=session?.reviewCommand?.office||{};
  const id=String(wanted.id||'').trim();
  const candidates=[id,wanted.name,wanted.address?.area,session?.officeLabel,session?.officeName,session?.officeId,...(Array.isArray(wanted.keywords)?wanted.keywords:[])].filter(Boolean);
  const validPhone=n=>/^(?:01\d{9}|8801\d{9})$/.test(String(n||'').replace(/\D/g,''));
  const valid=rows.filter(x=>validPhone(x.number));
  console.log('[V301 OFFICE REGISTRY]',JSON.stringify({all:rows.length,valid:valid.length,offices:valid.map(x=>({id:x.id,name:x.name,zone:officeZoneNumber(x.id)||officeZoneNumber(x.name),last4:String(x.number).replace(/\D/g,'').slice(-4)}))}));
  console.log('[V301 OFFICE REQUEST]',JSON.stringify({officeId:id,officeName:wanted.name||'',area:wanted.address?.area||'',officeLabel:session?.officeLabel||'',officeName2:session?.officeName||'',officeId2:session?.officeId||'',candidates:candidates.map(x=>String(x).slice(0,90))}));
  const exact=valid.filter(x=>id&&String(x.id||'').trim().toLowerCase()===id.toLowerCase());
  const tokens=candidates.map(normalizeOfficeToken).filter(Boolean);
  let matches=exact.length?exact:valid.filter(row=>[row.id,row.name,...(Array.isArray(row.keywords)?row.keywords:[])].some(v=>tokens.includes(normalizeOfficeToken(v))));
  // React presets use IDs such as v20-2; the main Bot uses ZON_09.
  // Match the configured office by its zone/name, never by a different office's phone.
  if(!matches.length){
    const zones=[...new Set(candidates.map(officeZoneNumber).filter(x=>x!==null))];
    if(zones.length===1)matches=valid.filter(row=>[row.id,row.name,row.address?.area].some(v=>officeZoneNumber(v)===zones[0]));
  }
  // V302: distinguish north and south Zone-10 before generic zone matching.
  // A bare Zon-10 (or ward 61 in the South City preset) belongs to SOUTH;
  // NORTH requires an explicit north-related office name, never a bare zone alias.
  const wantedText=[wanted.name,session?.officeLabel,session?.officeName,wanted.address?.upazila,wanted.address?.area].filter(Boolean).join(' ');
  const north=/উত্তর|উওর|উতর|north|nort\b|northern|dncc|ঢাকা\s*উত্তর/i.test(wantedText);
  const south=/দক্ষিণ|দক্খিন|south|dscc|ঢাকা\s*দক্ষিণ/i.test(wantedText);
  const zone10=candidates.some(x=>officeZoneNumber(x)===10);
  const ward=String(wanted.address?.ward||'').replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d)).trim();
  if(zone10 && (north || south || ward==='61' || !north)){
    const direction=north&&!south?'north':'south';
    const directed=valid.filter(row=>{
      const rid=String(row.id||'').toUpperCase();
      const rname=String(row.name||'');
      if(direction==='north')return /^(?:NORTH|NORTH_ZON_10)$/.test(rid)||/উত্তর|north/i.test(rname);
      return /^(?:ZON_10|ZON_10_SOUTH)$/.test(rid)||/দক্ষিণ|south/i.test(rname);
    });
    if(directed.length){
      matches=directed;
      console.log('[V302 ZONE10 DIRECTION]',JSON.stringify({direction,ward,matched:directed.map(x=>x.id),reason:north?'north-keyword':south?'south-keyword':ward==='61'?'ward-61':'bare-zone10-south'}));
    }
  }
  // For offices without a zone number, permit only a uniquely matching exact name.
  const live=matches.filter(x=>x.liveNumber!==undefined||x.fallbackNumber!==undefined);
  if(live.length)matches=live;
  const numbers=[...new Set(matches.map(x=>String(x.number).replace(/\D/g,'').replace(/^880/,'0')))];
  console.log('[REACTION OFFICE RESOLVE]',JSON.stringify({wantedId:id,wantedName:wanted.name,registryCount:rows.length,matched:matches.map(x=>x.id||x.name),validNumbers:numbers.length}));
  console.log('[V301 OFFICE MATCH STAGES]',JSON.stringify({exact:exact.map(x=>x.id),candidateZones:[...new Set(candidates.map(officeZoneNumber).filter(x=>x!==null))],matches:matches.map(x=>({id:x.id,name:x.name,last4:String(x.number).replace(/\D/g,'').slice(-4)})),uniqueNumbers:numbers.length}));
  if(numbers.length!==1){
    console.warn('[REACTION OFFICE NOT RESOLVED]',JSON.stringify({wantedId:id,wantedName:wanted.name,reason:numbers.length?'ambiguous':'missing-number'}));
    return null;
  }
  return {...matches[0],number:numbers[0]};
}
let formatMatchRegistrar=null;
module.exports.setFormatMatchRegistrar=function(registrar){
  if(typeof registrar!=='function')throw new Error('Format registrar must be a function');
  formatMatchRegistrar=registrar;
};
function formatIntakeStatus(session){
  const state=String(session?.state||'received');
  if(state==='completed')return 'completed';
  if(state==='cancelled')return 'cancelled';
  if(session?.formatIntakeError)return 'failed';
  if(session?.parserPending)return 'parsing';
  if(/error|failed|failure|tab-missing/i.test(state))return 'failed';
  if(['awaiting-phone','awaiting-otp','submitting-otp','preview-error'].includes(state))return 'waiting-otp';
  if(['waiting-extension','starting','filling','uploading','documents','opening-preview','awaiting-phone','awaiting-otp','submitting-otp'].includes(state))return 'processing';
  if(['collecting-documents','waiting-parent-certificate','review-await-reaction','gender-await-reaction','choose-district','birthplace-district-required','address','profile-await-new-reaction'].includes(state))return 'in-progress';
  return state||'received';
}
function updateFormatIntake(session,status,extra={}){
  if(!session||typeof session!=='object')return null;
  let id=String(session.formatIntakeId||'');
  if(id && formatIntakeDeletedIds.has(id)) return null;
  if(!id){
    id=crypto.randomUUID();session.formatIntakeId=id;
    const record={id,serial:nextFormatIntakeSerial++,customerJid:String(session.jid||session.authorizedJid||''),customerNumber:String(session.jid||session.authorizedJid||'').split('@')[0],receivedAt:Number(session.formatReceivedAt||Date.now()),status:'received',applicationNumber:'',sessionKey:'',officeId:'',officeName:'',dob:String(session.formatDob||session.data?.person?.birthDate||''),name:'',originalText:String(session.raw||''),recognition:String(session.formatRecognition||'strong-regex'),recognitionReason:String(session.formatRecognitionReason||''),regexMatch:session.formatRegexMatch||{},lastUpdatedAt:Date.now()};
    formatIntakeRecords.set(id,record);
  }
  const record=formatIntakeRecords.get(id)||{id,serial:nextFormatIntakeSerial++,customerJid:String(session.jid||session.authorizedJid||''),customerNumber:String(session.jid||session.authorizedJid||'').split('@')[0],receivedAt:Date.now()};
  if(record.status==='rejected') return record;
  const person=session.data?.person||{};
  record.customerJid=String(session.jid||record.customerJid||'');
  record.customerNumber=String(record.customerJid||'').split('@')[0];
  record.dob=String(person.birthDate||session.formatDob||record.dob||'');
  record.originalText=String(session.raw||record.originalText||'');
  record.recognition=String(session.formatRecognition||record.recognition||'strong-regex');
  record.recognitionReason=String(session.formatRecognitionReason||record.recognitionReason||'');
  record.regexMatch=session.formatRegexMatch||record.regexMatch||{};
  record.name=String(person.nameBn||person.nameEn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ')||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')||record.name||'');
  record.sessionKey=String(session.sessionKey||record.sessionKey||'');
  record.applicationNumber=String(session.applicationNumber||record.applicationNumber||'');
  record.officeId=String(session.reviewCommand?.office?.id||record.officeId||'');
  record.officeName=String(session.reviewCommand?.office?.name||record.officeName||'');
  record.status=String(status||formatIntakeStatus(session));
  record.lastUpdatedAt=Date.now();
  if(extra&&typeof extra==='object')Object.assign(record,extra);
  formatIntakeRecords.set(id,record);
  return record;
}
function dobDayMonth(value){
  const raw=String(value||'').trim().replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
  let m=raw.match(/^(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4})$/);
  if(m)return `${String(Number(m[1])).padStart(2,'0')}-${String(Number(m[2])).padStart(2,'0')}`;
  m=raw.match(/^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})$/);
  if(m)return `${String(Number(m[3])).padStart(2,'0')}-${String(Number(m[2])).padStart(2,'0')}`;
  return '';
}
function completeMatchingFormatIntake(session, applicationNumber){
  const customerJid=String(session?.jid||'');
  const key=dobDayMonth(session?.data?.person?.birthDate||session?.formatDob||'');
  if(!customerJid||!key){console.warn('[FORMAT MATCH] missing customer or DOB; no format marked completed');return null;}
  const candidates=[...formatIntakeRecords.values()].filter(row=>
    String(row.customerJid||'')===customerJid &&
    !['completed','cancelled','rejected','deleted'].includes(String(row.status||'')) &&
    dobDayMonth(row.dob)===key
  );
  if(candidates.length!==1){
    console.warn('[FORMAT MATCH] '+(candidates.length?'ambiguous':'no-match'),JSON.stringify({customerJid,dobDayMonth:key,candidates:candidates.map(x=>x.serial)}));
    return null;
  }
  const row=candidates[0];
  row.status='completed';
  row.applicationNumber=String(applicationNumber||'');
  row.sessionKey=String(session.sessionKey||row.sessionKey||'');
  row.officeId=String(session.reviewCommand?.office?.id||row.officeId||'');
  row.officeName=String(session.reviewCommand?.office?.name||row.officeName||'');
  row.completedAt=Date.now();row.lastUpdatedAt=Date.now();
  formatIntakeRecords.set(row.id,row);persistState();
  console.log('[FORMAT MATCH] completed',JSON.stringify({serial:row.serial,applicationNumber:row.applicationNumber,dobDayMonth:key}));
  return row;
}
function syncFormatIntakeRecords(){
  const activeById=new Map();
  for(const session of applicationSessions.values())if(session?.formatIntakeId)activeById.set(String(session.formatIntakeId),session);
  for(const session of sessions.values())if(session?.formatIntakeId&&!activeById.has(String(session.formatIntakeId)))activeById.set(String(session.formatIntakeId),session);
  for(const [id,session] of activeById)updateFormatIntake(session,formatIntakeStatus(session));
  // Keep a useful operational history without allowing the state file to grow forever.
  const cutoff=Date.now()-30*86400000;
  for(const [id,row] of formatIntakeRecords)if(['completed','cancelled','rejected'].includes(String(row.status))&&Number(row.receivedAt||0)<cutoff)formatIntakeRecords.delete(id);
  while(formatIntakeRecords.size>5000){const terminal=[...formatIntakeRecords.entries()].filter(([,row])=>['completed','cancelled','rejected'].includes(String(row.status))).sort((a,b)=>Number(a[1].receivedAt||0)-Number(b[1].receivedAt||0))[0];if(!terminal)break;formatIntakeRecords.delete(terminal[0]);}
}
function pendingFormatIntakeRows(){
  syncFormatIntakeRecords();
  return [...formatIntakeRecords.values()].sort((a,b)=>Number(a.serial||0)-Number(b.serial||0)).map(row=>({...row,pending:!['completed','cancelled','rejected'].includes(String(row.status))}));
}

async function persistParsedFormatMapping(jid,session){
  // Format-time DOB/LID database saving is disabled so format arrival does not create extra DOB entries.
  return true;
}

module.exports.repairRecentFormatMappings=async function(){
  // Disabled: do not re-save format mappings automatically.
  return;
};

let officeMatchRegistrar = null;
function registerSubmittedOfficeMapping(row){
  if(typeof officeMatchRegistrar!=='function')throw new Error('Office mapping bridge not attached');
  const person=row.session?.data?.person||{};
  const result=officeMatchRegistrar({
    applicationNumber:row.applicationNumber,birthDate:row.birthDate||person.birthDate||'',
    customerJid:row.jid,
    nameBn:row.nameBn||person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' '),
    nameEn:row.nameEn||person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' '),
    officeId:row.officeId||row.session?.reviewCommand?.office?.id||'',
    officeName:row.officeLabel||row.session?.reviewCommand?.office?.name||''
  });
  if(String(row.jid||'').endsWith('@g.us')&&String(result?.recordType||'').startsWith('skipped-'))throw new Error('Customer group membership verification pending');
  row.officeMatchRegistered=true;row.officeMatchPolicyVersion=334;
  return result;
}
module.exports.setOfficeMatchRegistrar = function(registrar) {
  if(typeof registrar!=='function')throw new Error('Office match registrar must be a function');
  officeMatchRegistrar=registrar;
  // Repair recent completed handoffs whose old policy incorrectly marked a
  // skipped customer/group registration as successful. Never resend documents.
  let repaired=0;
  for(const row of submittedApplicationReactionMap.values()){
    if(row.deliveryStatus!=='completed'||row.officeMatchPolicyVersion===334||Date.now()-Number(row.createdAt||0)>3*86400000)continue;
    try{registerSubmittedOfficeMapping(row);repaired++;}catch(error){console.warn('[V333 MAPPING REPAIR PENDING]',row.applicationNumber,error.message);}
  }
  if(repaired){persistState();console.log('[V333 COMPLETED MAPPINGS RECHECKED]',repaired);}
};
const submittedReactionInFlight = new Set();
async function handleSubmittedApplicationReaction(jid,targetIds,reactionText){
  if(!String(reactionText||''))return false;
  const now=Date.now();
  for(const [id,row] of submittedApplicationReactionMap){if(now-row.createdAt>3*86400000)submittedApplicationReactionMap.delete(id);}
  for(const rawId of targetIds||[]){
    const id=String(rawId||'');
    const row=submittedApplicationReactionMap.get(id);
    if(!row)continue;
    if(row.jid!==jid){console.warn('[REACTION OFFICE CHAT MISMATCH]',id,jid);continue;}
    if(row.deliveryStatus==='completed'){if(row.officeMatchPolicyVersion!==334){registerSubmittedOfficeMapping(row);persistState();}console.log('[REACTION ALREADY DELIVERED]',id);return true;}
    console.log('[REACTION APPLICATION MATCH]',JSON.stringify({messageId:id,applicationNumber:row.applicationNumber,officeId:row.session?.reviewCommand?.office?.id,documents:(row.documents||[]).length}));
    if(submittedReactionInFlight.has(id)){console.log(`[REACTION DUPLICATE BLOCKED] ${row.applicationNumber} → ${id}`);return true;}
    submittedReactionInFlight.add(id);
    try{
      const office=resolveReactionOffice({...row.session,officeLabel:row.officeLabel,officeName:row.officeName,officeId:row.officeId});
      if(!office)throw new Error('নির্বাচিত Office শনাক্ত হয়নি অথবা একাধিক ভিন্ন Office মিলে গেছে; CMD-এর [V301 OFFICE MATCH STAGES] দেখুন।');
      const target=(String(office.number).replace(/\D/g,'').replace(/^0/,'880'))+'@s.whatsapp.net';
      const person=row.session?.data?.person||{};
      const name=row.nameBn||person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ')||'';
      const english=row.nameEn||person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')||'';
      const dob=row.birthDate||person.birthDate||'';
      const officeLabel=String(row.officeLabel||office.name||office.id||'').replace(/\(?\+?(?:880|0)1[0-9\s-]{8,15}\)?/g,'').trim();
      const details=[
        `আবেদন নম্বর: ${row.applicationNumber}`,
        `নাম: ${name||'পাওয়া যায়নি'}`,
        `English name: ${english||'পাওয়া যায়নি'}`,
        `অফিস: ${officeLabel||'পাওয়া যায়নি'}`,
        `জন্মতারিখ: ${dob||'পাওয়া যায়নি'}`
      ].join('\n');
      // Persist each successful send before the next network operation. On a retry,
      // reuse the recorded office target and skip confirmed sends.
      if(row.deliveryTarget && row.deliveryTarget!==target && (row.detailsMessageId || Object.keys(row.sentDocumentIds||{}).length))
        throw new Error('আগের আংশিক ডেলিভারির Office বদলেছে; ভুল অফিসে ডুপ্লিকেট পাঠানো বন্ধ করা হয়েছে');
      row.deliveryTarget=target;row.deliveryStatus='sending';persistState();
      if(!row.detailsMessageId){
        const textResult=await socket.sendMessage(target,{text:details});
        if(!textResult?.key?.id)throw new Error('Office-এ আবেদন তথ্য send confirmation পাওয়া যায়নি');
        row.detailsMessageId=textResult.key.id;persistState();
      }
      let sent=0;
      row.sentDocumentIds=row.sentDocumentIds||{};
      const textOnlyOffice=isTextOnlyReactionOffice(office, row);
      if(textOnlyOffice){
        // Never open, read, upload, or forward documents for Zone-01/Zone-07.
        row.documentsBlockedByPolicy=true;
        row.documentDeliveryPolicy='application-info-only-zone-01-07';
        row.blockedDocumentCount=[...new Set(row.documents||[])].filter(Boolean).length;
        console.log(`[REACTION DOCUMENT POLICY] ${office.id||office.name} → TEXT ONLY; blocked=${row.blockedDocumentCount}`);
      }
      if (!textOnlyOffice) for(const [index,file] of [...new Set(row.documents||[])].entries()){
        if(row.sentDocumentIds[String(index)]){sent++;continue;}
        if(!file||!fs.existsSync(file))throw new Error(`Document ${index+1} ফাইল পাওয়া যায়নি; পুনরায় পাঠানো প্রয়োজন`);
        const buffer=fs.readFileSync(file);
        const ext=path.extname(file).toLowerCase();
        const caption=`${row.applicationNumber} Documents ${index+1}`;
        let mediaResult;
        if(['.jpg','.jpeg','.png','.webp'].includes(ext)){
          mediaResult=await socket.sendMessage(target,{image:buffer,caption});
        }else if(ext==='.pdf'){
          mediaResult=await socket.sendMessage(target,{document:buffer,mimetype:'application/pdf',fileName:path.basename(file),caption});
        }else{
          mediaResult=await socket.sendMessage(target,{document:buffer,fileName:path.basename(file),caption});
        }
        if(!mediaResult?.key?.id)throw new Error(`Document ${index+1} send confirmation পাওয়া যায়নি`);
        row.sentDocumentIds[String(index)]=mediaResult.key.id;persistState();
        sent++;
      }
      // Persist the original customer's DOB/application mapping in the V5.6
      // Office-return database. Keep the reaction pending if this fails.
      if (typeof officeMatchRegistrar !== 'function') throw new Error('V219 office-match bridge not attached');
      if(!row.officeMatchRegistered||row.officeMatchPolicyVersion!==334)registerSubmittedOfficeMapping(row);
      row.deliveryStatus='completed';row.completedAt=Date.now();persistState();
      // Keep the completed mapping for idempotent repeated reactions; do not unlink documents here.
      if(textOnlyOffice){
        const blocked=Number(row.blockedDocumentCount||0);
        await send(row.jid||jid,`✅ ${office.name||office.id}: তথ্য ✓${blocked?` (${blocked} doc বাদ)`:''}`);
      }else{
        await send(row.jid||jid,`✅ ${office.name||office.id}: তথ্য + ${sent} doc ✓`);
      }
      console.log(`[REACTION OFFICE HANDOFF] ${row.applicationNumber} → ${office.id||office.name} → docs=${sent} → textOnly=${textOnlyOffice}`);
      return true;
    } catch(error) {
      row.deliveryStatus='pending-retry';row.lastDeliveryError=String(error?.message||error);persistState();
      console.warn('[REACTION OFFICE PENDING RETRY]',id,row.lastDeliveryError);
      throw error;
    } finally { submittedReactionInFlight.delete(id); }
  }
  return false;
}
async function handleIncomingReactionEntries(reactions){
  for(const entry of reactions||[]){
    const jid=entry.key?.remoteJid || entry.reaction?.key?.remoteJid;
    if(!jid || !entry.reaction?.text)continue;
    const targetIds=reactionTargetIds(entry);
    console.log('[V294 REACTION EVENT]',JSON.stringify({jid,targetIds,emoji:entry.reaction.text}));
    if(await handleSubmittedApplicationReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Application Office reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleOfficeCommandReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Office command reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleGenderReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'লিঙ্গ reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
    await handleReviewReaction(jid,targetIds[0]||'',entry.reaction.text).catch(error=>send(jid,'Reaction-এর পরে Document ধাপ শুরু হয়নি: '+error.message).catch(console.warn));
  }
}
module.exports.handleIncomingReactionEntries=handleIncomingReactionEntries;
module.exports.isTextOnlyReactionOffice=isTextOnlyReactionOffice;
async function handleOfficeCommandReaction(jid,targetIds,reactionText){
  if(!String(reactionText||'')) return false;
  for(const id of (Array.isArray(targetIds)?targetIds:[targetIds])){
    const row=officeCommandReactionMap.get(String(id||''));
    if(!row || row.jid!==jid) continue;
    officeCommandReactionMap.delete(String(id)); // one reaction = one execution
    await send(jid,`✅ নির্বাচিত: ${row.command}`);
    await beginOfficeApplicationCommand(jid,row.command);
    return true;
  }
  return false;
}
const clean = value => String(value ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
function quotedMediaRawOf(message){
  const m=message?.message||{};
  const ctx=m.extendedTextMessage?.contextInfo||m.imageMessage?.contextInfo||m.documentMessage?.contextInfo||m.videoMessage?.contextInfo||{};
  const q=ctx.quotedMessage||{};
  if(!ctx.stanzaId) return null;
  const hasImage=!!q.imageMessage;
  const quotedMime=String(q.documentMessage?.mimetype||'');
  const hasImageDocument=!!q.documentMessage && /^image\/(?:jpeg|jpg|png|webp)$/i.test(quotedMime);
  const hasPdfDocument=!!q.documentMessage && /^application\/pdf$/i.test(quotedMime);
  if(!hasImage&&!hasImageDocument&&!hasPdfDocument) return null;
  return {key:{remoteJid:message?.key?.remoteJid||'',id:ctx.stanzaId,participant:ctx.participant||'',fromMe:false},message:q};
}
// V254: persistent per-group command mapping. Only owner-authored messages may start workflows.
const groupCommandsFile=path.join(__dirname,'..','group-application-commands.json');
function groupCommands(){try{const v=JSON.parse(fs.readFileSync(groupCommandsFile,'utf8'));return v&&typeof v==='object'?v:{}}catch(_){return {}}}
function groupCommandFor(message){const jid=String(message?.key?.remoteJid||'');if(!jid.endsWith('@g.us')||message?.key?.fromMe!==true)return '';return String(groupCommands()[jid]?.command||'').trim()}
function quotedDocumentIdentity(message){const ctx=message?.message?.extendedTextMessage?.contextInfo||message?.message?.imageMessage?.contextInfo||message?.message?.documentMessage?.contextInfo||{};return String(ctx.stanzaId||'')}
function isQuotedDocumentTrigger(text){
  // Any typed Bangla/English letter (and ordinary short text containing one) is enough.
  // The quoted payload itself must be an image/document; random unquoted text is never a document.
  return /[A-Za-z\u0980-\u09FF]/u.test(String(text||''));
}
function quotedTextOf(message){
  const m=message?.message||{};
  const ctx=m.extendedTextMessage?.contextInfo||m.imageMessage?.contextInfo||m.documentMessage?.contextInfo||m.videoMessage?.contextInfo||{};
  const q=ctx.quotedMessage||{};
  return clean(q.conversation||q.extendedTextMessage?.text||q.imageMessage?.caption||q.documentMessage?.caption||q.videoMessage?.caption||'');
}
function extractSourceJidMeta(message, fallbackJid=''){
  const m=message?.message||{};
  const ctx=m.extendedTextMessage?.contextInfo||m.imageMessage?.contextInfo||m.documentMessage?.contextInfo||m.videoMessage?.contextInfo||{};
  const candidates=[
    ctx.remoteJid,
    ctx.participant,
    ctx.forwardedFrom,
    message?.key?.remoteJid,
    message?.key?.participant,
    fallbackJid
  ].map(v=>String(v||'').trim()).filter(Boolean);
  const groupId=candidates.find(id=>id.endsWith('@g.us'))||'';
  const originJid=candidates.find(id=>id.endsWith('@lid')||id.endsWith('@s.whatsapp.net')||id.endsWith('@g.us'))||String(fallbackJid||'');
  return { originJid, groupId };
}
// A quoted source message supplied with an Office/Application command is application
// input, not a new Format-detection event. Never reject or block the application
// because the quoted text does not satisfy the Format-only Strong Regex gate.
async function ingestQuotedFormatAfterCommand(jid, raw, sourceMeta=null){
  const text=clean(raw||''); if(!text)return false;
  const session=sessions.get(jid); if(!session||session.state!=='react-format')return false;
  const verdict=await module.exports.classifyFormatText(text);
  session.raw=text; session.preReviewDocuments=true; session.collageEligible=true;
  session.jid=jid;session.formatReceivedAt=session.formatReceivedAt||Date.now();
  if(sourceMeta?.originJid) session.sourceOriginJid=sourceMeta.originJid;
  if(sourceMeta?.groupId) session.sourceGroupId=sourceMeta.groupId;
  session.formatDob=verdict.isFormat?(verdict.dobRaw||''):(session.formatDob||'');
  session.formatRegexMatch=verdict.isFormat?(verdict.matched||{}):{};
  session.formatRecognition=verdict.isFormat?'strong-regex':'application-input';
  session.formatRecognitionReason=verdict.isFormat?verdict.reason:'regex-bypassed-for-application';
  delete session.formatIntakeError;
  if(verdict.isFormat) updateFormatIntake(session,'parsing',{recognition:'strong-regex',recognitionReason:verdict.reason});
  session.state='collecting-documents'; session.parserPending=true; sessions.set(jid,session);persistState();
  await send(jid,'✅ ফরম্যাট নেওয়া হয়েছে। Document পাঠান।');
  try{
    const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
    if(parsed.fallback) await send(jid,'⚠️ API নেই • Local Rules');
    session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
    await persistParsedFormatMapping(jid,session);
    await askMissingParentOrDocuments(jid,session);
  }catch(error){session.parserPending=false;session.formatIntakeError=String(error?.message||error);updateFormatIntake(session,'failed',{error:session.formatIntakeError});sessions.set(jid,session);persistState();await send(jid,'❌ Parse ত্রুটি: '+error.message);}
  return true;
}


function birthYearFromData(data) {
  const value=String(data?.person?.birthDate||'');
  const match=value.match(/(?:^|[\/-])((?:19|20)\d{2})(?:$|[\/-])/);
  return Number(match?.[1]||0);
}

function findLocalChrome() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    process.platform === 'win32' && process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.platform === 'win32' && process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.platform === 'win32' && process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.platform === 'win32' && process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.platform === 'win32' && process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate)) || '';
}

async function openLocalRenderer() {
  try {
    const browser = await puppeteer.connect({
      browserURL: process.env.CHROME_CDP || 'http://127.0.0.1:9222',
      protocolTimeout: 120000
    });
    return {browser, launched:false};
  } catch (connectError) {
    const executablePath = findLocalChrome();
    if (!executablePath) {
      throw new Error('Chrome executable পাওয়া যায়নি। CHROME_PATH সেট করুন।');
    }
    // Certificate/card rendering is a local HTML-only job. Launching an
    // isolated headless Chrome removes the 9222 dependency and never touches
    // the operator's BDRIS profile/session.
    const browser = await puppeteer.launch({
      executablePath,
      headless:true,
      args:['--no-first-run','--disable-background-networking','--allow-file-access-from-files']
    });
    return {browser, launched:true};
  }
}

function addressSummary(address={}) {
  const distinct=values=>[...new Set(values.map(value=>String(value||'').trim()).filter(Boolean))].join(', ');
  return {
    bn:distinct([address.houseRoadBn,address.villageBn,address.postOfficeBn,address.union,address.upazila,address.district,address.division]),
    en:distinct([address.houseRoadEn,address.villageEn,address.postOfficeEn,address.unionEn,address.upazilaEn,address.districtEn,address.divisionEn])
  };
}

async function renderReactReview(session, reviewToken) {
  // Local review renderer only: original format on the left, filled review on the right.
  const executablePath=findLocalChrome();
  if(!executablePath) throw new Error('Review screenshot নিতে Chrome পাওয়া যায়নি; CHROME_PATH দিন');
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const data=session?.data||{}, person=data.person||{}, father=data.father||{}, mother=data.mother||{};
  const raw=String(session?.raw||'').trim();
  const full=(a,b)=>[a,b].map(x=>String(x||'').trim()).filter(Boolean).join(' ');
  const line=(label,value)=>`<div class="line"><b>${esc(label)}</b><span>${esc(value||'—')}</span></div>`;
  const addrText=a=>[a?.houseRoadBn,a?.villageBn,a?.postOfficeBn,a?.union,a?.upazila,a?.district,a?.division,a?.ward?('ওয়ার্ড - '+a.ward):''].filter(Boolean).join(', ');
  const addrEn=a=>[a?.houseRoadEn,a?.villageEn,a?.postOfficeEn,a?.postCode].filter(Boolean).join(', ');
  const addr=(title,a)=>`<section class="address"><h3>${esc(title)}</h3><p>${esc(addrText(a)||'—')}</p><p class="en">${esc(addrEn(a)||'')}</p></section>`;

  // Mark only exact values already present in the original format. Never alter/guess source text.
  const markValues=[
    full(person.firstNameBn,person.lastNameBn), full(person.firstNameEn,person.lastNameEn),
    person.firstNameBn,person.lastNameBn,person.firstNameEn,person.lastNameEn,
    person.birthDate,person.gender,
    father.nameBn,father.nameEn,mother.nameBn,mother.nameEn
  ].map(v=>String(v||'').trim()).filter(v=>v.length>1).sort((a,b)=>b.length-a.length);
  const uniq=[...new Set(markValues)];
  const highlightedRaw=(()=>{
    if(!raw) return '—';
    let pos=0,out='';
    while(pos<raw.length){
      let bestAt=-1,best='';
      for(const value of uniq){
        const at=raw.indexOf(value,pos);
        if(at!==-1 && (bestAt===-1 || at<bestAt || (at===bestAt && value.length>best.length))){bestAt=at;best=value;}
      }
      if(bestAt===-1){out+=esc(raw.slice(pos));break;}
      out+=esc(raw.slice(pos,bestAt));
      out+=`<mark>${esc(best)}</mark>`;
      pos=bestAt+best.length;
    }
    return out;
  })();

  const html=`<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}html,body{margin:0;background:#eaf5fb;color:#111;font-family:"Noto Sans Bengali","Noto Sans",Arial,sans-serif}.page{width:1500px;margin:auto;background:#edf8fe;min-height:900px;border-top:4px solid #1476a8}.nameHead{background:#fff;padding:20px 28px;border-bottom:3px solid #167cab}.nameHead h1{margin:0 0 5px;font-size:31px}.nameHead h2{margin:0;font-size:25px;color:#183c5c}.body{padding:22px 34px 28px}.notice{color:#9a322a;font-size:15px;font-weight:700;margin:0 0 18px}.reviewLayout{display:grid;grid-template-columns:38% 62%;gap:20px;align-items:start}.sourcePanel{background:#fff;border:1px solid #cbdde7;min-height:720px}.sourceTitle,.title{background:linear-gradient(#d8f1fc,#c8e9f7);color:#315e75;padding:9px 12px;font-size:16px;font-weight:700;border-bottom:1px solid #c2dce8}.raw{padding:16px 18px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:15px;line-height:1.65}.raw mark{background:#ffe66d;color:#111;padding:1px 3px;border-radius:3px;font-weight:800;box-shadow:inset 0 -1px 0 #d7b600}.panel{background:#fff;border:1px solid #cbdde7;margin:0 0 15px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:0 28px;padding:13px 16px}.line{display:grid;grid-template-columns:48% 52%;padding:5px 0;font-size:14px}.line b{font-weight:700}.line span{font-weight:600}.addresses{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:15px}.address{background:#fff;border:1px solid #cbdde7;min-height:130px}.address h3{margin:0;background:linear-gradient(#d8f1fc,#c8e9f7);color:#315e75;padding:8px 12px;font-size:15px}.address p{margin:11px 12px 3px;font-size:13px;line-height:1.55}.address .en{margin-top:2px;color:#333}.parents{display:grid;grid-template-columns:1fr 1fr;gap:14px}.footer{text-align:center;color:#60717b;font-size:11px;padding:8px 0 16px}.ready{visibility:visible}.page{visibility:hidden}body.ready .page{visibility:visible}
  </style></head><body><main class="page"><header class="nameHead"><h1>বাংলা নাম: ${esc(full(person.firstNameBn,person.lastNameBn)||'—')}</h1><h2>English name: ${esc(full(person.firstNameEn,person.lastNameEn)||'—')}</h2></header><div class="body"><p class="notice">আবেদনপত্রটি সাবমিট করার পূর্বে মূল ফরম্যাটের সঙ্গে সকল তথ্য মিলিয়ে নিন।</p><div class="reviewLayout"><aside class="sourcePanel"><div class="sourceTitle">মূল ফরম্যাট</div><div class="raw">${highlightedRaw}</div></aside><div class="reviewRight"><section class="panel"><div class="title">নিবন্ধনাধীন ব্যক্তির পরিচিতি</div><div class="grid">${line('নামের প্রথম অংশ বাংলায়',person.firstNameBn)}${line('নামের শেষ অংশ বাংলায়',person.lastNameBn)}${line('নামের প্রথম অংশ ইংরেজিতে',person.firstNameEn)}${line('নামের শেষ অংশ ইংরেজিতে',person.lastNameEn)}${line('জন্ম তারিখ (খ্রি.)',person.birthDate)}${line('পিতা ও মাতার কততম সন্তান',person.childOrder)}${line('লিঙ্গ',person.gender)}</div></section><div class="addresses">${addr('জন্মস্থানের ঠিকানা',data.birthPlace)}${addr('স্থায়ী ঠিকানা',data.permanentAddress)}${addr('বর্তমান ঠিকানা',data.presentAddress)}</div><div class="parents"><section class="panel"><div class="title">পিতার তথ্য</div><div class="grid" style="grid-template-columns:1fr">${line('পিতার নাম বাংলায়',father.nameBn)}${line('পিতার নাম ইংরেজিতে',father.nameEn)}${line('পিতার জন্ম নিবন্ধন নম্বর',father.brn)}${line('পিতার জন্ম তারিখ',father.birthDate)}${line('পিতার জাতীয়তা',father.nationality)}</div></section><section class="panel"><div class="title">মাতার তথ্য</div><div class="grid" style="grid-template-columns:1fr">${line('মাতার নাম বাংলায়',mother.nameBn)}${line('মাতার নাম ইংরেজিতে',mother.nameEn)}${line('মাতার জন্ম নিবন্ধন নম্বর',mother.brn)}${line('মাতার জন্ম তারিখ',mother.birthDate)}${line('মাতার জাতীয়তা',mother.nationality)}</div></section></div></div></div></div><div class="footer">BDRIS Application Review • Bot generated preview</div></main><script>document.fonts.ready.then(()=>document.body.classList.add('ready')).catch(()=>document.body.classList.add('ready'));setTimeout(()=>document.body.classList.add('ready'),700)</script></body></html>`;
  const browser=await puppeteer.launch({executablePath,headless:true,args:['--no-first-run','--disable-background-networking','--disable-dev-shm-usage']});
  try{const page=await browser.newPage();await page.setViewport({width:1500,height:1000,deviceScaleFactor:1});await page.setContent(html,{waitUntil:'domcontentloaded',timeout:15000});await page.waitForSelector('body.ready .page',{timeout:5000}).catch(()=>{});const target=await page.$('.page');if(!target)throw new Error('Review screenshot layout তৈরি হয়নি');return await screenshotVisibleElement(page,target,{type:'jpeg',quality:92},'review-preview');}finally{await browser.close().catch(()=>{});}
}


// V211: guard all element captures against Puppeteer's zero-width layout error.
// Prefer the original element capture; retry after fonts/images/layout settle.
// Last resort: screenshot the page (never call element.screenshot on zero-size nodes).
async function screenshotVisibleElement(page, element, options, label) {
  if (!element) throw new Error(`${label}: screenshot element missing`);
  for (let attempt=0; attempt<3; attempt++) {
    const geometry = await element.evaluate(async el => {
      if (document.fonts?.ready) await document.fonts.ready;
      const rect=el.getBoundingClientRect();
      const style=getComputedStyle(el);
      return {width:rect.width,height:rect.height,display:style.display,visibility:style.visibility};
    }).catch(e => ({error:e.message}));
    console.log('[SCREENSHOT V211]',label,'attempt='+ (attempt+1),JSON.stringify(geometry));
    if (geometry.width>0 && geometry.height>0 && geometry.display!=='none' && geometry.visibility!=='hidden') {
      try { return await element.screenshot(options); }
      catch(e) { console.warn('[SCREENSHOT V211] element capture failed',label,e.stack||e.message); if(!/Node has 0 (width|height)/i.test(e.message)) throw e; }
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))).catch(()=>{});
    await new Promise(resolve => setTimeout(resolve, 250*(attempt+1)));
  }
  // Page screenshot is a safe fallback: page.screenshot does not require element dimensions.
  console.warn('[SCREENSHOT V211] page fallback',label);
  return await page.screenshot({...options, fullPage:true});
}

async function renderPreviewSnapshot(snapshot, applicant) {
  if(!snapshot?.html) throw new Error('Preview DOM snapshot পাওয়া যায়নি');
  const executablePath=findLocalChrome();
  if(!executablePath) throw new Error('Chrome executable পাওয়া যায়নি। CHROME_PATH সেট করুন।');
  const browser=await puppeteer.launch({
    executablePath,headless:true,
    args:['--no-first-run','--disable-background-networking','--allow-file-access-from-files']
  });
  let page;
  try{
    page=await browser.newPage();
    const width=Math.max(1000,Math.min(1920,Number(snapshot.fullWidth||snapshot.width)||1365));
    await page.setViewport({width,height:900,deviceScaleFactor:1});
    await page.setContent(String(snapshot.html),{waitUntil:'domcontentloaded',timeout:30000});
    console.log('[V301 PREVIEW DOM]',JSON.stringify(await page.evaluate(()=>({textLength:document.body?.innerText?.length||0,nameLabels:[...document.querySelectorAll('td,th,span,div,label')].map(x=>(x.innerText||'').trim()).filter(x=>/নামের (প্রথম|শেষ) অংশ/.test(x)&&x.length<100).slice(0,16)}))));
    const previewFont=path.join(__dirname,'..','..','Make-Server','fonts','NotoSerifBengali-Regular.ttf');
    if(fs.existsSync(previewFont))await page.addStyleTag({content:'@font-face{font-family:BDRISPreviewBangla;src:url(data:font/ttf;base64,'+fs.readFileSync(previewFont).toString('base64')+')}'});
    if(applicant){
      // V311: Screenshot-only enrichment. The real BDRIS page and submitted data
      // are never changed. Fill empty rendered preview values from this session JSON.
      const fillReport=await page.evaluate(require('./preview-name-fill'),applicant);
      console.log('[V326 PREVIEW NAME FILL]',JSON.stringify(fillReport));
      if(fillReport.missing.length)console.warn('[V326 PREVIEW NAME MISSING]',fillReport.missing.join(','));
    }
    await page.addStyleTag({content:`
      html,body{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;overflow-y:visible!important}
      body{position:static!important}
    `});
    await page.evaluate(()=>{
      document.querySelectorAll('*').forEach(node=>{
        const style=getComputedStyle(node);
        if(node.scrollHeight>node.clientHeight+8 && /hidden|auto|scroll/.test(style.overflowY||style.overflow)){
          node.style.setProperty('height','auto','important');
          node.style.setProperty('max-height','none','important');
          node.style.setProperty('overflow','visible','important');
          node.style.setProperty('overflow-y','visible','important');
        }
      });
    });
    await new Promise(resolve=>setTimeout(resolve,500));
    await page.evaluate(async()=>{if(document.fonts?.ready) await document.fonts.ready;});
    const dimensions=await page.evaluate(()=>{
      const nodes=[document.documentElement,document.body,...document.querySelectorAll('body *')];
      const bottom=Math.ceil(nodes.reduce((max,node)=>{const value=node.getBoundingClientRect().bottom+window.scrollY;return Number.isFinite(value)?Math.max(max,value):max;},0));
      return {height:Math.max(document.documentElement.scrollHeight,document.body?.scrollHeight||0,bottom,1)};
    });
    if(!Number.isFinite(dimensions.height)||dimensions.height<100)throw new Error('পূর্ণ Preview-এর উচ্চতা পাওয়া যায়নি');
    await page.setViewport({width,height:Math.max(900,Math.min(2000,dimensions.height)),deviceScaleFactor:1});
    return await page.screenshot({type:'jpeg',quality:90,fullPage:true,captureBeyondViewport:true});
  }finally{
    if(page) await page.close().catch(()=>{});
    await browser.close().catch(()=>{});
  }
}

function xmlEscape(value) {
  return String(value??'').replace(/[&<>"']/g,char=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'
  })[char]);
}

function applicantNames(data){
  const person=data?.person||{};
  return {
    bn:person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' '),
    en:person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')
  };
}

async function addApplicantNameHeader(buffer,nameBn,nameEn) {
  if(!buffer?.length||(!nameBn&&!nameEn)) return buffer;
  const meta=await sharp(buffer,{failOn:'none'}).metadata();
  const width=Math.max(800,meta.width||1200);
  const headerHeight=150;
  const bnSize=Math.max(27,Math.min(46,Math.round(width/31)));
  const enSize=Math.max(23,Math.min(38,Math.round(width/37)));
  const svg=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${headerHeight}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <rect x="0" y="0" width="12" height="${headerHeight}" fill="#1479b8"/>
    <rect y="${headerHeight-4}" width="100%" height="4" fill="#1479b8"/>
    <text x="34" y="59" font-family="Nirmala UI, Noto Sans Bengali, sans-serif" font-size="${bnSize}" font-weight="700" fill="#111827">বাংলা নাম: ${xmlEscape(nameBn||'পাওয়া যায়নি')}</text>
    <text x="34" y="113" font-family="Segoe UI, Arial, sans-serif" font-size="${enSize}" font-weight="700" fill="#1f3f60">English name: ${xmlEscape(nameEn||'Not found')}</text>
  </svg>`);
  return sharp({create:{width,height:(meta.height||900)+headerHeight,channels:3,background:'#ffffff'}})
    .composite([{input:svg,left:0,top:0},{input:buffer,left:0,top:headerHeight}])
    .jpeg({quality:92,mozjpeg:true}).toBuffer();
}

// Render the supplied testimonial-generator page locally in the same Chrome
// instance used by the bridge. Never navigate to a public site with applicant data.
async function sendYearCertificate(jid, data) {
  const year = birthYearFromData(data);
  if (year < 2000 || year > 2026) return;
  const english = year >= 2018;
  const template = path.join(__dirname, '..', 'templates', 'testimonial-generator.html');
  let browser, page, launched = false;
  try {
    ({browser,launched} = await openLocalRenderer());
    page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 1300, deviceScaleFactor: 1.5 });
    await page.goto(pathToFileURL(template).href, { waitUntil: 'load', timeout: 30000 });
    const selected = await page.evaluate((record, selector) => {
      if (typeof parseAndGenerate !== 'function') throw new Error('Template parser পাওয়া যায়নি');
      document.getElementById('raw-data-bn').value = JSON.stringify(record);
      parseAndGenerate();
      const dob = document.getElementById('manual-dob').value;
      if (!dob || !document.querySelector(selector)) throw new Error('জন্মতারিখ বা template পাওয়া যায়নি');
      return dob;
    }, data, english ? '#english-printable-area' : '#printable-area');
    if (birthYearFromData({person:{birthDate:selected}}) !== year)
      throw new Error('Template-এর জন্মসাল ফরম্যাটের জন্মসালের সঙ্গে মেলেনি');
    const printSelector = english ? '#english-printable-area' : '#printable-area';
    // Reproduce the template's Print button output, not its two-column preview.
    // Keeping only a cloned A4 sheet prevents the other card, preview title,
    // overflow crop and responsive scale from entering the WhatsApp image.
    await page.evaluate(selector => {
      const source=document.querySelector(selector);
      if(!source) throw new Error('Print page পাওয়া যায়নি');
      const clone=source.cloneNode(true);
      clone.removeAttribute('id');
      clone.id='strict-print-page';
      clone.querySelectorAll('.preview-title,.no-print').forEach(node=>node.remove());
      document.body.replaceChildren(clone);
      document.documentElement.style.cssText='margin:0!important;padding:0!important;background:#fff!important;width:210mm!important;height:297mm!important;overflow:hidden!important';
      document.body.style.cssText='margin:0!important;padding:0!important;background:#fff!important;width:210mm!important;height:297mm!important;overflow:hidden!important';
      const style=document.createElement('style');
      style.textContent=`
        *{box-sizing:border-box}
        #strict-print-page{display:block!important;position:relative!important;width:210mm!important;height:297mm!important;min-height:297mm!important;max-height:297mm!important;margin:0!important;box-shadow:none!important;transform:none!important;transform-origin:top left!important;overflow:hidden!important;break-before:auto!important;page-break-before:auto!important}
        #strict-print-page.birth-page{margin:0!important;break-before:auto!important;page-break-before:auto!important}
        #strict-print-page .preview-title,#strict-print-page .no-print{display:none!important}`;
      document.head.appendChild(style);
    }, printSelector);
    await page.setViewport({width:794,height:1123,deviceScaleFactor:2});
    await page.evaluate(async()=>{
      if(document.fonts?.ready) await document.fonts.ready;
      await Promise.all([...document.images].map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=img.onerror=resolve;})));
    });
    const element = await page.$('#strict-print-page');
    const image = await screenshotVisibleElement(page,element,{ type: 'jpeg', quality: 90, captureBeyondViewport: true },'certificate-print');
    await sendImage(jid, image, english ? `টিকা কার্ড • জন্মসাল ${year}` : `প্রত্যয়নপত্র • জন্মসাল ${year}`);
    return image;
  } catch (error) {
    console.error('Certificate image error:', error);
    await send(jid, 'প্রত্যয়ন/টিকা কার্ডের ছবি পাঠানো যায়নি: ' + error.message);
    return null;
  } finally {
    if (page) await page.close().catch(() => {});
    if (browser) {
      if (launched) await browser.close().catch(() => {});
      else await browser.disconnect().catch(() => {});
    }
  }
}

async function createAdaptiveDocumentCollage(buffers) {
  const count=buffers.length;
  if(!count) throw new Error('Collage-এর ছবি পাওয়া যায়নি');
  if(count===1) return sharp(buffers[0],{failOn:'none'}).rotate().flatten({background:'#ffffff'})
    .jpeg({quality:92,mozjpeg:true}).toBuffer();
  // A tight two-column contact sheet keeps NID/document text much larger than
  // the former A4/three-column grid. Height follows the actual images, so no
  // large blank bands are added above or below the documents.
  const width=1600,margin=18,gap=16;
  const cols=2;
  const rows=Math.ceil(count/cols);
  const cellW=Math.floor((width-margin*2-gap*(cols-1))/cols);
  const prepared=[];
  for(const input of buffers){
    const item=await sharp(input,{failOn:'none'}).rotate().flatten({background:'#ffffff'})
      .resize({width:cellW,height:1100,fit:'inside',withoutEnlargement:false,background:'#ffffff'})
      .jpeg({quality:92,mozjpeg:true}).toBuffer({resolveWithObject:true});
    prepared.push(item);
  }
  const rowHeights=Array.from({length:rows},(_,row)=>
    Math.max(...prepared.slice(row*2,row*2+2).map(item=>item.info.height)));
  const height=margin*2+rowHeights.reduce((sum,value)=>sum+value,0)+gap*(rows-1);
  const composite=[];
  let top=margin;
  rowHeights.forEach((rowHeight,row)=>{
    const indexes=[row*2,row*2+1].filter(index=>index<count);
    const rowStart=indexes.length===1?Math.floor((width-cellW)/2):margin;
    indexes.forEach((index,col)=>{
      const item=prepared[index];
      composite.push({input:item.data,left:rowStart+col*(cellW+gap)+Math.floor((cellW-item.info.width)/2),top:top+Math.floor((rowHeight-item.info.height)/2)});
    });
    top+=rowHeight+gap;
  });
  return sharp({create:{width,height,channels:3,background:'#ffffff'}})
    .composite(composite).jpeg({quality:90,mozjpeg:true}).toBuffer();
}

function cacheDocument(buffer,prefix='document') {
  const file=path.join(DOCUMENT_CACHE_DIR,`${Date.now()}-${crypto.randomUUID()}-${prefix}.jpg`);
  fs.writeFileSync(file,buffer);
  return file;
}

async function finishFormatCollage(jid) {
  const queue=formatCollageQueues.get(jid);
  if(!queue||!queue.buffers.length) return;
  if(queue.pendingOcr){scheduleFormatCollage(jid);return;}
  const session=sessions.get(jid);
  // If documents arrived while Gemini/React was still parsing the format,
  // keep them queued instead of consuming/failing them. Retry shortly.
  if(session?.parserPending){ queue.timer=setTimeout(()=>finishFormatCollage(jid).catch(console.error),1200); formatCollageQueues.set(jid,queue); return; }
  formatCollageQueues.delete(jid);
  try {
    if(!session||!(session.state==='collecting-documents'||(session.preReviewDocuments&&['react-format','review-await-reaction','choose-district','birthplace-district-required'].includes(session.state)))) return;
    let primaryPath=queue.paths?.[0]||cacheDocument(queue.buffers[0],'user-1');
    let collage=null;
    if(queue.buffers.length>1){
      collage=await createAdaptiveDocumentCollage(queue.buffers);
      primaryPath=cacheDocument(collage,'collage');
      await sendImage(jid,collage,`✅ ডকু ${queue.buffers.length} প্রস্তুত।`);
    }else{
      await send(jid,'✅ ডকু ১ প্রস্তুত।');
    }
    if(session.preReviewDocuments){
      // react-format is parsed before documents so 2013+ missing parent certificates can
      // be requested first. Reuse that exact result here; do not erase Gemini Vision parent fields.
      if(!session.parserResult){
        const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
        if(parsed.fallback) await send(jid,'⚠️ Rules');
        session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;
      }
      for(const [role,fields] of Object.entries(session.pendingParentCertificates||{})){
        session.parserResult.data[role]={...(session.parserResult.data[role]||{}),brn:fields.brn,birthDate:fields.birthDate};
      }
      session.data=session.parserResult.data;
      delete session.pendingParentCertificates;
    }
    const year=birthYearFromData(session.data);
    if(session.preReviewDocuments&&year>=2000&&!session.generatedDocumentPath&&!session.suppressCertificate){
      const generated=await sendYearCertificate(jid,session.data);
      if(generated)session.generatedDocumentPath=cacheDocument(generated,year>=2018?'vaccine-card':'certificate');
    }
    let uploads=[];
    if(session.suppressCertificate){
      // Explicit // command: do not generate/send the testimonial/certificate.
      // Keep the existing document flow alive by reusing the supplied primary document.
      uploads=[primaryPath,primaryPath];
      console.log('[V153 CERTIFICATE] generation skipped by // command');
    }else if(year>=2000){
      if(!session.generatedDocumentPath||!fs.existsSync(session.generatedDocumentPath))
        throw new Error('Bot-এর প্রত্যয়ন/টিকা কার্ড তৈরি হয়নি');
      uploads=[primaryPath,session.generatedDocumentPath];
    }else if(queue.buffers.length===1){
      uploads=[primaryPath,primaryPath];
    }else if(queue.buffers.length===2){
      uploads=[queue.paths[0],queue.paths[1]];
    }else{
      uploads=[primaryPath,primaryPath];
    }
    session.preparedDocuments=uploads.map((file,index)=>({file,name:`prepared-document-${index+1}.jpg`}));
    const kept=new Set(uploads);
    for(const file of queue.paths||[]) if(!kept.has(file)) fs.unlink(file,()=>{});
    if(session.preReviewDocuments){
      const candidates=session.parserResult.addressCandidates||[];
      if(session.reviewCommand?.mode!=='all'&&!candidates.length&&session.data?.birthPlace?.district){
        const fallback=reactApplication.districtFallbackCandidate(session.data.birthPlace.district);
        if(fallback){session.parserResult.addressCandidates=[fallback];candidates.push(fallback);}
      }
      // V291: Missing birthplace is a recoverable review state, never cancel the application.
      if(session.reviewCommand?.mode!=='all'&&!candidates.length&&!session.data?.birthPlace?.district){
        const foreign=reactApplication.countryFallbackCandidate(session.raw)||reactApplication.countryFallbackCandidate(session.data?.birthPlace?.country);
        if(foreign){
          session.state='foreign-country-confirmation';
          session.pendingForeignCountryCandidate=foreign;
          sessions.set(jid,session);persistState();
          const prompt=await send(jid,`🌍 ${foreign.label.replace(' — বিদেশি জন্মস্থান','')} (${foreign.matchScore}%) ✓`);
          session.pendingForeignCountryMessageId=String(prompt?.key?.id||'');
          sessions.set(jid,session);persistState();
          console.log('[V153 FOREIGN COUNTRY PROMPT]',JSON.stringify({jid,countryId:foreign.address.country,label:foreign.label,score:foreign.matchScore,target:session.pendingForeignCountryMessageId}));
          return;
        }
      }
      if(session.reviewCommand?.mode!=='all'&&!candidates.length&&!session.data?.birthPlace?.district){
        session.state='birthplace-district-required';sessions.set(jid,session);persistState();
        await send(jid,'⚠️ জেলা/দেশ দিন');
        return;
      }
      if(session.reviewCommand?.mode!=='all'&&candidates.length>1){
        session.state='choose-district';sessions.set(jid,session);persistState();
        await send(jid,'জেলা নম্বর দিন:\n'+candidates.map((c,i)=>`${i+1}. ${c.label||c.address?.district}`).join('\n'));
      }else{
        session.candidateIndex=session.reviewCommand?.mode==='all'?null:candidates.length===1?0:null;
        await finishReactReview(jid,session);
      }
    }else if(session.reviewCommand){
      session.state='address';sessions.set(jid,session);persistState();
      await startReviewedApplication(jid,session);
    }else{
      session.state='address';
      sessions.set(jid,session);
      persistState();
      await send(jid,'আবেদনটি জন্মস্থান নাকি স্থায়ী ঠিকানা দিয়ে করবেন?');
    }
  } catch(error) {
    console.error('Document/React review failed:',error);
    await send(jid,(session?.preReviewDocuments?'Document-এর পর React যাচাই হয়নি: ':'Document collage তৈরি হয়নি: ')+error.message);
  }
}


async function safeUnlink(filePath, options = {}) {
  if (!filePath) return true;
  const retries = Number(options.retries ?? 12);
  const delayMs = Number(options.delayMs ?? 250);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await fs.promises.unlink(filePath);
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt === retries) {
        console.warn(`[FILE CLEANUP] Could not delete ${filePath}: ${error?.code || error?.message || error}`);
        return false;
      }
      await new Promise(resolve => setTimeout(resolve, delayMs * Math.min(attempt + 1, 4)));
    }
  }
  return false;
}

function findTesseract() {
  const candidates = [
    TESSERACT_PATH,
    process.platform === 'win32' && process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Tesseract-OCR', 'tesseract.exe'),
    process.platform === 'win32' && process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Tesseract-OCR', 'tesseract.exe'),
    process.platform === 'win32' && process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Tesseract-OCR', 'tesseract.exe'),
    '/usr/bin/tesseract', '/usr/local/bin/tesseract'
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate)) || '';
}
function normalizeOcrDigits(value) {
  const bn={'০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9'};
  return String(value||'').replace(/[০-৯]/g,d=>bn[d]);
}
function normalizeOcrText(value) {
  return normalizeOcrDigits(value).replace(/[Oo]/g,'0').replace(/[Il]/g,'1').replace(/[Ss]/g,'5').replace(/[Zz]/g,'2');
}
function extractBrnCandidates(text) {
  const source = normalizeOcrText(text);
  const candidates = new Set();
  const lines = source.split(/\r?\n/);

  const addDigits = value => {
    const digits = String(value || '').replace(/\D/g, '');
    if (!/^\d{17}$/.test(digits)) return;
    const year = Number(digits.slice(0, 4));
    if (year >= 1800 && year <= new Date().getFullYear()) candidates.add(digits);
  };

  // Prefer an actual BRN-labeled line. Do NOT generate arbitrary sliding
  // 17-digit windows from a long OCR digit stream.
  const brnLabel = /(birth\s*registration\s*(?:no|number|#)?|registration\s*(?:no|number)|brn|জন্ম\s*নিবন্ধন\s*(?:নং|নম্বর)?|নিবন্ধন\s*(?:নং|নম্বর)?)/i;
  for (const line of lines) {
    if (!brnLabel.test(line)) continue;
    const digitRuns = line.match(/(?:\d[\s./|()\-]*){10,}/g) || [];
    for (const run of digitRuns) {
      const digits = run.replace(/\D/g, '');
      if (digits.length === 17) addDigits(digits);
      else if (digits.length > 17) {
        // Only take a 17-digit prefix/suffix on a BRN-labelled line when
        // the surrounding text strongly indicates the BRN field.
        addDigits(digits.slice(0, 17));
        addDigits(digits.slice(-17));
      }
    }
  }

  // Exact 17-digit OCR matches anywhere are also safe candidates.
  for (const match of source.matchAll(/(?<!\d)(\d{17})(?!\d)/g)) {
    addDigits(match[1]);
  }

  // Some certificates print the BRN in grouped form, e.g. 2005 2692 ...
  for (const line of lines) {
    const groups = line.match(/\b\d{4}(?:\s*[-./|]?\s*\d{2,4}){4,6}\b/g) || [];
    for (const group of groups) {
      const digits = group.replace(/\D/g, '');
      if (digits.length === 17) addDigits(digits);
    }
  }

  return [...candidates];
}

function extractDobCandidates(text) {
  const source = normalizeOcrText(text);
  const out = new Set();
  const add = (d, m, y) => {
    const day = Number(d), month = Number(m), year = Number(y);
    if (year < 1800 || year > new Date().getFullYear() || month < 1 || month > 12 || day < 1 || day > 31) return;
    const value = `${String(day).padStart(2,'0')}/${String(month).padStart(2,'0')}/${year}`;
    if (isValidDob(value)) out.add(value);
  };

  // Normal date forms, allowing OCR whitespace around separators.
  for (const m of source.matchAll(/(?<!\d)(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{4})(?!\d)/g)) {
    add(m[1], m[2], m[3]);
  }
  for (const m of source.matchAll(/(?<!\d)(\d{4})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?!\d)/g)) {
    add(m[3], m[2], m[1]);
  }

  // OCR occasionally removes the separators from DDMMYYYY.
  for (const m of source.matchAll(/(?<!\d)(\d{2})(\d{2})(\d{4})(?!\d)/g)) {
    add(m[1], m[2], m[3]);
  }

  return [...out];
}

function isValidDob(value){
  const m=String(value||'').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if(!m)return false;
  const day=Number(m[1]),month=Number(m[2]),year=Number(m[3]);
  if(year<1800||year>new Date().getFullYear()||month<1||month>12||day<1||day>31)return false;
  const dt=new Date(Date.UTC(year,month-1,day));
  return dt.getUTCFullYear()===year && dt.getUTCMonth()===month-1 && dt.getUTCDate()===day;
}

function brnYear(value){
  const m=String(value||'').match(/^(\d{4})\d{13}$/);
  return m?Number(m[1]):0;
}

function pickVerificationFields(text) {
  const source=normalizeOcrText(text);
  const lines=source.split(/\r?\n/);
  const lineIndex=(value)=>{
    const indexes=[];
    lines.forEach((line,i)=>{if(line.includes(value))indexes.push(i);});
    return indexes;
  };

  const isDobLabel=line=>
    /(date\s*of\s*birth|birth\s*date|\bdob\b|জন্ম\s*তারিখ|জন্মতারিখ)/i.test(line);
  const isBlockedDateLabel=line=>
    /(date\s*of\s*registration|registration\s*date|issue\s*date|issuance|নিবন্ধন\s*তারিখ|ইস্যু)/i.test(line);
  const isBrnLabel=line=>
    /(birth\s*registration|registration\s*(?:no|number)|\bbrn\b|জন্ম\s*নিবন্ধন|নিবন্ধন\s*(?:নং|নম্বর))/i.test(line);

  const brnCandidates=extractBrnCandidates(source);
  const dobCandidates=extractDobCandidates(source).filter(isValidDob);
  const pairs=[];

  for(const brn of brnCandidates){
    const year=brnYear(brn);
    if(year<1800||year>new Date().getFullYear())continue;
    const bi=lineIndex(brn);

    for(const dob of dobCandidates){
      const di=lineIndex(dob);
      const dobYear=Number(dob.slice(-4));
      if(dobYear!==year) continue;

      let score=10000;

      for(const i of bi){
        if(isBrnLabel(lines[i])) score+=2500;
        if(isBlockedDateLabel(lines[i])) score-=1000;
      }
      for(const i of di){
        if(isDobLabel(lines[i])) score+=3000;
        if(isBlockedDateLabel(lines[i])) score-=5000;
      }

      for(const i of bi) for(const j of di){
        const distance=Math.abs(i-j);
        if(distance===0) score+=1000;
        else if(distance<=1) score+=500;
        else if(distance<=3) score+=150;
      }

      pairs.push({brn,dob,score});
    }
  }

  pairs.sort((a,b)=>b.score-a.score);
  const unique=[];
  const seen=new Set();
  for(const item of pairs){
    if(item.score<10000) continue;
    const key=`${item.brn}|${item.dob}`;
    if(seen.has(key))continue;
    seen.add(key);
    unique.push(item);
    if(unique.length>=8)break;
  }

  return {
    brn:unique[0]?.brn||'',
    dob:unique[0]?.dob||'',
    brnCandidates,
    dobCandidates,
    pairs:unique
  };
}

function runTesseract(imagePath,outputBase,extraArgs=[]) {
  return new Promise((resolve,reject)=>{
    const executable=findTesseract();
    if(!executable)return reject(new Error('Tesseract OCR পাওয়া যায়নি। TESSERACT_PATH সেট করুন বা Tesseract-OCR install করুন।'));

    // First pass keeps normal English field labels. The previous numeric-only
    // whitelist removed "Birth Registration Number" and "Date of Birth", which
    // made field-aware BRN/DOB pairing impossible.
    const args=[imagePath,outputBase,'-l','eng','--psm','6',...extraArgs];
    const child=spawn(executable,args,{windowsHide:true,stdio:['ignore','ignore','pipe']});
    let stderr='';
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('OCR timeout হয়েছে'));},VERIFY_OCR_TIMEOUT_MS);
    child.stderr.on('data',d=>stderr+=d.toString());
    child.on('error',err=>{clearTimeout(timer);reject(err);});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0)return reject(new Error(`Tesseract OCR failed (${code}): ${stderr.slice(-300)}`));
      resolve(fs.existsSync(outputBase+'.txt')?fs.readFileSync(outputBase+'.txt','utf8'):'');
    });
  });
}

async function ocrVerificationImageFile(input,key) {
  const workDir=path.join(VERIFY_RESULTS_DIR,'ocr-work');
  fs.mkdirSync(workDir,{recursive:true});
  const base=path.join(workDir,`${key}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`),output=base+'.txt';

  try {
    const allTexts=[];
    const prepared=base+'.jpg';

    await sharp(input,{failOn:'none'})
      .rotate()
      .resize({width:2400,withoutEnlargement:true})
      .grayscale()
      .normalize()
      .sharpen()
      .jpeg({quality:90,mozjpeg:true})
      .toFile(prepared);

    // Pass 1: preserve field labels + dates + BRN.
    const primary=await runTesseract(prepared,base,[]);
    allTexts.push(primary);

    let result=pickVerificationFields(primary);

    // Pass 2: thresholded image. Still keep labels; do not use a numeric
    // whitelist because that was the source of the DOB=0 problem.
    if(!result.pairs.length){
      const altBase=base+'-alt',altInput=altBase+'.jpg';
      await sharp(input,{failOn:'none'})
        .rotate()
        .resize({width:2800,withoutEnlargement:true})
        .grayscale()
        .normalize()
        .threshold(175)
        .jpeg({quality:92,mozjpeg:true})
        .toFile(altInput);

      allTexts.push(await runTesseract(altInput,altBase,[]));
      await safeUnlink(altInput);
      await safeUnlink(altBase+'.txt');
    }

    const merged=allTexts.join('\n');
    result=pickVerificationFields(merged);
    // Parent-certificate parsing needs the actual OCR lines and their labels.
    // Returning only verification candidates made extracted.text undefined,
    // so every father/mother image was incorrectly reported as unreadable.
    result.text=merged;

    return result;
  } finally {
    for(const file of [base+'.jpg',output]) await safeUnlink(file);
  }
}


async function openVerifyTabs(){
  const count=Math.max(0,Math.min(6,Number(process.env.VERIFY_TABS||6)));
  if(!count){verifyTerm('TABS','VERIFY_TABS=0, browser tabs disabled');return [];}
  const url=String(process.env.VERIFY_TAB_URL||'https://nextsoft27.top/user/account/birth-reg').trim();
  if(!url){verifyError('TABS','VERIFY_TAB_URL empty');return [];}
  let browser;
  try{
    verifyTerm('TABS',`Connecting Chrome CDP; target=${url}; requested=${count}`);
    browser=await puppeteer.connect({
      browserURL:process.env.CHROME_CDP||'http://127.0.0.1:9222',
      protocolTimeout:120000
    });
    const pageTargets=browser.targets().filter(target=>target.type()==='page');
    const matchingTargets=pageTargets.filter(target=>{
      try{return new URL(target.url()).hostname===new URL(url).hostname;}catch(_){return false;}
    });
    const existing=await Promise.all(matchingTargets.map(target=>target.page()).filter(Boolean));
    verifyTerm('TABS',`Chrome connected; totalTargets=${pageTargets.length}; matchingPages=${existing.length}`);
    const opened=[];
    for(let i=existing.length;i<count;i++){
      const page=await browser.newPage();
      try{
        await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
        verifyTerm('TABS',`Tab ${i+1}/${count} opened`,page.url());
      }catch(error){
        verifyError('TABS',`Tab ${i+1}/${count} navigation failed`,error?.message||String(error));
      }
      opened.push(page);
    }
    const finalPages=[...existing,...opened].slice(0,count);
    verifyTerm('TABS',`Ready tabs=${finalPages.length}/${count}`);
    if(!finalPages.length) verifyError('TABS','No verification tab available. API verification will still be attempted.');
    return finalPages;
  }catch(error){
    verifyError('TABS','Verify tabs খোলা যায়নি',error?.message||String(error));
    return [];
  }finally{
    if(browser)await browser.disconnect().catch(()=>{});
  }
}


async function verifyOneImage(filePath,originalName,jid,index,verifyPages=[]){
  const started=Date.now();
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),safeName=String(originalName||`image-${index}.jpg`).replace(/[^a-zA-Z0-9._-]+/g,'_');
  const record={index,sourceImage:safeName,receivedAt:new Date().toISOString(),brn:'',dob:'',status:'FAILED',server:null,error:'',diagnostics:{}};
  verifyTerm('IMAGE',`#${index} START`,safeName);
  try{
    const key=`jid-${crypto.createHash('sha1').update(jid).digest('hex').slice(0,10)}-${index}`;
    verifyTerm('OCR',`#${index} OCR শুরু`);
    const extracted=await ocrVerificationImageFile(filePath,key);
    record.ocrCandidates={brn:extracted.brnCandidates||[],dob:extracted.dobCandidates||[]};
    const pairs=Array.isArray(extracted.pairs)?extracted.pairs:[];
    verifyTerm('OCR',`#${index} OCR শেষ`,`BRN candidates=${record.ocrCandidates.brn.length}; DOB candidates=${record.ocrCandidates.dob.length}; valid pairs=${pairs.length}`);
    if(record.ocrCandidates.brn.length) verifyTerm('OCR',`#${index} BRN candidates`,record.ocrCandidates.brn.join(', '));
    if(record.ocrCandidates.dob.length) verifyTerm('OCR',`#${index} DOB candidates`,record.ocrCandidates.dob.join(', '));
    if(!pairs.length)throw new Error('OCR থেকে BRN + DOB-এর সঠিক pair পাওয়া যায়নি');
    const headers={'Accept':'application/json','Content-Type':'application/json','User-Agent':'BDRIS-WhatsApp-Verify-Bot/3.0'};
    if(VERIFY_SERVER_TOKEN)headers['X-HRF-TOKEN']=VERIFY_SERVER_TOKEN;
    let lastError='Verification failed';
    for(let pairIndex=0;pairIndex<pairs.length;pairIndex++){
      const pair=pairs[pairIndex];
      record.brn=pair.brn; record.dob=pair.dob;
      verifyTerm('PAIR',`#${index} candidate ${pairIndex+1}/${pairs.length}`,`${record.brn} | ${record.dob} | score=${pair.score}`);
      if(!/^\d{17}$/.test(record.brn)){lastError=`Invalid BRN candidate: ${record.brn}`;verifyError('PAIR',`#${index} rejected`,lastError);continue;}
      if(!isValidDob(record.dob)){lastError=`Invalid DOB candidate: ${record.dob}`;verifyError('PAIR',`#${index} rejected`,lastError);continue;}
      if(brnYear(record.brn)!==Number(record.dob.slice(-4))){lastError=`BRN year/DOB year mismatch: ${brnYear(record.brn)} vs ${record.dob.slice(-4)}`;verifyError('PAIR',`#${index} rejected`,lastError);continue;}
      try{
        verifyTerm('HTTP',`#${index} POST /api/birth-get`,`${record.brn} | ${record.dob}`);
        const requestStarted=Date.now();
        const response=await fetch(`${VERIFY_SERVER_URL}/api/birth-get`,{
          method:'POST',headers,body:JSON.stringify({birthId:record.brn,birthDate:record.dob}),signal:AbortSignal.timeout(60000)
        });
        const raw=await response.text();
        let payload={};
        try{payload=raw?JSON.parse(raw):{};}catch(_){payload={};}
        verifyTerm('HTTP',`#${index} response`, `HTTP ${response.status}; ${Date.now()-requestStarted}ms; body=${raw.slice(0,300).replace(/\s+/g,' ')}`);
        if(!response.ok||payload?.ok===false){
          lastError=payload?.error||`Verify server HTTP ${response.status}`;
          verifyError('HTTP',`#${index} verification rejected`,lastError);
          continue;
        }
        const result=payload.result||{};
        const returnedBrn=String(result.brn||record.brn).replace(/\D/g,'');
        const returnedDob=String(result.dob||record.dob).trim();
        const hasPerson=Boolean(String(result.nameBn||result.nameEn||result.gender||'').trim());
        verifyTerm('RESULT',`#${index} server data`, `BRN=${returnedBrn||'(empty)'}; DOB=${returnedDob||'(empty)'}; nameBn=${String(result.nameBn||'').trim()?'yes':'no'}; nameEn=${String(result.nameEn||'').trim()?'yes':'no'}; gender=${String(result.gender||'').trim()?'yes':'no'}`);
        if(returnedBrn!==record.brn){
          lastError=`Server BRN mismatch: requested ${record.brn}, returned ${returnedBrn||'(empty)'}`;
          verifyError('RESULT',`#${index} mismatch`,lastError); continue;
        }
        if(returnedDob!==record.dob){
          lastError=`Server DOB mismatch: requested ${record.dob}, returned ${returnedDob||'(empty)'}`;
          verifyError('RESULT',`#${index} mismatch`,lastError); continue;
        }
        if(!hasPerson){
          lastError='HTTP 200 হলেও person data পাওয়া যায়নি';
          verifyError('RESULT',`#${index} rejected`,lastError); continue;
        }
        record.status='VERIFIED';
        record.result={BRN:returnedBrn,DOB:returnedDob,'Bangla Name':String(result.nameBn||'').trim(),'English Name':String(result.nameEn||'').trim(),Gender:String(result.gender||'').trim()};
        record.server={ok:true,status:response.status};
        lastError='';
        verifyTerm('SUCCESS',`#${index} VERIFIED`,`${returnedBrn} | ${returnedDob} | ${record.result['Bangla Name']||record.result['English Name']||'(no name)'}`);
        break;
      }catch(error){
        lastError=error?.message||String(error);
        verifyError('HTTP',`#${index} request failed`,lastError);
      }
    }
    if(record.status!=='VERIFIED')throw new Error(lastError||'কোনো BRN + DOB pair verify হয়নি');
  }catch(error){
    record.error=error?.message||String(error);
    verifyError('FAILED',`#${index} ${safeName}`,record.error);
  }
  record.diagnostics.durationMs=Date.now()-started;
  record.diagnostics.verifyTabsAvailable=verifyPages.length;
  const file=path.join(VERIFY_RESULTS_DIR,`${stamp}-${String(index).padStart(5,'0')}-${safeName.replace(/\.[^.]+$/,'')}.json`);
  fs.writeFileSync(file,JSON.stringify(record,null,2),'utf8');
  if(!VERIFY_KEEP_FAILED_IMAGES || record.status==='VERIFIED') await safeUnlink(filePath);
  verifyTerm(record.status==='VERIFIED'?'SUCCESS':'FAILED',`#${index} END`,`${safeName}; ${record.status}; ${record.diagnostics.durationMs}ms; error=${record.error||'none'}`);
  return record;
}

async function runVerifyWorkers(items,jid){
  const results=new Array(items.length),next={value:0};
  verifyTerm('BATCH',`Worker pool start`, `items=${items.length}; concurrency=${Math.min(VERIFY_CONCURRENCY,items.length,6)}`);
  const verifyPages=await openVerifyTabs();
  async function worker(workerIndex){
    verifyTerm('WORKER',`W${workerIndex+1} READY`);
    while(true){
      const index=next.value++;
      if(index>=items.length){verifyTerm('WORKER',`W${workerIndex+1} DONE`);return;}
      verifyTerm('WORKER',`W${workerIndex+1} -> image #${index+1}`,items[index].name);
      try{results[index]=await verifyOneImage(items[index].path,items[index].name,jid,index+1,verifyPages);}
      catch(error){
        results[index]={index:index+1,sourceImage:items[index].name,status:'FAILED',error:error?.message||String(error)};
        verifyError('WORKER',`W${workerIndex+1} image #${index+1} crashed`,results[index].error);
        await safeUnlink(items[index].path);
      }
      verifyTerm('WORKER',`W${workerIndex+1} finished image #${index+1}`,results[index]?.status||'UNKNOWN');
    }
  }
  const workers=Array.from({length:Math.min(VERIFY_CONCURRENCY,items.length,6)},(_,i)=>worker(i));
  await Promise.all(workers);
  verifyTerm('BATCH','Worker pool complete',`verified=${results.filter(x=>x?.status==='VERIFIED').length}; failed=${results.filter(x=>x?.status!=='VERIFIED').length}`);
  return results;
}

async function finishVerifyBatch(jid){
  const queue=verifyImageQueues.get(jid);
  if(!queue?.items?.length)return;
  verifyImageQueues.delete(jid);
  verifyBatchTimers.delete(jid);
  const lock=(verifyLocks.get(jid)||Promise.resolve()).then(async()=>{
    const items=queue.items.slice();
    verifyTerm('BATCH',`Verify batch START`, `jid=${jid}; images=${items.length}; server=${VERIFY_SERVER_URL}; workers=${Math.min(VERIFY_CONCURRENCY,items.length,6)}`);
    await send(jid,`🔎 ${items.length}টি Image verify শুরু হয়েছে। ${VERIFY_CONCURRENCY}টি worker একসাথে OCR/Verification করছে। Terminal-এ প্রতিটি ধাপ দেখা যাবে।`);
    const results=await runVerifyWorkers(items,jid);
    const ok=results.filter(x=>x?.status==='VERIFIED').length;
    const failed=results.length-ok;
    verifyTerm('BATCH',`Verify batch SUMMARY`, `total=${results.length}; success=${ok}; failed=${failed}`);
    for(const r of results){ if(r?.status!=='VERIFIED') verifyError('SUMMARY',`#${r?.index||'?'} ${r?.sourceImage||''}`,r?.error||'unknown failure'); }
    // Do not send thousands of WhatsApp messages. Persist every record locally
    // and send only periodic progress plus a final summary.
    for(let i=VERIFY_PROGRESS_EVERY;i<=results.length;i+=VERIFY_PROGRESS_EVERY){
      const done=results.slice(0,i),doneOk=done.filter(x=>x?.status==='VERIFIED').length;
      await send(jid,`⏳ Verify progress: ${i}/${results.length}\nসফল: ${doneOk}\nব্যর্থ: ${i-doneOk}`);
    }
    const batchFile=path.join(VERIFY_RESULTS_DIR,`batch-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
    fs.writeFileSync(batchFile,JSON.stringify({jid,createdAt:new Date().toISOString(),count:results.length,success:ok,failed,results},null,2),'utf8');
    // Also write a compact CSV-like JSONL index for very large batches.
    const jsonlFile=path.join(VERIFY_RESULTS_DIR,`batch-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jsonl`);
    fs.writeFileSync(jsonlFile,results.map(x=>JSON.stringify(x)).join('\n')+'\n','utf8');
    await send(jid,`🏁 Verify batch শেষ।\nমোট: ${results.length}\nসফল: ${ok}\nব্যর্থ: ${failed}\nJSON: ${path.basename(batchFile)}\nJSONL: ${path.basename(jsonlFile)}`);
    return results;
  }).catch(async error=>{await send(jid,'Verify batch error: '+error.message).catch(()=>{});});
  verifyLocks.set(jid,lock);
  await lock;
}
function scheduleVerifyBatch(jid){
  const timer=verifyBatchTimers.get(jid);if(timer)clearTimeout(timer);
  verifyBatchTimers.set(jid,setTimeout(()=>finishVerifyBatch(jid).catch(console.error),VERIFY_BATCH_QUIET_MS));
}
async function queueVerifyImage(message,jid){
  const buffer=await downloadMediaMessage(message,'buffer',{}, {logger:P({level:'silent'}),reuploadRequest:socket.updateMediaMessage});
  let queue=verifyImageQueues.get(jid);if(!queue)queue={items:[]};
  if(queue.items.length>=VERIFY_MAX_IMAGES){await send(jid,`এক batch-এ সর্বোচ্চ ${VERIFY_MAX_IMAGES}টি image নেওয়া যাবে।`);return;}
  const name=message.message?.imageMessage?.fileName||message.message?.documentMessage?.fileName||`image-${queue.items.length+1}.jpg`;
  const incomingDir=path.join(VERIFY_RESULTS_DIR,'incoming');fs.mkdirSync(incomingDir,{recursive:true});
  const safe=String(name).replace(/[^a-zA-Z0-9._-]+/g,'_')||`image-${queue.items.length+1}.jpg`;
  const filePath=path.join(incomingDir,`${Date.now()}-${crypto.randomUUID()}-${safe}`);
  fs.writeFileSync(filePath,buffer);
  queue.items.push({path:filePath,name});
  verifyImageQueues.set(jid,queue);
  scheduleVerifyBatch(jid);
  // For large batches, acknowledge every 100 images instead of generating
  // thousands of WhatsApp messages.
  const count=queue.items.length;
  if(count===1 || count%VERIFY_PROGRESS_EVERY===0) await send(jid,`📥 Verify Image ${count}/${VERIFY_MAX_IMAGES} নেওয়া হয়েছে। আরও image পাঠাতে পারেন।`);
}

function scheduleFormatCollage(jid, quietMs=8000) {
  const queue=formatCollageQueues.get(jid);
  if(!queue?.buffers.length) return;
  if(queue.timer) clearTimeout(queue.timer);
  // WhatsApp often delivers a multi-image selection several seconds apart.
  // Restart this quiet-period timer for every image so one selection creates
  // one collage instead of several incomplete collages.
  const waitMs=Math.max(700,Number(quietMs)||8000);
  queue.timer=setTimeout(()=>finishFormatCollage(jid).catch(console.error),waitMs);
  formatCollageQueues.set(jid,queue);
}

async function queueFormatCollageImage(message,jid,deferUntilFormat=false,quietMs=8000) {
  const buffer=await downloadMediaMessage(message,'buffer',{}, {
    logger:P({level:'silent'}),reuploadRequest:socket.updateMediaMessage
  });
  let queue=formatCollageQueues.get(jid);
  if(!queue) queue={buffers:[],paths:[],timer:null,pendingOcr:0,mediaIds:[]};
  queue.mediaIds??=[];
  const mediaId=String(message?.key?.id||'');
  if(mediaId&&queue.mediaIds.includes(mediaId)){await send(jid,'এই Document আগে নেওয়া হয়েছে—duplicate বাদ দেওয়া হয়েছে।');return;}
  if(queue.buffers.length>=6){
    await send(jid,'একটি collage-এ সর্বোচ্চ ৬টি ছবি নেওয়া যাবে।');
    return;
  }
  queue.buffers.push(buffer);
  if(mediaId)queue.mediaIds.push(mediaId);
  const imagePath=cacheDocument(buffer,`user-${queue.buffers.length}`);
  queue.paths.push(imagePath);
  if(queue.timer)clearTimeout(queue.timer);
  queue.pendingOcr=(queue.pendingOcr||0)+1;
  formatCollageQueues.set(jid,queue);
  const fastQuoted=Number(quietMs)<8000;
  await send(jid,fastQuoted
    ? `📎 ডকু ${queue.buffers.length}/6 ✓`
    : `📎 ডকু ${queue.buffers.length}/6 ✓`);
  const caption=message.message?.imageMessage?.caption||message.message?.documentMessage?.caption||'';
  const role=parentRoleFromCaption(caption);
  if(role){
    try {
      const extracted=await ocrVerificationImageFile(imagePath,`parent-${role}`);
      const fields=parseParentCertificateText(extracted.text);
      if(!fields){
        await send(jid,`⚠️ ${role==='father'?'পিতার':'মাতার'} ছবিতে নির্ভরযোগ্য ১৭ সংখ্যার BRN ও জন্মতারিখ একসঙ্গে পাওয়া যায়নি। JSON বদলানো হয়নি। পরিষ্কার ছবি পাঠান, অথবা মূল JSON-এ তথ্য সংশোধন করুন।`);
      }else{
        const session=sessions.get(jid);
        if(session?.state==='collecting-documents'){
          if(!session.data)session.pendingParentCertificates??={};
          if(session.data)session.data[role]={...(session.data[role]||{}),brn:fields.brn,birthDate:fields.birthDate};
          else session.pendingParentCertificates[role]=fields;
          sessions.set(jid,session);
          persistState();
          await send(jid,`✅ ${role==='father'?'পিতার':'মাতার'} নিবন্ধন ${session.data?'JSON-এ বসেছে':'React যাচাইয়ের জন্য রাখা হয়েছে'}: ${role}.brn = ${fields.brn}, ${role}.birthDate = ${fields.birthDate}। মূল ছবির সঙ্গে মিলিয়ে নিন।`);
        }
      }
    }catch(error){
      await send(jid,`⚠️ ${role==='father'?'পিতার':'মাতার'} ছবির OCR হয়নি: ${error.message}। JSON বদলানো হয়নি।`);
    }
  }
  queue.pendingOcr--;
  if(!deferUntilFormat) scheduleFormatCollage(jid,quietMs);
}


function parentNeeds(data,role){
  const y=birthYearFromData(data);
  if(y<2013)return false;
  return !/^\d{17}$/.test(String(data?.[role]?.brn||'')) || !/^\d{2}\/\d{2}\/\d{4}$/.test(String(data?.[role]?.birthDate||''));
}
function nextMissingParent(data){ return parentNeeds(data,'father')?'father':parentNeeds(data,'mother')?'mother':''; }
// V263: complete missing English address components from BDRIS's own Bangla
// address, without replacing any English component BDRIS supplied.
function completeBdrisAddressEnglish(addresses){
  const out={...addresses};
  // Normalize common BDRIS English transliteration variants and repeated
  // locality names before adding any missing English components.
  const canonicalizeEnglish=value=>{
    let text=String(value||'');
    const aliases=[
      [/\bshimorail\s+kandi\b/ig,'Shimrail Kandi'],[/\bshimara[iI]ala\s+kandi\b/ig,'Shimrail Kandi'],
      [/\bchondon\s+nogor\b/ig,'Chandan Nagar'],[/\bchandranagar\b/ig,'Chandra Nagar'],
      [/\bsuhilapura\b/ig,'Suhilpur'],[/\bsuhilpur\b/ig,'Suhilpur'],
      [/\bbrahmanabariya\s+sadara\b/ig,'Brahmanbaria Sadar'],[/\bbrahmanabariya\b/ig,'Brahmanbaria'],
      [/\bbrahmanbaria\s+sadar\b/ig,'Brahmanbaria Sadar']
    ];
    for(const [re,replacement] of aliases)text=text.replace(re,replacement);
    const seen=new Set();
    return text.split(/[,،，]/).map(part=>part.trim()).filter(Boolean).filter(part=>{
      const key=part.toLowerCase().replace(/[^a-z0-9০-৯০-৯]+/g,' ').replace(/\s+/g,' ').trim();
      if(seen.has(key))return false;seen.add(key);return true;
    }).join(', ');
  };
  for(const key of ['birthEn','permanentEn','presentEn'])out[key]=canonicalizeEnglish(out[key]);
  const dictionary=[
    ['ঢাকা দক্ষিণ সিটি কর্পোরেশন','Dhaka South City Corporation'],
    ['ঢাকা উত্তর সিটি কর্পোরেশন','Dhaka North City Corporation'],
    ['বরিশাল বিভাগ','Barishal Division'],['ঢাকা বিভাগ','Dhaka Division'],
    ['চট্টগ্রাম বিভাগ','Chattogram Division'],['খুলনা বিভাগ','Khulna Division'],
    ['রাজশাহী বিভাগ','Rajshahi Division'],['রংপুর বিভাগ','Rangpur Division'],
    ['সিলেট বিভাগ','Sylhet Division'],['ময়মনসিংহ বিভাগ','Mymensingh Division'],
    ['পটুয়াখালী','Patuakhali'],['মির্জাগঞ্জ','Mirzaganj'],
    ['নয়াপাড়া','Nayapara'],['দনিয়া','Dania'],['ঢাকা','Dhaka'],
    ['বরিশাল','Barishal'],['অঞ্চল','Zone'],['ওয়ার্ড','Ward'],
    ['বিভাগ','Division'],['জেলা','District'],['উপজেলা','Upazila'],
    ['সিটি কর্পোরেশন','City Corporation']
  ];
  const digit=s=>String(s).replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
  // Transliteration fallback for place names absent from the dictionary. It is
  // approximate; never use it to overwrite an official English spelling.
  const vowels={'া':'a','ি':'i','ী':'i','ু':'u','ূ':'u','ৃ':'ri','ে':'e','ৈ':'oi','ো':'o','ৌ':'ou'};
  const letters={'অ':'O','আ':'A','ই':'I','ঈ':'I','উ':'U','ঊ':'U','এ':'E','ঐ':'Oi','ও':'O','ঔ':'Ou','ক':'k','খ':'kh','গ':'g','ঘ':'gh','ঙ':'ng','চ':'ch','ছ':'chh','জ':'j','ঝ':'jh','ঞ':'n','ট':'t','ঠ':'th','ড':'d','ঢ':'dh','ণ':'n','ত':'t','থ':'th','দ':'d','ধ':'dh','ন':'n','প':'p','ফ':'f','ব':'b','ভ':'bh','ম':'m','য':'j','য়':'y','র':'r','ল':'l','শ':'sh','ষ':'sh','স':'s','হ':'h','ড়':'r','ঢ়':'rh','ং':'ng','ঃ':'h','ঁ':'n'};
  function transliterate(value){
    let v=digit(value).trim();
    for(const [bn,en] of dictionary)v=v.split(bn).join(en);
    let result='';
    for(let i=0;i<v.length;i++){
      const c=v[i];
      if(c==='্'){continue;}
      if(vowels[c]){result=result.replace(/a$/,'')+vowels[c];continue;}
      if(letters[c]){result+=letters[c]+(v[i+1]==='্'||vowels[v[i+1]]?'':'a');continue;}
      result+=c;
    }
    return result.replace(/\s+/g,' ').trim();
  }
  function complete(bn,en){
    const original=String(en||'').trim();
    if(!bn)return original;
    const parts=String(bn).split(/[,،，]/).map(x=>x.trim()).filter(Boolean);
    const existing=digit(original).toLowerCase().replace(/[^a-z0-9]+/g,' ');
    const additions=[];
    for(const part of parts){
      const translated=transliterate(part);
      if(!translated)continue;
      const normalized=translated.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
      if(!normalized)continue;
      // Avoid duplicates even when the official English string uses punctuation.
      const meaningful=normalized.replace(/^(ward|zone) /,'');
      if(existing.includes(normalized)||additions.some(x=>x.toLowerCase()===translated.toLowerCase()))continue;
      if(/^\d+$/.test(normalized)&&existing.split(' ').includes(normalized))continue;
      if(/^(ward|zone) \d+$/.test(normalized)&&existing.includes(normalized))continue;
      if(meaningful&&existing.includes(meaningful)&&!/^ward |^zone /i.test(normalized))continue;
      additions.push(translated);
    }
    return [original,...additions].filter(Boolean).join(', ');
  }
  out.birthEn=complete(out.birthBn,out.birthEn);
  out.permanentEn=complete(out.permanentBn,out.permanentEn);
  return out;
}


// V267: compact birth-place-only delivery; never include division or permanent address.
function formatBirthplaceForDelivery(addresses, session){
  const a=addresses||{};
  const birth=session?.data?.birthPlace||session?.data?.birthplace||{};
  const split=v=>String(v||'').split(/[,،，]/).map(x=>x.trim()).filter(Boolean);
  const bnDigits=v=>String(v).replace(/[0-9]/g,c=>'০১২৩৪৫৬৭৮৯'[Number(c)]);
  const bnParts=split(a.birthBn).filter(x=>!/(?:^|\s)বিভাগ\s*$/.test(x));
  // Source JSON may contain the Bangla post office omitted from BDRIS's
  // flattened address text. Only use it if it was actually provided.
  const postBn=String(birth.postOfficeBn||'').trim();
  const postEn=String(birth.postOfficeEn||'').trim();
  const normalized=x=>String(x).replace(/[\s\-–—]+/g,'').toLowerCase();
  if(postBn && !bnParts.some(x=>normalized(x)===normalized(postBn))){
    const wardIndex=bnParts.findIndex(x=>/^ওয়ার্ড\s*[-–:]?/i.test(x));
    bnParts.splice(wardIndex<0?Math.min(1,bnParts.length):wardIndex,0,postBn);
  }
  const bn=bnParts.map(x=>bnDigits(x)).join(', ');
  const completed=completeBdrisAddressEnglish({birthBn:a.birthBn,birthEn:a.birthEn}).birthEn;
  let enParts=split(completed).filter(x=>!(/\bdivision\s*$/i.test(x)||/বিভাগ\s*$/.test(x)));
  if(postEn&&!enParts.some(x=>normalized(x)===normalized(postEn))){
    const wardIndex=enParts.findIndex(x=>/^ward\s*[-–:]?/i.test(x));
    enParts.splice(wardIndex<0?Math.min(1,enParts.length):wardIndex,0,postEn);
  }
  // Preserve BDRIS's English spellings. Only remove duplicate exact tokens.
  const seen=new Set();enParts=enParts.filter(x=>{const k=normalized(x);if(seen.has(k))return false;seen.add(k);return true;});
  return {bn,en:enParts.join(', ')};
}
function birthPlaceMessage(){
  return '';
}

function localGeminiKey(){
  if(process.env.GEMINI_API_KEY)return String(process.env.GEMINI_API_KEY).trim();
  try{return fs.readFileSync(path.join(__dirname,'..','react-parser','gemini-key.local'),'utf8').trim();}catch(_){return '';}
}
async function geminiParentImage(message,role){
  const key=localGeminiKey();
  const buffer=await downloadMediaMessage(message,'buffer',{}, {logger:P({level:'silent'}),reuploadRequest:socket.updateMediaMessage});
  const mime=String(message.message?.imageMessage?.mimetype||message.message?.documentMessage?.mimetype||'image/jpeg');
  const prompt=`This is a ${role==='father'?'father':'mother'} birth registration certificate image. Extract ONLY the exact 17-digit Birth Registration Number and exact date of birth visible in the image. Never guess, repair, complete, or infer digits. Return JSON only: {"brn":"","birthDate":"DD/MM/YYYY"}. If either is not clearly visible, return an empty string for that field.`;
  const result=await require('../../ai_provider_gateway').generateJson({task:'parent-image',prompt,parts:[{inlineData:{mimeType:mime,data:buffer.toString('base64')}}],legacyGeminiKey:key});
  const out=result.value; const brn=normalizeDigits(String(out.brn||'')).replace(/\D/g,'');
  const dob=String(out.birthDate||'').trim();
  // Keep each independently valid value. Missing/unclear fields stay empty and
  // are completed manually in Public Review; Gemini never gets a second try.
  return {brn:/^\d{17}$/.test(brn)?brn:'',birthDate:/^\d{2}\/\d{2}\/\d{4}$/.test(dob)?dob:''};
}
function normalizeParentTextFields(rawText = '') {
  // Existing normalizeDigits() removes separators, so preserve punctuation here.
  const ascii = String(rawText || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const lines = ascii.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const brnMatch = ascii.match(/(?<!\d)(\d{17})(?!\d)/);
  const brn = brnMatch ? brnMatch[1] : '';
  const isDobLine = ln => /(?:date\s*of\s*birth|\bdob\b|birth\s*date|জন্ম\s*তারিখ|জন্মতারিখ)/iu.test(ln);
  const isNonDobLine = ln => /(?:date\s*of\s*issuance|issuance|date\s*of\s*registration|registration|ইস্যু|নিবন্ধন)/iu.test(ln) && !isDobLine(ln);
  const monthMap = {january:'01',jan:'01',জানুয়ারি:'01',জানুয়ারি:'01',february:'02',feb:'02',ফেব্রুয়ারি:'02',ফেব্রুয়ারি:'02',march:'03',mar:'03',মার্চ:'03',april:'04',apr:'04',এপ্রিল:'04',may:'05',মে:'05',june:'06',jun:'06',জুন:'06',july:'07',jul:'07',জুলাই:'07',august:'08',aug:'08',আগস্ট:'08',অগাস্ট:'08',september:'09',sept:'09',sep:'09',সেপ্টেম্বর:'09',সেপ্টেম্বার:'09',october:'10',oct:'10',অক্টোবর:'10',november:'11',nov:'11',নভেম্বর:'11',december:'12',dec:'12',ডিসেম্বর:'12'};
  const format = (d,m,y) => { const day=Number(d),month=Number(m),year=Number(y); if(!Number.isInteger(day)||!Number.isInteger(month)||!Number.isInteger(year)||year<1900||year>2099||month<1||month>12)return ''; const dt=new Date(Date.UTC(year,month-1,day)); if(dt.getUTCFullYear()!==year||dt.getUTCMonth()!==month-1||dt.getUTCDate()!==day)return ''; return String(day).padStart(2,'0')+'/'+String(month).padStart(2,'0')+'/'+String(year); };
  const toDmy = str => {
    let m=str.match(/(^|[^\d])(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*((?:19|20)\d{2})(?!\d)/); if(m)return format(m[2],m[3],m[4]);
    m=str.match(/(^|[^\d])((?:19|20)\d{2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{1,2})(?!\d)/); if(m)return format(m[4],m[3],m[2]);
    const monthNames=Object.keys(monthMap).sort((a,b)=>b.length-a.length).join('|');
    let rx=new RegExp('(^|[^\\p{L}\\d])(\\d{1,2})\\s+('+monthNames+')\\s+((?:19|20)\\d{2})(?!\\d)','iu'); m=str.match(rx); if(m)return format(m[2],monthMap[m[3].toLowerCase()]||monthMap[m[3]],m[4]);
    rx=new RegExp('(^|[^\\p{L}\\d])('+monthNames+')\\s+(\\d{1,2})[,،]?\\s+((?:19|20)\\d{2})(?!\\d)','iu'); m=str.match(rx); if(m)return format(m[3],monthMap[m[2].toLowerCase()]||monthMap[m[2]],m[4]);
    return '';
  };
  let birthDate='';
  for(const ln of lines){ if(isNonDobLine(ln))continue; if(isDobLine(ln)){birthDate=toDmy(ln);if(birthDate)break;} }
  if(!birthDate){ for(const ln of lines){ if(isNonDobLine(ln))continue; birthDate=toDmy(ln);if(birthDate)break;} }
  return {brn,birthDate};
}

async function askMissingParentOrDocuments(jid,session){
  const role=nextMissingParent(session.data);
  if(role){session.state='waiting-parent-certificate';session.pendingParentRole=role;sessions.set(jid,session);persistState();
    await send(jid,`${role==='father'?'পিতার':'মাতার'} ১৭ সংখ্যার জন্ম নিবন্ধন নম্বর/জন্মতারিখ ফরম্যাটে নেই। এখন ${role==='father'?'পিতার':'মাতার'} জন্ম নিবন্ধনের পরিষ্কার ছবি পাঠান। Gemini শুধু BRN + DOB পড়বে; অনুমান করবে না।`);return true;}
  session.state='collecting-documents';sessions.set(jid,session);persistState();
  await send(jid,'📎 ডকু (৬টি)');return false;
}
function hasImageMedia(message) {
  if(message?.message?.imageMessage) return true;
  const doc=message?.message?.documentMessage;
  return !!doc && /^image\/(?:jpeg|jpg|png|webp)$/i.test(String(doc.mimetype||''));
}

async function getApplicationPage(browser, sessionKey, targetId = '') {
  // Fast path: use the exact pinned target first. Do not materialize every
  // Chrome tab when the application already has a known target ID.
  if(targetId){
    const exactTarget=browser.targets().find(target=>target.type()==='page'&&target._targetId===targetId);
    if(exactTarget){const exactPage=await exactTarget.page().catch(()=>null);if(exactPage)return exactPage;}
  }
  // Fallback scans only BDRIS page targets, not unrelated Chrome tabs/windows.
  const targets=browser.targets().filter(target=>target.type()==='page'&&/(^|\.)bdris\.gov\.bd$/i.test((()=>{try{return new URL(target.url()).hostname}catch(_){return ''}})()));
  if(!targets.length)throw new Error('BDRIS tab পাওয়া যায়নি');
  if(sessionKey){
    for(const target of targets){
      const page=await target.page().catch(()=>null);if(!page)continue;
      const key=await page.evaluate(()=>{
        const stored=sessionStorage.getItem('bdrisBotSessionKey')||'';
        const named=String(window.name||'').startsWith('BDRIS_BOT:')?String(window.name).slice('BDRIS_BOT:'.length):'';
        return stored||named;
      }).catch(()=> '');
      if(key===sessionKey)return page;
    }
    throw new Error('এই JSON-এর BDRIS tab পাওয়া যায়নি');
  }
  if(targets.length>1)throw new Error('Application tab mapping পাওয়া যায়নি');
  return await targets[0].page();
}

// V214: cancellation must revoke pending office menus even before an application starts.
function cancelPendingOfficeMenus(jid) {
  let count=0;
  for(const [id,row] of officeCommandReactionMap){
    if(row?.jid===jid){ officeCommandReactionMap.delete(id); count++; }
  }
  return count;
}

async function cancelCurrentWorkflow(jid) {
  const cancelled = [];
  for (const session of applicationSessions.values()) {
    if (session?.jid !== jid || ['completed', 'cancelled'].includes(session.state)) continue;
    session.state = 'cancelled';revokeSessionAuthority(jid,session,'cancelled');
    applicationSessions.set(session.sessionKey, session);
    cancelled.push(session);
  }
  activeDocuments.delete(jid);
  activeOtpSessions.delete(jid);
  readyQueues.delete(jid);
  const collageQueue=formatCollageQueues.get(jid);
  if(collageQueue?.timer) clearTimeout(collageQueue.timer);
  for(const file of collageQueue?.paths||[]) fs.unlink(file,()=>{});
  formatCollageQueues.delete(jid);
  const workflowSession=sessions.get(jid);
  if(workflowSession?.formatIntakeId&&!['completed','cancelled'].includes(String(formatIntakeRecords.get(workflowSession.formatIntakeId)?.status||'')))updateFormatIntake(workflowSession,'cancelled',{cancelledAt:Date.now()});
  if(workflowSession?.generatedDocumentPath) fs.unlink(workflowSession.generatedDocumentPath,()=>{});
  for (let index = commands.length - 1; index >= 0; index -= 1) {
    if (commands[index]?.target === jid) commands.splice(index, 1);
  }
  persistState();

  // Extension-owned tabs must also close when CDP port 9222 is unavailable.
  for(const item of cancelled){
    const files=[...(item.preparedDocuments||[]).map(doc=>doc?.file),item.generatedDocumentPath].filter(Boolean);
    for(const file of new Set(files)) fs.unlink(file,()=>{});
    await requestExtension(jid,'CLEANUP_SESSION',{sessionKey:item.sessionKey,closeApplication:true},10000).catch(()=>{});
  }

  if (!cancelled.length) return 0;
  let browser;
  try {
    browser = await puppeteer.connect({
      browserURL: process.env.CHROME_CDP || 'http://127.0.0.1:9222',
      protocolTimeout: 120000
    });
    const targetIds = new Set(cancelled.map(item => item.targetId).filter(Boolean));
    const sessionKeys = new Set(cancelled.map(item => item.sessionKey).filter(Boolean));
    const pageTargets = browser.targets().filter(target=>target.type()==='page');
    for (const target of pageTargets) {
      let matches = targetIds.has(target._targetId);
      if (!matches && sessionKeys.size && /(^|\.)bdris\.gov\.bd$/i.test((()=>{try{return new URL(target.url()).hostname}catch(_){return ''}})())) {
        const page=await target.page().catch(()=>null);
        const pageSessionKey = page ? await page.evaluate(() => {
          const stored = sessionStorage.getItem('bdrisBotSessionKey') || '';
          const named = String(window.name || '').startsWith('BDRIS_BOT:')
            ? String(window.name).slice('BDRIS_BOT:'.length) : '';
          const marker = new URLSearchParams(String(location.hash || '').replace(/^#/, '')).get('bdrisbot') || '';
          return stored || named || marker;
        }).catch(() => '') : '';
        matches = sessionKeys.has(pageSessionKey);
      }
      if (matches) { const page=await target.page().catch(()=>null); if(page) await page.close({runBeforeUnload:false}).catch(() => {}); }
    }
  } catch (error) {
    console.warn('পুরোনো BDRIS tab বন্ধ করা যায়নি:', error.message);
  } finally {
    if (browser) await browser.disconnect().catch(() => {});
  }
  return cancelled.length;
}

async function bindMarkedTab(sessionKey) {
  const browser = await puppeteer.connect({
    browserURL: process.env.CHROME_CDP || 'http://127.0.0.1:9222',
    protocolTimeout: 120000
  });
  try {
    const marker = `#bdrisbot=${encodeURIComponent(sessionKey)}`;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const target = browser.targets().find(item => item.type()==='page' && item.url().includes(marker));
      if (target) return target._targetId;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('Unique marker-সহ BDRIS tab পাওয়া যায়নি');
  } finally { await browser.disconnect(); }
}

async function directUpload(buffer, originalName, index, sessionKey, targetId) {
  const browser = await puppeteer.connect({
    browserURL: process.env.CHROME_CDP || 'http://127.0.0.1:9222',
    protocolTimeout: 120000
  });
  try {
    const page = await getApplicationPage(browser, sessionKey, targetId);
    const ext = path.extname(originalName || '') || '.jpg';
    const temp = path.join(__dirname, '..', `bdris-upload-${Date.now()}-${index}${ext}`);
    fs.writeFileSync(temp, buffer);
    try {
      await page.bringToFront();
      const inputSelector = "input[type='file'][name='files'],input[type='file']";
      let inputs = await page.$$(inputSelector);
      // BDRIS has two layouts: some builds create a new input row for every
      // document, while others keep one upload control and reset/reuse it
      // after the previous file has reached the server. Support both.
      if (!inputs.length || index > 1) {
        const previousCount = inputs.length;
        // BDRIS creates the real file input only after the visible
        // সংযোজন/file-add control is clicked.
        // Click the visible add/upload control in page context. Puppeteer's
        // element.click() can fail when BDRIS replaces the node during AJAX.
        const addClicked = await page.evaluate(() => {
          const nodes = [...document.querySelectorAll('button, .fileinput-button, input[type="button"]')];
          const target = nodes.find(el => {
            const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
            const box = el.getBoundingClientRect();
            return /সংযোজন|add|upload|file/i.test(label) && box.width > 0 && box.height > 0 && !el.disabled;
          });
          if (target) { target.click(); return true; }
          return false;
        });
        if (!previousCount) {
          await page.waitForFunction(selector => document.querySelectorAll(selector).length > 0,
            {timeout:15000}, inputSelector);
        } else if (addClicked) {
          // A new row is optional on BDRIS. Wait briefly, then fall back to
          // the reset shared control used by the alternate page layout.
          await page.waitForFunction((selector, count) => document.querySelectorAll(selector).length > count,
            {timeout:4000}, inputSelector, previousCount).catch(() => {});
        }
        inputs = await page.$$(inputSelector);
        if (index > 1 && inputs.length <= previousCount) {
          console.log(`[BDRIS DIRECT UPLOAD] document ${index}: shared upload control পুনরায় ব্যবহার হচ্ছে`);
        }
      }
      const input = inputs[inputs.length - 1];
      if (!input) throw new Error(`Document ${index} file input তৈরি হয়নি`);
      await input.uploadFile(temp);
      await new Promise(resolve => setTimeout(resolve, 700));
      const wanted = index === 1 ? '41' : '40';
      const select = await page.$$('select.attchment-type-upload');
      const target = select[select.length - 1] || select[0];
      if (!target) throw new Error('Document type select পাওয়া যায়নি');
      const selected = await target.select(wanted);
      if (!selected.includes(wanted)) throw new Error(`Document type ${wanted} নির্বাচন হয়নি`);
      await new Promise(resolve => setTimeout(resolve, 500));
      const start = await page.$$('button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload');
      const button = start[start.length - 1] || start[0];
      if (!button) throw new Error('Start Upload button পাওয়া যায়নি');
      const uploadResponse = page.waitForResponse(response => {
        const request = response.request();
        return request.method() !== 'GET' && /upload|attach|document|file/i.test(response.url());
      }, {timeout:30000}).then(response => ({kind:'response', response})).catch(() => null);
      const uploadUi = page.waitForFunction(() => {
        const failure = document.querySelector('.file-preview-error,.file-upload-error,.kv-fileinput-error');
        if (failure && failure.offsetParent !== null) return 'failed';
        const success = document.querySelector('.file-preview-success,.file-upload-success,.kv-file-uploaded');
        if (success) return 'success';
        const text = document.body?.innerText || '';
        if (/upload failed|আপলোড ব্যর্থ|invalid file|ফাইল.*সঠিক নয়/i.test(text)) return 'failed';
        if (/upload(ed)? successfully|সফলভাবে.*আপলোড/i.test(text)) return 'success';
        return '';
      }, {timeout:30000}).then(async handle => ({kind:'ui', value:await handle.jsonValue()})).catch(() => null);
      await button.click();
      const result = await Promise.race([
        uploadResponse.then(value => value || new Promise(() => {})),
        uploadUi.then(value => value || new Promise(() => {})),
        new Promise(resolve => setTimeout(() => resolve(null), 32000))
      ]);
      if (!result) throw new Error('Document upload success নিশ্চিত করা যায়নি');
      if (result.kind === 'response' && !result.response.ok()) throw new Error(`BDRIS upload server error: HTTP ${result.response.status()}`);
      if (result.kind === 'ui' && result.value === 'failed') throw new Error('BDRIS Document upload ব্যর্থ দেখিয়েছে');
      console.log(`[BDRIS DIRECT UPLOAD] document ${index} uploaded, type=${wanted}`);
      return {ok:true, verified:true};
    } finally { try { fs.unlinkSync(temp); } catch (_) {} }
  } finally { await browser.disconnect(); }
}

async function openPreviewAndSendScreenshot(jid, sessionKey, targetId) {
  const session = applicationSessions.get(sessionKey);
  const year = Number(String(session?.data?.person?.birthDate || '').split(/[\/-]/).pop());
  const relation = year && year <= 2007 ? 'SELF' : 'OTHERS';
  try {
    // The Extension can wait for the application tab, Preview navigation,
    // screenshot, and the OTP keeper. Let that one request finish; retrying
    // this command could click Preview twice.
    const result = await requestExtension(jid, 'FINALIZE_PREVIEW', {sessionKey, relation}, 150000);
    if (!result?.previewOpened && !result?.previewClickStarted) throw new Error('Extension Preview page খোলেনি');
    // Keep the real final application visible in WhatsApp before any OTP is sent.
    let shot=Buffer.alloc(0);
    console.log('[V301 PREVIEW SOURCE]',JSON.stringify({sessionKey,hasSnapshotHtml:!!result.snapshot?.html,hasScreenshot:!!result.screenshot,hasPerson:!!session?.data?.person,personKeys:Object.keys(session?.data?.person||{}).filter(k=>/name|first|last/i.test(k)),snapshotLength:String(result.snapshot?.html||'').length}));
    if(result.snapshot?.html){
      try{shot=await renderPreviewSnapshot(result.snapshot,session?.data?.person);}catch(error){console.warn('পূর্ণ Preview snapshot:',error.message);}
    }
    if(!shot.length && result.screenshot){
      console.warn('[V301 PREVIEW RAW IMAGE] Extension image fallback: DOM fields cannot be filled in this path');
      shot=Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/,''),'base64');
    }
    if(!shot.length)throw new Error('BDRIS Preview খুলেছে কিন্তু OTP-এর আগের আবেদন screenshot পাওয়া যায়নি: '+(result.screenshotError||'Extension capture ব্যর্থ'));

    const sent=await sendImage(jid,shot,'BDRIS শেষ পেজ • OTP পাঠানোর আগের পূর্ণ আবেদন তথ্য');
    if(!sent?.key?.id)throw new Error('BDRIS Preview screenshot WhatsApp-এ পাঠানো নিশ্চিত হয়নি');
    console.log('[BDRIS PREVIEW] Final application screenshot sent before OTP request');
    return {targetId:targetId || '',shotSent:true};
  } catch (extensionError) {
    // This workflow is Extension-owned. Falling through to Puppeteer hides
    // the real upload/Preview error behind an unrelated 127.0.0.1:9222 error.
    console.warn('[BDRIS PREVIEW] Extension Preview ব্যর্থ:', extensionError.message);
    throw extensionError;
  }
  const browser = await puppeteer.connect({
    browserURL: process.env.CHROME_CDP || 'http://127.0.0.1:9222',
    protocolTimeout: 120000
  });
  try {
    const page = await getApplicationPage(browser, sessionKey, targetId);
    await page.evaluate(selectedRelation => {
      const relationNode = selectedRelation === 'OTHERS'
        ? (document.querySelector('#others') || document.querySelector("input[name='relationWithApplicant'][value='OTHERS']"))
        : (document.querySelector('#self') || document.querySelector("input[name='relationWithApplicant'][value='SELF']"));
      if (relationNode && !relationNode.checked) relationNode.click();
      const declaration = document.querySelector('#declaration');
      if (declaration && !declaration.checked && !declaration.disabled) declaration.click();
    }, relation);
    const targetsBefore = browser.targets().filter(target=>target.type()==='page');
    const beforeSet = new Set(targetsBefore.map(target=>target._targetId));
    await page.waitForFunction(() => {
      const button = document.querySelector('#brPreviewButton');
      return button && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    }, {timeout:45000});
    const oldUrl = page.url();
    const oldState = await page.evaluate(() => ({
      text:(document.body?.innerText || '').replace(/\s+/g,' ').slice(0,5000),
      visible:[...document.querySelectorAll('input,button,.modal')].filter(node => {
        const box=node.getBoundingClientRect(); return box.width>0&&box.height>0;
      }).length
    }));
    await page.click('#brPreviewButton');
    const deadline = Date.now() + 8000;
    let previewPage = null;
    while (Date.now() < deadline) {
      const targetsAfter = browser.targets().filter(target=>target.type()==='page');
      const freshTarget = targetsAfter.find(target=>!beforeSet.has(target._targetId));
      previewPage = freshTarget ? await freshTarget.page().catch(()=>null) : null;
      if (previewPage) break;
      const changed = page.url() !== oldUrl || await page.evaluate(previous => {
        const button=document.querySelector('#brPreviewButton');
        const buttonGone=!button||button.offsetParent===null;
        const otpVisible=[...document.querySelectorAll('#phone,input[name="phone"],input[type="tel"],#otp,input[name="otp"],input[placeholder*="OTP" i]')]
          .some(node=>{const box=node.getBoundingClientRect();return box.width>0&&box.height>0;});
        const modalVisible=[...document.querySelectorAll('.modal.show,[role="dialog"]')]
          .some(node=>{const box=node.getBoundingClientRect();return box.width>0&&box.height>0;});
        const text=(document.body?.innerText||'').replace(/\s+/g,' ').slice(0,5000);
        const visible=[...document.querySelectorAll('input,button,.modal')].filter(node=>{const box=node.getBoundingClientRect();return box.width>0&&box.height>0;}).length;
        return buttonGone||otpVisible||modalVisible||text!==previous.text||visible!==previous.visible;
      }, oldState);
      if (changed) { previewPage = page; break; }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    // Some BDRIS builds redraw the same controls in-place without changing
    // URL/text. The trusted click already completed, so use the current page
    // as the Preview/OTP surface instead of failing the whole workflow.
    if (!previewPage) previewPage = page;
    await previewPage.bringToFront();
    await previewPage.waitForFunction(() => document.readyState === 'complete', {timeout:30000});
    const shot = await previewPage.screenshot({type:'png', fullPage:true});
    await sendImage(jid, shot, 'BDRIS Preview screenshot');
    console.log('[BDRIS PREVIEW] #brPreviewButton clicked and screenshot sent');
    return {targetId:previewPage.target()._targetId};
  } finally { await browser.disconnect(); }
}

const normalizeDigits = value => String(value || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

async function fetchUdcOtpResponseText(phone) {
  const cleanPhone = normalizeDigits(phone);
  const otpUrl = ['https:', '', 'api.udcsheva.com', 'sendotp.php'].join('/');
  const res = await fetch(otpUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    },
    body: new URLSearchParams({ phone: cleanPhone }).toString(),
    redirect: 'follow'
  });
  const html = await res.text();
  const decoded = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const rawLines = decoded.split(/\r?\n/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const isNoise = l => /^(?:Secure OTP Sender|Secure gateway|Identity verification|Verify with a secure OTP\.?|Verify with a|secure OTP\.?|Enter your Bangladeshi mobile number to receive a one-time verification code\.?|time verification code\.?|Mobile number|11 digits|\+88|Send verification code|Protected verification.*|Your number stays private)$/i.test(l);
  const isStatus = l => /^OTP\s*Procedure\s*Finished\s*\(HTTP\s*\d+\)$/i.test(l);
  const filteredLines = rawLines.filter(l => !isNoise(l) && !isStatus(l));
  const procLine = rawLines.find(l => isStatus(l)) || '';
  const joinedAll = rawLines.join(' | ');

  let toastBanner = '';
  const tmMatch = html.match(/msgEl\.textContent\s*=\s*"((?:[^"\\]|\\.)*)"/i);
  if (tmMatch && tmMatch[1]) {
    try { toastBanner = JSON.parse('"' + tmMatch[1] + '"').trim(); }
    catch (_) { toastBanner = tmMatch[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim(); }
  }

  let baseMsg = '';
  if (toastBanner) {
    const isOkToast = /Success:\s*OTP\s*Sent/i.test(toastBanner) || /সফল/i.test(toastBanner);
    baseMsg = (isOkToast ? '✅ ' : '⛔ ') + toastBanner + (procLine ? '\n' + procLine : '');
  } else if (/Success:\s*OTP\s*Sent/i.test(joinedAll)) {
    baseMsg = '✅ সফল: OTP পাঠানো হয়েছে।' + (procLine ? '\n' + procLine : '');
  } else if (/একই মোবাইল নম্বর সর্বোচ্চ ৫ বার|সর্বোচ্চ ৫ বার|limit\s*exceeded|max(?:imum)?\s*5|5\s*times/i.test(joinedAll)) {
    baseMsg = filteredLines.length ? ('⛔ ' + filteredLines.slice(0, 3).join('\n') + (procLine ? '\n' + procLine : '')) : ('⛔ একই মোবাইল নম্বর সর্বোচ্চ ৫ বার ব্যবহার করতে পারবেন।' + (procLine ? '\n' + procLine : ''));
  } else if (filteredLines.length) {
    baseMsg = filteredLines.slice(0, 3).join('\n') + (procLine ? '\n' + procLine : '');
  } else if (/\(HTTP\s*400\)/i.test(procLine)) {
    baseMsg = '⛔ একই মোবাইল নম্বর সর্বোচ্চ ৫ বার ব্যবহার করতে পারবেন।\n' + procLine;
  } else {
    baseMsg = procLine || 'UDC থেকে কোনো রেসপন্স টেক্সট পাওয়া যায়নি';
  }

  const stMatch = baseMsg.match(/OTP\s*Procedure\s*Finished\s*\(HTTP\s*\d+\)/i);
  const st = stMatch ? stMatch[0] : '';
  const cleaned = baseMsg
    .replace(/Secure\s*OTP\s*Sender/gi, ' ')
    .replace(/Secure\s*gateway/gi, ' ')
    .replace(/Identity\s*verification/gi, ' ')
    .replace(/Verify\s*with\s*a\s*secure\s*OTP\.?/gi, ' ')
    .replace(/Verify\s*with\s*a/gi, ' ')
    .replace(/secure\s*OTP\.?/gi, ' ')
    .replace(/Enter\s*your\s*Bangladeshi\s*mobile\s*number\s*to\s*receive\s*a\s*one-time\s*verification\s*code\.?/gi, ' ')
    .replace(/Mobile\s*number/gi, ' ')
    .replace(/11\s*digits/gi, ' ')
    .replace(/\+88/g, ' ')
    .replace(/Send\s*verification\s*code/gi, ' ')
    .replace(/Protected\s*verification[^\r\n]*/gi, ' ')
    .replace(/Your\s*number\s*stays\s*private/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  const body = toastBanner ? (toastBanner + (st ? '\n' + st : '')) : (cleaned || st || 'UDC রেসপন্স পাওয়া যায়নি');
  return '📱 নম্বর: ' + cleanPhone + '\n' + body;
}

function shortOtpError(error){
  const message=String(error?.message||'');
  console.warn('[OTP SEND ERROR]',message);
  if(/মেয়াদ শেষ হয়নি|মেয়াদ শেষ হয়নি|মেয়াদ শেষ হয়নি|not expired/i.test(message))return '🔐 আগের OTP ব্যবহার করুন।';
  if(/timeout|timed out/i.test(message))return '⚠️ OTP সাড়া পেতে দেরি হচ্ছে। আবার চেষ্টা করুন।';
  return '⚠️ OTP পাঠানো যায়নি। আবার চেষ্টা করুন।';
}

async function sendOtpForSession(session, phone) {
  // /Otp Keper fixed JSON is reference/context only. It never fills BDRIS.
  // SEND_OTP uses the completed-session keeper clone; the received OTP is
  // always submitted to session.sessionKey: the original verified application.
  const source=session.otpKeeperData||session.data||{};
  const applicant=source.applicant||session.data?.applicant||{};
  await requestExtension(session.jid,'SEND_OTP',{
    sessionKey:session.sessionKey,
    phone,
    relation:applicant.relation||'OTHERS',
    applicantName:applicant.name||source.person?.nameEn||[source.person?.firstNameEn,source.person?.lastNameEn].filter(Boolean).join(' '),
    applicantBrn:applicant.brn||'',
    applicantDob:applicant.dob||'',
    officeAddressType:source.officeType||session.data?.officeType||'BIRTHPLACE',
    personNameBn:source.person?.nameBn||[source.person?.firstNameBn,source.person?.lastNameBn].filter(Boolean).join(' '),
    personNameEn:source.person?.nameEn||[source.person?.firstNameEn,source.person?.lastNameEn].filter(Boolean).join(' '),
    fatherNameEn:source.father?.nameEn||'',
    motherNameEn:source.mother?.nameEn||''
  },45000);
  try {
    const udcReply = await fetchUdcOtpResponseText(phone);
    session.lastUdcOtpResponse = udcReply;
    return udcReply;
  } catch (udcErr) {
    console.warn('[V153 UDC OTP RESPONSE WARN]', udcErr?.message || udcErr);
    return '';
  }
}

async function submitOtpAndReadResult(session, otp, beforeSubmit) {
  let browser;
  try {
    browser = await puppeteer.connect({browserURL:process.env.CHROME_CDP || 'http://127.0.0.1:9222', protocolTimeout:120000});
  } catch (error) {
    if (!/webSocket URL|ECONNREFUSED|fetch failed|127\.0\.0\.1:9222/i.test(error.message)) throw error;
    let preSubmitSent=false;
    if(beforeSubmit){
      // New Extension captures the real tab after filling OTP, before Submit.
      // Older Extensions still use their original SUBMIT_OTP path.
      try{
        const prepared=await requestExtension(session.jid,'PREPARE_OTP_SCREENSHOT',{
          sessionKey:session.sessionKey,otp,phone:session.phone
        },30000);
        const image=prepared.snapshot?.html ? await renderPreviewSnapshot(prepared.snapshot,session.data?.person)
          : prepared.screenshot ? Buffer.from(String(prepared.screenshot).replace(/^data:image\/png;base64,/,''),'base64') : Buffer.alloc(0);
        if(image.length){await beforeSubmit(image);preSubmitSent=true;}
      }catch(previewError){console.warn('Extension pre-submit screenshot:',previewError.message);}
    }
    const result=await requestExtension(session.jid,'SUBMIT_OTP',{
      sessionKey:session.sessionKey,otp,phone:session.phone
    },120000);
    let screenshot=result.snapshot?.html
      ? await renderPreviewSnapshot(result.snapshot,session.data?.person)
      : result.screenshot ? Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/,''),'base64') : Buffer.alloc(0);

    return {applicationNumber:result.applicationNumber||'',serverMessage:result.serverMessage||'BDRIS আবেদন গ্রহণ করেছে',status:result.status||'success',addresses:result.addresses||{},screenshot,screenshotError:result.screenshotError||'',preSubmitSent,targetId:session.targetId||''};
  }
  try {
    const page = await getApplicationPage(browser, session.sessionKey, session.targetId);
    await page.bringToFront();
    const oldText = await page.evaluate(() => document.body?.innerText || '');
    const prepared = await page.evaluate(values => {
      const phone = document.querySelector('#phone,input[name="phone"],input[type="tel"]');
      if(phone&&values.phone){
        const phoneSetter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
        if(phoneSetter) phoneSetter.call(phone,values.phone); else phone.value=values.phone;
        phone.dispatchEvent(new Event('input',{bubbles:true}));
        phone.dispatchEvent(new Event('change',{bubbles:true}));
      }
      const input = document.querySelector('#otp,input[name="otp"],input[placeholder*="OTP" i]');
      if (!input) return {ok:false,error:'OTP input পাওয়া যায়নি'};
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, values.otp); else input.value = values.otp;
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
      const button = [...document.querySelectorAll('button,input[type="button"],input[type="submit"]')]
        .find(node => /সাবমিট|submit/i.test(node.innerText || node.value || ''));
      if (!button || button.disabled) return {ok:false,error:'Submit button ready নয়'};
      return {ok:true};
    }, {otp,phone:session.phone||''});
    if (!prepared.ok) throw new Error(prepared.error);
    // Preserve the full application/OTP page while every field is still
    // visible. The success page keeps only the application number.
    let screenshot = await page.screenshot({type:'png',fullPage:true});
    if(beforeSubmit) await beforeSubmit(screenshot);
    const clicked = await page.evaluate(() => {
      const button = [...document.querySelectorAll('button,input[type="button"],input[type="submit"]')]
        .find(node => /সাবমিট|submit/i.test(node.innerText || node.value || ''));
      if (!button || button.disabled) return {ok:false,error:'Submit button ready নয়'};
      button.click();
      return {ok:true};
    });
    if (!clicked.ok) throw new Error(clicked.error);
    await page.waitForFunction(previous => {
      const text=document.body?.innerText||'';
      const failures=/ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|invalid\s*otp|otp.{0,20}incorrect|otp.{0,20}expir(?:ed|y)|duplicated information|duplicate(?:d)? information|তথ্য.{0,20}(?:আগেই|ইতিমধ্যে).{0,20}(?:আছে|রয়েছে|রয়েছে)|আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)|submission.{0,20}failed|validation error/i;
      const done=/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*[0-9]{6,}|সফলভাবে.*(?:জমা|দাখিল|সম্পন্ন)|application.*(?:submitted|successful)/i;
      const alerts=[...document.querySelectorAll('.alert-danger,.invalid-feedback,.text-danger,[role="alert"]')].some(n=>n.offsetParent!==null&&String(n.innerText||n.textContent||'').trim());
      return failures.test(text)||done.test(text)||alerts||text!==previous;
    }, {timeout:15000}, oldText).catch(() => {});
    const pageResult=await page.evaluate(() => ({text:document.body?.innerText||'',alerts:[...document.querySelectorAll('.alert-danger,.invalid-feedback,.text-danger,[role="alert"]')].filter(n=>n.offsetParent!==null).map(n=>(n.innerText||n.textContent||'').trim()).filter(Boolean)}));
    const text=pageResult.text;
    const failurePatterns=[/ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|invalid\s*otp|otp.{0,20}incorrect/i,/otp.{0,20}expir(?:ed|y)|মেয়াদ.{0,20}শেষ|মেয়াদ.{0,20}শেষ/i,/duplicated information|duplicate(?:d)? information|একই জন্মতারিখ.{0,50}(?:একাধিক|নিবন্ধন)|জন্মতারিখ.{0,50}একাধিক নিবন্ধন|তথ্য.{0,20}(?:আগেই|ইতিমধ্যে).{0,20}(?:আছে|রয়েছে|রয়েছে)|ডুপ্লিকেট/i,/আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)|submission.{0,20}failed|validation error/i];
    const actualFailure=pageResult.alerts.find(line=>failurePatterns.some(re=>re.test(line)))||text.split('\n').map(line=>line.trim()).find(line=>failurePatterns.some(re=>re.test(line)));
    if(actualFailure)throw new Error(actualFailure.slice(0,700));
    const match = text.match(/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
    const submitted = !!match || /সফলভাবে.*(?:জমা|দাখিল|সম্পন্ন)|application.*(?:submitted|successful)/i.test(text);
    if (!submitted) throw new Error(pageResult.alerts[0]||text.split('\n').map(line=>line.trim()).filter(Boolean).slice(-4).join(' | ')||'BDRIS Submit-এর রেসপন্স পাওয়া যায়নি');

    const successLine=text.split('\n').map(line=>line.trim()).filter(Boolean).find(line=>/(?:সফলভাবে|জমা|দাখিল|সম্পন্ন|application.*(?:submitted|successful)|আবেদনপত্র?\s*নম্বর)/i.test(line))||`আবেদন নম্বর ${match?.[1]||'নিশ্চিত হয়েছে'}`;
    return {applicationNumber:match?.[1] || '',serverMessage:successLine.slice(0,500),status:'success', screenshot, preSubmitSent:!!beforeSubmit,targetId:page.target()._targetId};
  } finally { await browser.disconnect(); }
}

function officeType(text) {
  const v = clean(text).toLowerCase().replace(/\s+/g, '');
  if (/জন্মস্থান|জন্ম|birthplace|birth/.test(v)) return 'BIRTHPLACE';
  if (/স্থায়ী|স্থায়ী|permanent/.test(v)) return 'PERMANENT';
  return '';
}

const MANUAL_OTP_KEEPER_JSON = {
  person:{firstNameBn:"হৃদ",lastNameBn:"মিয়",firstNameEn:"ROY",lastNameEn:"MI",birthDate:"05/03/2004",childOrder:"4",gender:"MALE"},
  father:{brn:"",birthDate:"",nameBn:"জসজডজডজজড",nameEn:"MD Ghshhshs",nid:"",passport:"",nationality:"1"},
  mother:{brn:"",birthDate:"",nameBn:"জাজসজজডহডহ",nameEn:"jdjdjdjjdjdjjd ",nid:"",passport:"",nationality:"1"},
  birthPlace:{country:"1",division:"সিলেট বিভাগ",district:"হবিগঞ্জ",upazila:"আজমিরীগঞ্জ",union:"আজমিরীগঞ্জ",ward:"1",postOfficeBn:"কাকাইলছেও",villageBn:"কামালপুর",postOfficeEn:"KAKAILSEO",villageEn:"KAMALPUR"},
  permanentAddress:{country:"1",division:"ঢাকা",district:"ঢাকা",upazila:"ঢাকা দক্ষিণ সিটি কর্পোরেশন",union:"",ward:"৬৩",area:"অঞ্চল - ০৯",postOfficeBn:"দনিয়া-১২৩৬",postOfficeEn:"Donia-1236",postCode:"1236",villageBn:"শেখদী",villageEn:"Sekdi",houseRoadBn:"",houseRoadEn:""},
  presentAddress:{country:"1",division:"ঢাকা",district:"ঢাকা",upazila:"ঢাকা দক্ষিণ সিটি কর্পোরেশন",union:"",ward:"৬৩",area:"অঞ্চল - ০৯",postOfficeBn:"দনিয়া-১২৩৬",postOfficeEn:"Donia-1236",postCode:"1236",villageBn:"শেখদী",villageEn:"Sekdi",houseRoadBn:"",houseRoadEn:""}
};

async function startManualOtpKeeper(jid){
  const candidates=[...applicationSessions.values()]
    .filter(x=>x&&x.jid===jid&&!['completed','cancelled'].includes(x.state))
    .sort((a,b)=>(b.otpReadyAt||b.createdAt||0)-(a.otpReadyAt||a.createdAt||0));
  const session=candidates.find(x=>x.state==='preview-error')||candidates[0];
  if(!session){await send(jid,'/Otp Keper চালানোর মতো কোনো pending আবেদন পাওয়া যায়নি।');return;}
  const keeperJson=JSON.parse(JSON.stringify(MANUAL_OTP_KEEPER_JSON));
  await requestExtension(jid,'CREATE_MANUAL_OTP_KEEPER',{sessionKey:session.sessionKey,json:keeperJson},60000);
  session.otpKeeperData=keeperJson;
  session.phone='';
  session.state='awaiting-phone';
  session.otpReadyAt=Date.now();
  activeOtpSessions.set(jid,session);
  applicationSessions.set(session.sessionKey,session);
  persistState();
  await send(jid,'🔐 কোড পাঠাতে মোবাইল নম্বর দিন।');
}

function applyDefaultApplicant(data) {
  const birthDate = String(data?.person?.birthDate || '');
  const year = Number(birthDate.split(/[\/-]/).pop());
  if (!data.person) data.person = {};
  if (!data.applicant) data.applicant = {};
  if (year && year >= 2008) {
    data.applicant.relation = 'OTHERS';
    data.applicant.brn = '19875919471036920';
    data.applicant.dob = '10/08/1987';
    data.applicant.name = 'MST NIPA AKTER';
  } else if (year && year <= 2007) {
    data.applicant.relation = 'SELF';
  }
  return data;
}

async function uploadDocumentBuffer(buffer, name, session, jid, automatic=false) {
  if ((session.doc || 0) >= 2) throw new Error('২টি Document ইতোমধ্যে upload হয়েছে।');
  const no = (session.doc || 0) + 1;
  // Upload is Extension-owned for every user, with the sessionKey selecting
  // that user's exact tab. The old CDP branch hard-coded 41/40 and bypassed
  // the Extension's actual 31/30 vs 41/40 document-type detection.
  const ext = path.extname(name).toLowerCase();
  const mimeType = ext === '.png' ? 'image/png' : ext === '.pdf' ? 'application/pdf' : 'image/jpeg';
  await requestExtension(jid, 'UPLOAD_FILE', {
    sessionKey:session.sessionKey,
    index:no,
    fileName:name,
    mimeType,
    base64:buffer.toString('base64')
  },100000);
  session.doc = no;
  session.state = no === 1 ? 'documents' : 'opening-preview';
  applicationSessions.set(session.sessionKey, session);
  persistState();
  if (no === 1) {
    if(automatic) console.log(`[DOCUMENT UPLOAD] ${session.shortId}: parent document uploaded; uploading medical document`);
    else await send(jid, `📎 আবেদন ${session.shortId}: চিকিৎসা Document পাঠান।`);
  } else {
    console.log(`[DOCUMENT UPLOAD] ${session.shortId}: চিকিৎসা Document uploaded; opening Preview`);
    activeDocuments.delete(jid);
    persistState();
    try {
      const preview = await openPreviewAndSendScreenshot(jid, session.sessionKey, session.targetId);
      session.targetId = preview.targetId || session.targetId;
      session.previewShotSent=!!preview.shotSent;
      session.phone = '';
      session.state = 'awaiting-phone';
      session.otpReadyAt = Date.now();
      session.commandAuthorized = true;
      session.authorizedJid = jid;
      activeOtpSessions.set(jid, session);
      applicationSessions.set(session.sessionKey, session);
      sessions.set(jid, session);
      persistState();
      console.log(`[OTP READY] ${session.shortId || session.sessionKey} → ${jid} → awaiting-phone`);
      try{
        await send(jid, `Otp নাম্বার দিন`);
        console.log(`[OTP PROMPT SENT] ${session.shortId || session.sessionKey} → ${jid}`);
      }catch(promptError){
        console.warn(`[OTP PROMPT SEND FAILED] ${session.shortId || session.sessionKey}: ${promptError.message}`);
      }
    } catch (e) {
      session.state = 'preview-error';session.retryReady=true;session.lastSubmitError=String(e?.message||e);
      applicationSessions.set(session.sessionKey, session);
      persistState();
      await send(jid, 'Preview/OTP page খোলা যায়নি: ' + e.message);
    }
  }
}

async function queueDocument(message, session, jid) {
  if (uploadLocks.get(jid)) throw new Error('আগের Document এখনো upload হচ্ছে। কিছুক্ষণ অপেক্ষা করুন।');
  uploadLocks.set(jid, true);
  try {
    const buffer = await downloadMediaMessage(message, 'buffer', {}, {
      logger: P({level:'silent'}),
      reuploadRequest: socket.updateMediaMessage
    });
    const no=(session.doc||0)+1;
    const name = message.message?.documentMessage?.fileName || `document-${no}.jpg`;
    const retryFile=cacheDocument(buffer,`retry-${no}`);
    session.retryDocuments=[...(session.retryDocuments||[]).filter(item=>item.index!==no),{index:no,file:retryFile,name}];
    applicationSessions.set(session.sessionKey,session);persistState();
    await uploadDocumentBuffer(buffer,name,session,jid,false);
  } finally {
    uploadLocks.delete(jid);
  }
}

async function uploadPreparedDocuments(session,jid) {
  if(uploadLocks.get(jid)) return;
  const documents=session.preparedDocuments||[];
  if(!documents.length||documents.length>2) throw new Error('Retry/Auto upload-এর জন্য ১–২টি prepared Document প্রয়োজন');
  uploadLocks.set(jid,true);
  session.preparedUploadStarted=true;
  applicationSessions.set(session.sessionKey,session);
  persistState();
  try{
    for(let index=session.doc||0;index<documents.length;index++){
      const item=documents[index];
      if(!item?.file||!fs.existsSync(item.file)) throw new Error(`Prepared Document ${index+1} file পাওয়া যায়নি`);
      await uploadDocumentBuffer(fs.readFileSync(item.file),item.name||`prepared-document-${index+1}.jpg`,session,jid,true);
    }
    session.reactionDocumentFiles=[...new Set(documents.map(item=>item.file).filter(Boolean))];
    if(documents.length===1) await send(jid,'📎 দ্বিতীয় ডকু দিন');
  }catch(error){
    session.preparedUploadStarted=false;session.retryReady=true;session.lastSubmitError=String(error?.message||error);
    applicationSessions.set(session.sessionKey,session);
    persistState();
    throw error;
  }finally{
    uploadLocks.delete(jid);
  }
}

async function activateNextDocumentSession(jid) {
  if (activeDocuments.has(jid)) return;
  const queue = readyQueues.get(jid) || [];
  while (queue.length) {
    const key = queue.shift();
    const session = applicationSessions.get(key);
    if (!session || session.state === 'uploaded') continue;
    session.state = 'documents';
    session.doc = Number.isInteger(session.doc) ? session.doc : 0;
    activeDocuments.set(jid, session);
    readyQueues.set(jid, queue);
    persistState();
    if(Array.isArray(session.preparedDocuments)&&session.preparedDocuments.length>=1&&session.preparedDocuments.length<=2){
      console.log(`[DOCUMENT UPLOAD] ${session.shortId}: auto uploading two prepared documents`);
      uploadPreparedDocuments(session,jid).catch(async error=>{
        await send(jid, session.lastStageError?.detail && Date.now()-session.lastStageError.at<120000 ? `BDRIS ${session.lastStageError.stage} ধাপে থেমেছে: ${session.lastStageError.detail}` : 'Document upload ব্যর্থ: '+error.message);
      });
    }else{
      await send(jid, `আবেদন ${session.shortId}: সব তথ্য পূরণ হয়েছে। পিতা/মাতা Document পাঠান।`);
    }
    return;
  }
  readyQueues.set(jid, queue);
  persistState();
}

async function startReviewedApplication(jid,session) {
  if(!session.reviewApproved){await send(jid,'আগে WhatsApp review ছবিতে reaction দিন অথবা React লিংকে তথ্য যাচাই করে সম্মতি দিন।');return;}
  const type=session.reviewCommand?.mode==='all'?'BIRTHPLACE':'PERMANENT';
  // V100 STRICT PROFILE LEASE: every application must reserve one FREE
  // Extension profile before START_APPLICATION is sent. Never put an unbound
  // application in the any-profile queue: that allowed a profile already busy
  // with another user's tab to claim a second application.
  const profileId=availableApplicationProfile(jid) || '';
  if(!profileId){
    // V257: lack of an available profile is a retryable wait, never cancellation.
    session.state='profile-await-new-reaction';
    session.profileLeaseActive=false;session.profileId='';
    session.profileRetryReactionId=String(session.reviewImageId||'');
    sessions.set(jid,session);persistState();
    const ids=connectedProfileIds(), occupied=occupiedProfileIds();
    const assigned=userProfileAssignments.get(jid)||'';
    await send(jid,(assigned
      ? `আপনার নির্ধারিত ${profileDisplay(assigned)} এখন ${ids.includes(assigned)?'ব্যস্ত':'offline'}।`
      : `⏳ প্রোফাইল খালি নেই (সংযুক্ত ${ids.length}, ব্যস্ত ${ids.filter(id=>occupied.has(id)).length})।`)
      +' আবেদন অপেক্ষায়। /প্রোফাইল দিন; তারপর Review-তে নতুন Reaction দিন।');
    return;
  }
  // V126 FINAL NAME MODIFIER GUARD: React review/edit/approve may round-trip the JSON
  // through browser/server code. Re-apply the command modifier at the LAST Bot boundary
  // immediately before START_APPLICATION so intentional name suffixes cannot be lost.
  // F/M are selectors only; applyNameModifier never appends them to the name.
  // V131: put the requested hidden/apostrophe suffix into the FINAL JSON itself.
  // Do this AFTER every parser/review/default round-trip and immediately before sending JSON
  // to Extension, so Extension does not have to invent/recover the suffix.
  session.data=restoreThreeAddressOfficeSelection(session,session.data,'before-extension');
  try {
    if (typeof officeMatchRegistrar === 'function') {
      const person = session.data?.person || {};
      const birthDate = person.birthDate || session.formatDob || '';
      const nameBn = person.nameBn || [person.firstNameBn, person.lastNameBn].filter(Boolean).join(' ') || '';
      const nameEn = person.nameEn || [person.firstNameEn, person.lastNameEn].filter(Boolean).join(' ') || '';
      const office = session.reviewCommand?.office || {};
      const officeName = office.name || session.reviewCommand?.officeLabel || '';
      const targetJid = String(session.sourceOriginJid || session.sourceGroupId || jid || '').trim() || jid;
      const groupId = String(session.sourceGroupId || (String(targetJid).endsWith('@g.us') ? targetJid : '') || (String(jid).endsWith('@g.us') ? jid : '') || String(session.groupId || ''));
      const appStartSig = crypto.createHash('sha256')
        .update(JSON.stringify([targetJid, birthDate, office.id || officeName, nameBn, nameEn, groupId]))
        .digest('hex')
        .slice(0, 16);
      if (session.appStartMatchSignature !== appStartSig && birthDate) {
        officeMatchRegistrar({
          applicationNumber: session.applicationNumber || '',
          birthDate,
          customerJid: targetJid,
          groupId,
          nameBn,
          nameEn,
          officeId: office.id || '',
          officeName
        });
        session.appStartMatchSignature = appStartSig;
        persistState();
      }
    }
  } catch (matchErr) {
    console.warn('[V153 START MATCH REGISTER WARN]', matchErr?.message || matchErr);
  }
  session.data=applyDefaultApplicant(session.data);
  if(session.reviewCommand?.nameModifier){
    session.data=reactApplication.applyNameModifier(session.data,session.reviewCommand.nameModifier);
  }
  session.sessionKey=crypto.randomUUID();session.shortId=session.sessionKey.slice(0,6).toUpperCase();
  updateFormatIntake(session,'processing');
  session.jid=jid;session.profileId=profileId;session.profileLeaseActive=true;session.data.officeType=type;
  session.state='waiting-extension';session.doc=0;
  session.data.__botJid=jid;session.data.__botSessionKey=session.sessionKey;session.data.__botProfileId=profileId;
  // V127: carry the selector as metadata so Extension can enforce the exact suffix at the final DOM boundary.
  session.data.__nameModifier=session.reviewCommand?.nameModifier ? structuredClone(session.reviewCommand.nameModifier) : null;
  sessions.set(jid,session);applicationSessions.set(session.sessionKey,session);persistState();
  try{
    const layoutProfiles=connectedProfileIds().slice().sort();
    const tileSlot=Math.max(0,layoutProfiles.indexOf(profileId));
    session.data.__tileSlot=tileSlot; session.data.__tileCount=Math.min(3,Math.max(1,layoutProfiles.length));
    // Final JSON guard: re-apply once more on the exact object serialized to Extension.
    // JSON.stringify/parse preserves U+00AD, so the payload itself now contains the mark.
    const finalJsonForExtension=session.reviewCommand?.nameModifier
      ? reactApplication.applyNameModifier(session.data,session.reviewCommand.nameModifier)
      : structuredClone(session.data);
    finalJsonForExtension.__nameModifier=session.data.__nameModifier;
    session.data=finalJsonForExtension; persistState();
    await requestExtension(jid,'START_APPLICATION',{sessionKey:session.sessionKey,officeType:type,json:finalJsonForExtension,tileSlot:session.data.__tileSlot,tileCount:session.data.__tileCount},45000);
  }catch(error){
    applicationSessions.delete(session.sessionKey);
    session.state='address';session.profileLeaseActive=false;session.profileId='';session.sessionKey='';session.retryReady=true;session.lastSubmitError=String(error?.message||error);sessions.set(jid,session);persistState();
    await send(jid,'আবেদন ফিল শুরু হয়নি: '+error.message+'। আবার /start-reviewed লিখুন।');
  }
}

async function finishReactReview(jid,session){
  // V136: if gender is missing, send TWO separate WhatsApp choice messages.
  // The reaction emoji itself is irrelevant; the reacted message ID selects the gender.
  const currentGender=String(session.parserResult?.data?.person?.gender||'').trim().toUpperCase();
  if(!['MALE','FEMALE','THIRD_GENDER'].includes(currentGender)){
    const maleMessage=await send(jid,'👨 পুরুষ');
    const femaleMessage=await send(jid,'👩 মহিলা');
    if(!maleMessage?.key?.id || !femaleMessage?.key?.id) throw new Error('লিঙ্গ নির্বাচন message ID পাওয়া যায়নি');
    session.genderReactionMessageIds={MALE:maleMessage.key.id,FEMALE:femaleMessage.key.id};
    delete session.genderReactionMessageId;
    session.state='gender-await-reaction';
    sessions.set(jid,session);persistState();
    return;
  }
  const candidate=session.candidateIndex==null?null:session.parserResult.addressCandidates?.[session.candidateIndex];
  session.data=reactApplication.withOffice(session.parserResult.data,session.reviewCommand,candidate);
  const review=await reactApplication.createReview(session);
  session.reviewToken=review.token;
  const image=await renderReactReview(session,review.token);

  const sent=await sendImage(jid,image,`📋 ${session.reviewCommand.office.name} • 👍`);
  if(!sent?.key?.id) throw new Error('Review ছবির WhatsApp message ID পাওয়া যায়নি');
  delete session.parserCookie;
  session.reviewImageId=sent.key.id;session.state='review-await-reaction';sessions.set(jid,session);persistState();

  // V117: screenshot MUST be delivered first. Only after WhatsApp confirms the
  // screenshot message do we obtain/deliver the Public Review URL. This task is
  // detached so a slow Cloudflare propagation never blocks reactions/application.
  void (async()=>{
    // V173: transient Cloudflare DNS failures used to abandon the Public Review URL
    // after only 60 seconds. Keep recovery alive for 5 minutes; review/application
    // processing remains detached and is never blocked by tunnel recovery.
    const deadline=Date.now()+300000;
    let reviewBase='';
    while(Date.now()<deadline && !reviewBase){
      try{ reviewBase=await reactApplication.reviewSiteUrl({maxWaitMs:7000}); }
      catch(error){ console.warn('[PUBLIC REVIEW] post-screenshot retry:',error.message); }
      if(!reviewBase) await new Promise(resolve=>setTimeout(resolve,2000));
    }
    if(reviewBase){
      await send(jid,`🔗 তথ্য যাচাই/সংশোধন: ${reviewBase}/?review=${encodeURIComponent(review.token)}
সম্মতিতে টিক দিলে আবেদন শুরু হবে।`).catch(()=>{});
    }else{
      console.warn('[PUBLIC REVIEW] HTTPS URL was not ready within 5 minutes; local review remains available and next review will retry tunnel startup');
    }
  })();
}

function reactionTargetIds(entry){
  return [...new Set([entry?.reaction?.key?.id,entry?.key?.id,entry?.message?.reactionMessage?.key?.id].filter(Boolean).map(String))];
}
async function handleGenderReaction(jid,targetId,reactionText){
  const session=sessions.get(jid);
  if(!session||session.state!=='gender-await-reaction')return false;
  // A removed reaction has an empty text and must not select anything.
  if(!String(reactionText||''))return false;
  const ids=session.genderReactionMessageIds||{};
  const targets=(Array.isArray(targetId)?targetId:[targetId]).filter(Boolean).map(String);
  let gender='';
  if(targets.includes(String(ids.MALE||'')))gender='MALE';
  else if(targets.includes(String(ids.FEMALE||'')))gender='FEMALE';
  else return false;

  // Lock the first valid choice immediately so duplicate/late reaction events cannot change it.
  session.state='gender-selected';
  const safeData=session.parserResult?.data || session.data;
  if(!safeData?.person){session.state='gender-await-reaction';sessions.set(jid,session);persistState();return false;}
  safeData.person={...safeData.person,gender};
  session.parserResult={...(session.parserResult||{}),data:safeData};
  session.data=safeData;
  delete session.genderReactionMessageIds;
  delete session.genderReactionMessageId;
  sessions.set(jid,session);persistState();
  await send(jid,`✅ লিঙ্গ: ${gender==='MALE'?'পুরুষ':'মহিলা'}`).catch(()=>{});
  session.state='react-format';
  sessions.set(jid,session);persistState();
  await finishReactReview(jid,session);
  return true;
}

// V153 three-address command guard: review edits must never replace the office's
// original birthplace/permanent/present selection for /আবেদন OFFICE/৩.
function restoreThreeAddressOfficeSelection(session, data, stage='review') {
  if (session?.reviewCommand?.mode !== 'all') return data;
  const office = session.reviewCommand.office;
  if (!office?.address || typeof office.address !== 'object' || !Object.keys(office.address).length)
    throw new Error('৩-ঠিকানা অফিসের মূল ঠিকানা পাওয়া যায়নি; Extension-এ ভুল ঠিকানা পাঠানো বন্ধ করা হয়েছে');
  const original = structuredClone(office.birthPlace || office.permanentAddress || office.address);
  const permanent = structuredClone(office.permanentAddress || office.address);
  const present = structuredClone(office.presentAddress || office.permanentAddress || office.address);
  const result = structuredClone(data || {});
  result.birthPlace = structuredClone(original);
  result.permanentAddress = permanent;
  result.presentAddress = present;
  console.log(`[V153 THREE ADDRESS] stage=${stage} office=${String(office.id||office.name||'')} mode=all birthDistrict=${String(original.district||'')} permanentDistrict=${String(permanent.district||'')} presentDistrict=${String(present.district||'')}`);
  return result;
}

async function handleReviewReaction(jid,targetId,reactionText){
  const session=sessions.get(jid);
  if(!session||!reactionText)return false;
  if(session.state==='profile-await-new-reaction'){
    if(String(targetId||'')!==String(session.profileRetryReactionId||session.reviewImageId||''))return false;
    // Require a fresh reaction event; previous consent never automatically resumes.
    if(session.profileRetryInFlight)return true;
    session.profileRetryInFlight=true;sessions.set(jid,session);
    try{
      if(!availableApplicationProfile(jid)){
        await send(jid,'⚠️ এখনও কোনো খালি ও সংযুক্ত Profile পাওয়া যায়নি। /প্রোফাইল দিয়ে Profile সেট করে আবার নতুন Reaction দিন।');
      }else{
        await send(jid,'✅ নতুন Reaction পাওয়া গেছে। উপলব্ধ Profile-এ আবেদন পাঠানোর চেষ্টা হচ্ছে…');
        await startReviewedApplication(jid,session);
      }
    }finally{session.profileRetryInFlight=false;sessions.set(jid,session);persistState();}
    return true;
  }
  if(session.state!=='review-await-reaction')return false;
  if(String(targetId||'')!==String(session.reviewImageId||''))return false;
  // Change state immediately so duplicate Baileys reaction events cannot race
  // and start/cancel the same application twice.
  // V180: A WhatsApp reaction is consent too. Run the same GEO/Ward
  // normalization that the React Approve button runs before starting BDRIS.
  // This prevents reaction-started applications from using the pre-review JSON
  // where birthPlace.union/ward can still be blank.
  if(session.reviewToken){
    try{
      const approved=await reactApplication.autoApproveReview(session.reviewToken);
      if(approved?.data) session.data=restoreThreeAddressOfficeSelection(session,approved.data,'reaction');
      console.log(`[V180 REVIEW CONSENT] reaction auto-approved token=${String(session.reviewToken).slice(0,10)} birthUnion=${session.data?.birthPlace?.union||''} birthWard=${session.data?.birthPlace?.ward||''}`);
    }catch(error){
      await send(jid,'Reaction সম্মতি নেওয়া যায়নি: '+error.message).catch(()=>{});
      return true;
    }
  }
  session.reviewApproved=true;
  sessions.set(jid,session);persistState();
  await send(jid,'✅ আবেদন শুরু হচ্ছে…').catch(()=>{});
  await beginReviewDocuments(jid,session);
  return true;
}

async function beginReviewDocuments(jid,session){
  if(session.state!=='review-await-reaction')return;
  if(session.preReviewDocuments&&session.preparedDocuments?.length){
    session.reviewApproved=true;session.state='address';sessions.set(jid,session);persistState();
    await startReviewedApplication(jid,session);
    return;
  }
  session.reviewApproved=true;session.state='collecting-documents';session.collageEligible=true;sessions.set(jid,session);persistState();
  const year=birthYearFromData(session.data);
  if(year>=2000&&!session.generatedDocumentPath&&!session.suppressCertificate){
    const generated=await sendYearCertificate(jid,session.data);
    if(generated)session.generatedDocumentPath=cacheDocument(generated,year>=2018?'vaccine-card':'certificate');
    sessions.set(jid,session);persistState();
  } else if(session.suppressCertificate){
    console.log('[V153 CERTIFICATE] generation skipped by // command');
  }
  await send(jid,'📎 ডকু (৬টি)');
}

// Poll approved edits without sharing the Bot's private state or credentials in the URL.
let reviewPollBusy=false;
setInterval(async()=>{
 if(reviewPollBusy)return;reviewPollBusy=true;
 try{
  for(const [jid,session] of sessions){
   if(session.state!=='review-await-reaction'||!session.reviewToken)continue;
   try{
    const review=await reactApplication.getReview(session.reviewToken);
    if(review.status!=='approved'||session.state!=='review-await-reaction')continue;
    const data=review.data;
    if(!data?.person||!data?.birthPlace||!data?.permanentAddress||!data?.presentAddress)throw new Error('React থেকে সম্পূর্ণ JSON পাওয়া যায়নি');
    session.data=restoreThreeAddressOfficeSelection(session,data,'review-consent');
    session.reviewApproved=true;
    sessions.set(jid,session);persistState();
    console.log(`[V218 REVIEW APPROVED] jid=${jid} token=${String(session.reviewToken).slice(0,10)} mode=${session.reviewCommand?.mode||'plain'}`);
    await send(jid,'✅ সংশোধিত আবেদন শুরু হচ্ছে।');
    await beginReviewDocuments(jid,session);
   }catch(error){
      const msg=String(error?.message||error||'');
      console.warn('React review status:',msg);
      if(/মেয়াদ শেষ|লিংক ভুল|not found|404|expired|invalid review/i.test(msg)){
        // Terminal review token: stop the 5-second polling loop for this stale token.
        // Keep the rest of the session data intact; a new review can create a new token.
        if(session.reviewToken){
          console.log('🧹 EXPIRED REACT REVIEW TOKEN CLEARED →', String(session.reviewToken).slice(0,10)+'…');
          delete session.reviewToken;
          delete session.reviewUrl;
          sessions.set(jid,session);
          persistState();
        }
      }
   }
  }
 }finally{reviewPollBusy=false;}
},5000);

function connectedProfile(profileId) {
  return [...extensionSockets].find(ws => ws.readyState === WebSocket.OPEN && extensionProfiles.get(ws) === profileId);
}

function connectedProfileIds() {
  const now=Date.now();
  const ids=new Set([...extensionSockets]
    .filter(ws=>ws.readyState===WebSocket.OPEN)
    .map(ws=>extensionProfiles.get(ws)).filter(Boolean));
  for(const [id,lastSeen] of httpProfileLastSeen){
    if(now-lastSeen<=HTTP_PROFILE_TTL_MS) ids.add(id);
    else httpProfileLastSeen.delete(id);
  }
  return [...ids].sort();
}
function occupiedProfileIds() {
  // Treat every non-terminal session carrying a profileId as a lease. Older
  // persisted sessions may predate profileLeaseActive; ignoring them after a
  // restart could let a second application reuse the same Chrome profile.
  return new Set([...applicationSessions.values()]
    .filter(item=>!!item?.profileId && !['cancelled','completed'].includes(String(item.state||'')))
    .map(item=>String(item.profileId)).filter(Boolean));
}
function profileOwner(id) {
  return [...userProfileAssignments].find(([,assigned])=>assigned===id)?.[0]||'';
}
function availableApplicationProfile(jid) {
  // Keep a user's preferred profile when it is free. If that profile is
  // already running another application, lease a different unowned/free
  // profile for this application instead of reusing the busy Chrome session.
  const ids=connectedProfileIds(), occupied=occupiedProfileIds();
  const assigned=jid ? (userProfileAssignments.get(jid)||'') : '';
  if(assigned){
    if(ids.includes(assigned) && !occupied.has(assigned)) return assigned;
    if(!ids.includes(assigned)) return '';
    return ids.find(id=>id!==assigned && !profileOwner(id) && !occupied.has(id)) || '';
  }
  // Unassigned users may use only an unowned, free profile.
  return ids.find(id=>!profileOwner(id)&&!occupied.has(id)) || '';
}
function bnNumber(n){return String(n).replace(/\d/g,d=>'০১২৩৪৫৬৭৮৯'[Number(d)]);}
function normalizeProfileEmail(value){
  const email=String(value||'').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?email:'';
}
function registerProfileIdentity(id,email=''){
  if(!/^[a-f0-9-]{36}$/i.test(String(id||''))) return;
  const e=normalizeProfileEmail(email);
  if(e){ profileEmails.set(id,e); profileDisplayNames.set(id, FIXED_PROFILE_EMAILS.includes(e)?e:e); }
  else ensureAutomaticProfileName(id);
  persistState();
}
function ensureAutomaticProfileName(id){
  const email=normalizeProfileEmail(profileEmails.get(id));
  if(email) return email;
  const existing=String(profileDisplayNames.get(id)||'').trim();
  // Old technical/Rayhan labels are migrated to Guest labels unless an e-mail is known.
  if(existing && !/^Chrome profile(?:\s*\(|$)/iu.test(existing) && !/^রায়হান\s*[০-৯\d]+$/u.test(existing)) return existing;
  const used=new Set([...profileDisplayNames.entries()].filter(([pid])=>pid!==id).map(([,v])=>String(v).toLowerCase()));
  let i=1,label=''; do{label=`Guest ${i++}`;}while(used.has(label.toLowerCase()));
  profileDisplayNames.set(id,label); persistState(); return label;
}
function profileDisplay(id){return normalizeProfileEmail(profileEmails.get(id))||profileDisplayNames.get(id)||ensureAutomaticProfileName(id);}
// Upgrade names saved by older builds without changing UUID/user bindings.
for(const id of new Set([...profileDisplayNames.keys(),...profileEmails.keys(),...userProfileAssignments.values()])){
  if(/^[a-f0-9-]{36}$/i.test(String(id||''))) ensureAutomaticProfileName(id);
}
function releaseProfileState(profileId){
  const id=String(profileId||'').trim();
  if(!id)return {applications:0,assignments:0};
  let applications=0,assignments=0;
  for(const [key,item] of applicationSessions){
    if(String(item?.profileId||'')!==id)continue;
    if(item.profileLeaseActive===true || !['cancelled','completed'].includes(String(item.state||''))){
      item.profileLeaseActive=false;
      item.state='cancelled';
      item.cancelReason='profile-manual-release';
      item.cancelledAt=Date.now();
      applicationSessions.set(key,item);
      applications++;
    }
    for(const [owner,active] of activeDocuments){if(active?.sessionKey===key)activeDocuments.delete(owner);}
    for(const [owner,active] of activeOtpSessions){if(active?.sessionKey===key)activeOtpSessions.delete(owner);}
  }
  for(const [owner,assigned] of [...userProfileAssignments]){
    if(String(assigned||'')===id){userProfileAssignments.delete(owner);assignments++;}
  }
  for(const [owner,st] of sessions){
    if(String(st?.profileId||'')!==id)continue;
    st.profileLeaseActive=false;st.profileId='';
    if(!['idle','completed','cancelled'].includes(String(st.state||'')))st.state='cancelled';
    sessions.set(owner,st);
  }
  persistState();
  return {applications,assignments};
}
async function handleProfileCommand(jid,command){
  const ids=connectedProfileIds(),occupied=occupiedProfileIds();
  const current=userProfileAssignments.get(jid)||'';
  const arg=String(command||'').trim();
  if(/^(?:বাদ|মুছুন|remove|off)$/i.test(arg)){
    const candidates=[...new Set([
      ...ids,
      ...[...userProfileAssignments.values()],
      ...[...applicationSessions.values()].filter(x=>x?.profileLeaseActive===true||!['cancelled','completed'].includes(String(x?.state||''))).map(x=>x?.profileId).filter(Boolean)
    ])].filter(Boolean);
    if(!candidates.length){await send(jid,'বাদ দেওয়ার মতো কোনো Profile lock/assignment নেই।');return;}
    const st=sessions.get(jid)||{state:'idle'};
    st.state='profile-release-choice';st.profileReleaseChoices=candidates;st.profileReleaseRequestedAt=Date.now();
    sessions.set(jid,st);persistState();
    const lines=candidates.map((id,i)=>{
      const owner=profileOwner(id);
      const busy=occupiedProfileIds().has(id);
      const status=busy?'আবেদন চলছে':owner?(owner===jid?'আপনার জন্য সেট':'অন্য user-এর জন্য সেট'):'lock/assignment আছে';
      return `${i+1}. ${profileDisplay(id)} — ${status}`;
    }).join('\n');
    await send(jid,`🧹 কোন Profile-এর lock/আবেদন বাতিল করবেন?\n\n${lines}\n\nবাদ দিতে শুধু নম্বর লিখুন (যেমন 1)।\nসবগুলো ছাড়তে: সব\nবাতিল করতে: cancel`);return;
  }
  if(!ids.length){await send(jid,'এই মুহূর্তে কোনো live Extension Bridge connection নেই। যে Chrome profile-এ আবেদন চালাবেন, সেই profile-এর Extension Reload করুন।');return;}
  const listing=()=>ids.map((id,i)=>`${i+1}. ${profileDisplay(id)} — ${profileOwner(id)?profileOwner(id)===jid?'আপনার জন্য সেট':'অন্য user-এর জন্য সেট':occupied.has(id)?'আবেদন চলছে':'খালি'}`).join('\n');
  if(!arg){
    const st=sessions.get(jid)||{state:'idle'}; if(st.state!=='profile-await-new-reaction')st.state='profile-choice'; sessions.set(jid,st); persistState();
    await send(jid,(current?`আপনার profile: ${profileDisplay(current)}। ${ids.includes(current)?'সংযুক্ত আছে।':'এখন সংযুক্ত নেই।'}\n\n`:'')+`${listing()}\nপরিবর্তন করতে শুধু নম্বর লিখুন (যেমন 3)। খুলে দিতে: /প্রোফাইল বাদ।`);return;
  }
  let selected='',label='';
  {
    const match=arg.match(/^(\d+)(?:\s+(.{1,32}))?$/u);
    if(match){selected=ids[Number(match[1])-1]||'';label=(match[2]||'').trim();}
    else selected=ids.find(id=>profileDisplay(id).toLocaleLowerCase()===arg.toLocaleLowerCase())||'';
  }
  if(!selected){await send(jid,`একটি খালি profile বেছে নিন: /প্রোফাইল 1 অথবা নামসহ /প্রোফাইল 1 A\n${listing()}`);return;}
  if(profileOwner(selected)&&profileOwner(selected)!==jid){await send(jid,'এই profile অন্য user-এর জন্য সেট করা আছে। অন্য নম্বর বাছুন।');return;}
  if(occupied.has(selected)&&current!==selected){await send(jid,'এই profile-এ আবেদন চলমান। খালি profile বাছুন।');return;}
  if(current&&current!==selected&&[...applicationSessions.values()].some(item=>item.jid===jid&&item.profileId===current&&!['cancelled','completed'].includes(item.state))){
    await send(jid,'আপনার বর্তমান আবেদন চলমান। সেটি শেষ হওয়ার পরে profile বদলান।');return;
  }
  if(label){
    if([...label].length>32||/[^\p{L}\p{N} _.-]/u.test(label)){await send(jid,'Profile নাম ১–৩২ অক্ষরের সাধারণ নাম দিন।');return;}
    if(ids.some(id=>id!==selected&&profileDisplayNames.get(id)?.toLocaleLowerCase()===label.toLocaleLowerCase())){await send(jid,'এই নামে অন্য profile আছে। আলাদা নাম দিন।');return;}
    profileDisplayNames.set(selected,label);
  }
  userProfileAssignments.set(jid,selected);
  const st=sessions.get(jid); if(st?.state==='profile-choice'){st.state='idle';sessions.set(jid,st);}
  persistState();
  await send(jid,`আপনার জন্য ${profileDisplay(selected)} স্থায়ীভাবে সেট হয়েছে। পরের /আবেদন এই Chrome profile-এ চলবে।`);
}

function requestExtension(target, action, data = {}, timeout = 60000) {
  const session=data.sessionKey&&applicationSessions.get(data.sessionKey);
  const profileId=session?.profileId || data.json?.__botProfileId || (!data.sessionKey ? availableApplicationProfile('') : '') || '';
  const command = {id:`${Date.now()}-${Math.random().toString(36).slice(2)}`,target,action,data,createdAt:Date.now(),profileId};
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      extensionRequests.delete(command.id);
      const anyIndex=anyExtensionQueue.findIndex(item=>item.id===command.id);
      if(anyIndex>=0) anyExtensionQueue.splice(anyIndex,1);
      reject(new Error(action === 'SEND_OTP'
        ? 'OTP request-এর উত্তর আসেনি; SMS পেয়েছেন কি না দেখুন। নিশ্চিত না হয়ে আবার পাঠাবেন না।'
        : `Extension ${action} response timeout`));
    }, timeout);
    extensionRequests.set(command.id, {resolve,reject,timer,client:null,action,profileId});
    // Prefer live WebSocket when available; otherwise keep the command for
    // this profile's HTTP poll. This survives MV3 service-worker sleep/restart.
    const client=profileId ? connectedProfile(profileId) : null;
    if(client){
      extensionRequests.get(command.id).client=client;
      client.send(JSON.stringify({command}));
    } else if(profileId) {
      const q=httpProfileQueues.get(profileId)||[];
      q.push(command); httpProfileQueues.set(profileId,q);
    } else {
      if(action==='START_APPLICATION' || data.sessionKey){
        clearTimeout(timer); extensionRequests.delete(command.id);
        reject(new Error('এই application-এর জন্য নির্দিষ্ট খালি Extension profile পাওয়া যায়নি'));
        return;
      }
      anyExtensionQueue.push(command);
      console.log(`[BDRIS WAITING EXTENSION] ${action} queued; first live Extension will claim it`);
    }
  });
}

function json(req, res) {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    try { req.body = body ? JSON.parse(body) : {}; } catch { req.body = {}; }
    res.setHeader('Content-Type', 'application/json');
    route(req, res);
  });
}

function otpControlHtml() {
  return `<!doctype html>
<html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BDRIS OTP Box</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef4f8;font-family:system-ui,"Noto Sans Bengali",sans-serif;color:#17324d}.wrap{max-width:520px;margin:60px auto;padding:16px}.card{background:#fff;border-radius:18px;box-shadow:0 12px 40px #17324d25;padding:28px}h1{margin:0 0 7px;font-size:28px}.sub{color:#64748b;margin-bottom:20px}.current,.box{padding:15px;border-radius:10px;margin-bottom:14px;line-height:1.6}.current{background:#e0f2fe;font-weight:700}.box{background:#f8fafc;border:2px solid #cbd5e1}.value{font-size:23px;font-weight:800;letter-spacing:2px;color:#0f172a}.status{min-height:48px;margin-top:16px;padding:12px;border-radius:9px;background:#f1f5f9;white-space:pre-wrap}.ok{background:#dcfce7;color:#166534}.bad{background:#fee2e2;color:#991b1b}.meta{font-size:13px;color:#64748b;margin-top:14px}@media(max-width:560px){.wrap{margin:15px auto}.card{padding:20px}}
</style></head><body><div class="wrap"><div class="card">
<h1>Bot OTP Box</h1><div class="sub">এখানে কিছু লিখতে বা চাপতে হবে না। Bot WhatsApp থেকে তথ্য নিয়ে নিজে রাখবে।</div>
<div id="current" class="current">চলমান আবেদন খোঁজা হচ্ছে…</div>
<div class="box">মোবাইল নম্বর<div id="phone" class="value">—</div></div>
<div class="box">User-এর OTP<div id="otp" class="value">—</div></div>
<div id="status" class="status">অপেক্ষা করুন…</div>
<div class="meta">এই page শুধু mobile/OTP গ্রহণের box। প্রস্তুত BDRIS OTP Keeper প্রতি ৩০ মিনিটে মূল final page থেকে পুনরায় তৈরি হবে।</div></div></div>
<script>
const $=id=>document.getElementById(id), status=(text,ok)=>{const n=$('status');n.textContent=text;n.className='status '+(ok===true?'ok':ok===false?'bad':'')};
async function loadCurrent(){try{const r=await fetch('/api/otp/current');const j=await r.json();if(!j.session){$('current').textContent='এখন OTP-এর কাজ চলছে না।';$('phone').textContent='—';$('otp').textContent='—';status('দুইটি Document upload শেষ হলে Bot এই box ব্যবহার করবে।');return}const s=j.session;$('current').textContent='আবেদন '+s.shortId+' — '+(s.name||'নাম পাওয়া যায়নি');$('phone').textContent=s.phone||'User-এর মোবাইল নম্বরের অপেক্ষায়';$('otp').textContent=s.receivedOtp||'User-এর OTP-এর অপেক্ষায়';if(s.state==='submitting-otp')status('OTP পাওয়া গেছে। Bot আগের BDRIS last page-এ Submit করছে…',true);else if(s.state==='awaiting-otp')status('OTP পাঠানো হয়েছে। Bot WhatsApp-এ User-এর OTP-এর অপেক্ষায় আছে।');else status('Bot WhatsApp-এ User-এর মোবাইল নম্বরের অপেক্ষায় আছে।')}catch(e){status('Bot-এর সঙ্গে সংযোগ হয়নি: '+e.message,false)}}
loadCurrent();setInterval(loadCurrent,3000);setTimeout(()=>location.reload(),20*60*1000);
</script></body></html>`;
}

function otpSessionSummary(session) {
  const person=session?.data?.person||{};
  const name=person.nameBn||person.nameEn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ');
  return {sessionKey:session.sessionKey,shortId:session.shortId||'',name:name||'',birthDate:person.birthDate||'',state:session.state||'',phone:session.phone||'',receivedOtp:session.receivedOtp||'',otpExpiresAt:session.otpExpiresAt||0};
}

function waitingOtpSessions() {
  return [...applicationSessions.values()]
    .filter(session=>['awaiting-phone','awaiting-otp','submitting-otp'].includes(session.state))
    .sort((a,b)=>(a.otpReadyAt||0)-(b.otpReadyAt||0));
}

function applicationMappingRows(){
  return [...applicationSessions.values()].map(session=>{
    const person=session?.data?.person||{};
    const id=String(session?.shortId||session?.applicationNumber||session?.sessionKey||'');
    return {id,brn:String(person.brn||session?.data?.brn||''),dob:String(person.birthDate||''),customer:String(session?.jid||session?.phone||''),state:String(session?.state||''),createdAt:Number(session?.createdAt||session?.commandStartedAt||0)};
  }).filter(row=>row.id||row.dob||row.brn).sort((a,b)=>b.createdAt-a.createdAt);
}

function pendingFormatsHtml(){return `<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Format Control</title><style>
:root{font-family:system-ui,"Noto Sans Bengali",sans-serif;color:#172033;background:#f3f6fb}body{margin:18px}h1{font-size:22px;margin:0 0 6px}.muted{color:#64748b;font-size:12px}.grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin:16px 0}.stat,.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:13px}.stat strong{display:block;font-size:26px}.bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.bar input,.bar select,.bar button{padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;background:#fff}.bar input{min-width:220px;flex:1}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #e5e7eb;white-space:nowrap}th{background:#f1f5f9;position:sticky;top:0}.wrap{overflow:auto;max-height:70vh}.pill{display:inline-block;padding:3px 8px;border-radius:99px;background:#eef2ff}.ok{background:#dcfce7}.warn{background:#fef3c7}.bad{background:#fee2e2}.actions{display:flex;gap:5px}.actions button{padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;background:white;cursor:pointer}.actions .reject{color:#9a3412}.actions .delete{color:#b91c1c}@media(max-width:800px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}body{margin:10px}}
</style><h1>📋 Format Control List</h1><p class="muted">শুধু Strong Regex-এ Match করা Format এখানে Serial পাবে। Completed, Pending ও Rejected আলাদা থাকবে। Reject/Delete করলে সংশ্লিষ্ট Application Mapping মুছে যাবে না।</p><div class="grid"><div class="stat"><strong id="total">0</strong><span>মোট Format</span></div><div class="stat"><strong id="pending">0</strong><span>Pending</span></div><div class="stat"><strong id="success">0</strong><span>Completed</span></div><div class="stat"><strong id="rejected">0</strong><span>Rejected</span></div><div class="stat"><strong id="failed">0</strong><span>Failed</span></div><div class="stat"><strong id="customers">0</strong><span>Unique Customers</span></div></div><div class="card"><div class="bar"><input id="q" placeholder="WhatsApp / DOB / নাম / Application ID খুঁজুন"><select id="filter"><option value="all">সব Format</option><option value="pending">শুধু Pending</option><option value="completed">Completed</option><option value="rejected">Rejected</option><option value="failed">Failed</option><option value="cancelled">Cancelled</option></select><button onclick="loadRows()">Refresh</button><span id="count" class="muted"></span></div><div class="wrap"><table><thead><tr><th>Serial</th><th>Format আসার সময়</th><th>WhatsApp নম্বর</th><th>Customer Format Count</th><th>নাম</th><th>DOB</th><th>Office</th><th>Application ID</th><th>Status</th><th>Details</th><th>Action</th></tr></thead><tbody id="rows"></tbody></table></div></div><script>
let all=[];const $=id=>document.getElementById(id);function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}function statusLabel(v){return ({received:'Format গ্রহণ',parsing:'Regex/Parse হচ্ছে','in-progress':'আবেদন প্রস্তুতি',processing:'প্রসেসিং','waiting-otp':'OTP অপেক্ষা',completed:'Completed',cancelled:'Cancelled',rejected:'Rejected',failed:'Failed'}[v]||v||'অজানা')}function render(){const customerCounts={};all.forEach(x=>{const k=String(x.customerJid||x.customerNumber||'unknown');customerCounts[k]=(customerCounts[k]||0)+1});const q=$('q').value.toLowerCase(),f=$('filter').value;let rows=all.filter(x=>JSON.stringify(x).toLowerCase().includes(q));if(f==='pending')rows=rows.filter(x=>x.pending);else if(f!=='all')rows=rows.filter(x=>x.status===f);$('count').textContent='দেখানো '+rows.length+'টি';$('rows').innerHTML=rows.map(x=>{const cls=x.status==='completed'?'ok':x.status==='rejected'||x.status==='cancelled'||x.status==='failed'?'bad':'warn';const reject=x.status!=='completed'&&x.status!=='rejected';return '<tr><td>#'+esc(x.serial)+'</td><td>'+esc(x.receivedAt?new Date(x.receivedAt).toLocaleString('bn-BD'):'-')+'</td><td>'+esc(x.customerNumber||x.customerJid||'-')+'</td><td>'+esc(customerCounts[String(x.customerJid||x.customerNumber||'unknown')]||1)+'</td><td>'+esc(x.name||'-')+'</td><td>'+esc(x.dob||'-')+'</td><td>'+esc(x.officeName||x.officeId||'-')+'</td><td>'+esc(x.applicationNumber||x.sessionKey||'-')+'</td><td><span class="pill '+cls+'">'+esc(statusLabel(x.status))+'</span></td><td><button onclick="details(\''+esc(x.id)+'\')">View</button></td><td><div class="actions">'+(reject?'<button class="reject" onclick="act(\''+esc(x.id)+'\',\'reject\')">Reject</button>':'')+'<button class="delete" onclick="act(\''+esc(x.id)+'\',\'delete\')">Delete</button></div></td></tr>'}).join('')||'<tr><td colspan="11">কোনো Format পাওয়া যায়নি</td></tr>'}async function loadRows(){try{const r=await fetch('/api/pending-formats',{cache:'no-store'}),j=await r.json();if(!r.ok)throw Error(j.error||'লোড হয়নি');all=j.rows||[];$('total').textContent=all.length;$('pending').textContent=all.filter(x=>x.pending).length;$('success').textContent=all.filter(x=>x.status==='completed').length;$('rejected').textContent=all.filter(x=>x.status==='rejected').length;$('failed').textContent=all.filter(x=>['failed','cancelled'].includes(x.status)).length;$('customers').textContent=new Set(all.map(x=>String(x.customerJid||x.customerNumber||'')).filter(Boolean)).size;render()}catch(e){$('rows').innerHTML='<tr><td colspan="11">লোড হয়নি: '+esc(e.message)+'</td></tr>'}}function details(id){const x=all.find(v=>v.id===id);if(!x)return;alert('Serial: '+x.serial+'\nRecognition: '+(x.recognition||'-')+'\nRegex: '+(x.recognitionReason||'-')+'\nDOB: '+(x.dob||'-')+'\nOriginal WhatsApp Format:\n'+(x.originalText||'(not stored)'));}async function act(id,action){const label=action==='reject'?'এই Pending Format Reject':'এই Format Record Delete';if(!confirm(label+' করবেন?'))return;try{const r=await fetch('/api/pending-formats/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,action})});const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'Action failed');await loadRows()}catch(e){alert(e.message)}}$('q').addEventListener('input',render);$('filter').addEventListener('change',render);loadRows();setInterval(loadRows,5000);
</script></html>`}

function applicationMappingsHtml(){return `<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DOB / ID Mapping</title><style>body{font-family:system-ui,sans-serif;margin:18px;background:#f5f7fb;color:#172033}h1{font-size:22px}.card{background:white;padding:14px;border-radius:12px;box-shadow:0 2px 12px #0001}button,input{padding:9px;border:1px solid #ccd4df;border-radius:7px}input{width:min(340px,90%)}.bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #e5e7eb;overflow-wrap:anywhere}th{background:#f1f5f9;position:sticky;top:0}.wrap{overflow:auto;max-height:75vh}.muted{color:#64748b;font-size:12px}</style><h1>📚 DOB / ID Mapping List</h1><p><a href="/pending-formats">📋 Pending Format Queue</a></p><p class="muted">লোকাল বট ডাটাবেসের আবেদন, DOB, BRN/ID, Customer ID এবং state।</p><div class="card"><div class="bar"><input id="q" placeholder="ID / DOB / customer খুঁজুন"><button onclick="loadRows()">Refresh</button><span id="count"></span></div><div class="wrap"><table><thead><tr><th>আবেদন/Session ID</th><th>BRN/ID</th><th>DOB</th><th>Customer WhatsApp ID</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table></div></div><script>let all=[];function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}async function loadRows(){try{const r=await fetch('/api/application-mappings',{cache:'no-store'});const j=await r.json();all=j.rows||[];render()}catch(e){document.getElementById('rows').innerHTML='<tr><td colspan="5">লোড হয়নি: '+esc(e.message)+'</td></tr>'}}function render(){const q=document.getElementById('q').value.toLowerCase();const rows=all.filter(x=>JSON.stringify(x).toLowerCase().includes(q));document.getElementById('count').textContent='মোট '+rows.length+'টি';document.getElementById('rows').innerHTML=rows.map(x=>'<tr><td>'+esc(x.id)+'</td><td>'+esc(x.brn||'-')+'</td><td>'+esc(x.dob||'-')+'</td><td>'+esc(x.customer||'-')+'</td><td>'+esc(x.state||'-')+'</td></tr>').join('')||'<tr><td colspan="5">কোনো রেকর্ড নেই</td></tr>'}document.getElementById('q').addEventListener('input',render);loadRows();setInterval(loadRows,15000)</script></html>`}

async function route(req, res) {
  if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ ok: true, name: 'new-extension-bridge-bot' }));
  if (req.method === 'GET' && req.url === '/otp') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(otpControlHtml());
  }
  if (req.method === 'GET' && req.url === '/pending-formats') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(pendingFormatsHtml());
  }
  if (req.method === 'GET' && req.url === '/api/pending-formats') {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const rows=pendingFormatIntakeRows();
    return res.end(JSON.stringify({ok:true,rows,summary:{total:rows.length,pending:rows.filter(x=>x.pending).length,completed:rows.filter(x=>x.status==='completed').length,rejected:rows.filter(x=>x.status==='rejected').length,failed:rows.filter(x=>['failed','cancelled'].includes(x.status)).length}}));
  }
  if (req.method === 'POST' && req.url === '/api/pending-formats/action') {
    const id=String(req.body?.id||''); const action=String(req.body?.action||'');
    const row=formatIntakeRecords.get(id);
    if(!row){res.statusCode=404;return res.end(JSON.stringify({ok:false,error:'Format record পাওয়া যায়নি'}));}
    if(action==='reject'){
      if(row.status==='completed'){res.statusCode=409;return res.end(JSON.stringify({ok:false,error:'Completed application Reject করা যাবে না'}));}
      row.status='rejected';row.rejectedAt=Date.now();row.lastUpdatedAt=Date.now();
      formatIntakeRecords.set(id,row);persistState();
      return res.end(JSON.stringify({ok:true,row}));
    }
    if(action==='delete'){
      formatIntakeRecords.delete(id);formatIntakeDeletedIds.add(id);persistState();
      return res.end(JSON.stringify({ok:true,deleted:true,id}));
    }
    res.statusCode=400;return res.end(JSON.stringify({ok:false,error:'Unknown action'}));
  }
  if (req.method === 'GET' && req.url === '/application-mappings') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(applicationMappingsHtml());
  }
  if (req.method === 'GET' && req.url === '/api/application-mappings') {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    return res.end(JSON.stringify({ok:true,rows:applicationMappingRows()}));
  }
  if (req.method === 'GET' && req.url === '/api/otp/current') {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const waiting=waitingOtpSessions();
    return res.end(JSON.stringify({ok:true,session:waiting[0]?otpSessionSummary(waiting[0]):null,waitingCount:waiting.length}));
  }
  if (req.method === 'GET' && req.url.startsWith('/next-command')) {
    const u=new URL(req.url,`http://${HOST}:${PORT}`);
    const profileId=String(u.searchParams.get('profileId')||'');
    const profileEmail=normalizeProfileEmail(u.searchParams.get('profileEmail')||'');
    if(!/^[a-f0-9-]{36}$/i.test(profileId)) return res.end(JSON.stringify({ok:false,error:'profileId required'}));
    const wasActive=httpProfileLastSeen.has(profileId) && Date.now()-(httpProfileLastSeen.get(profileId)||0)<=HTTP_PROFILE_TTL_MS;
    httpProfileLastSeen.set(profileId,Date.now());
    registerProfileIdentity(profileId,profileEmail);
    if(!wasActive) console.log(`[HTTP PROFILE FOUND] ${profileId.slice(0,8)} | Active profiles: ${connectedProfileIds().length}`);
    const q=httpProfileQueues.get(profileId)||[];
    let cmd=q.shift()||null;
    if(q.length) httpProfileQueues.set(profileId,q); else httpProfileQueues.delete(profileId);
    if(!cmd && anyExtensionQueue.length){
      cmd=anyExtensionQueue.shift();
      cmd.profileId=profileId;
      const pending=extensionRequests.get(cmd.id);
      if(pending) pending.profileId=profileId;
      const app=cmd.data?.sessionKey && applicationSessions.get(cmd.data.sessionKey);
      if(app){
        app.profileId=profileId; app.profileLeaseActive=true;
        if(app.data) app.data.__botProfileId=profileId;
        applicationSessions.set(app.sessionKey,app);
        sessions.set(app.jid,app); persistState();
      }
      console.log(`[BDRIS EXTENSION CLAIMED] ${profileId.slice(0,8)} claimed ${cmd.action} ${cmd.data?.sessionKey||''}`);
    }
    return res.end(JSON.stringify({ ok: true, command: cmd, profileId }));
  }
  if(req.method==='POST'&&req.url==='/stage-error'){
    const profileId=String(req.body?.profileId||'');
    const sessionKey=String(req.body?.sessionKey||'');
    const application=applicationSessions.get(sessionKey);
    if(!application||!profileId||application.profileId!==profileId||['completed','cancelled'].includes(application.state))return res.end(JSON.stringify({ok:false,error:'session/profile mismatch'}));
    handleBdrisStageEvent(application,req.body);
    return res.end(JSON.stringify({ok:true}));
  }
  if (req.method === 'POST' && req.url === '/command-result') {
    const profileId=String(req.body?.profileId||'');
    if(/^[a-f0-9-]{36}$/i.test(profileId)) httpProfileLastSeen.set(profileId,Date.now());
    const id=String(req.body?.id||'');
    const pending=extensionRequests.get(id);
    if(!pending) return res.end(JSON.stringify({ok:true,ignored:true}));
    if(pending.profileId && profileId!==pending.profileId) return res.end(JSON.stringify({ok:false,error:'profile mismatch'}));
    clearTimeout(pending.timer); extensionRequests.delete(id);
    if(req.body?.ok) pending.resolve(req.body?.result||{});
    else pending.reject(new Error(req.body?.error||'Extension command ব্যর্থ'));
    return res.end(JSON.stringify({ok:true}));
  }
  if (req.method === 'POST' && req.url === '/tab-bound') {
    const sessionKey = req.body?.sessionKey;
    const session = sessionKey && applicationSessions.get(sessionKey);
    if (!session) return res.end(JSON.stringify({ok:false,error:'Application session পাওয়া যায়নি'}));
    if (session.state === 'cancelled') return res.end(JSON.stringify({ok:false,error:'Application বাতিল হয়েছে'}));
    try {
      session.targetId = await bindMarkedTab(sessionKey);
      applicationSessions.set(sessionKey, session);
      persistState();
      return res.end(JSON.stringify({ok:true,targetBound:true}));
    } catch (error) {
      return res.end(JSON.stringify({ok:false,error:error.message}));
    }
  }
  if (req.method === 'POST' && req.url === '/document-request') {
    const jid = req.body?.jid;
    const sessionKey = req.body?.sessionKey;
    const targetId = req.body?.targetId;
    const session = sessionKey && applicationSessions.get(sessionKey);
    if (jid && session && jid === session.jid && session.state !== 'cancelled' && (!session.reviewCommand || session.reviewApproved)) {
      if (targetId) session.targetId = targetId;
      delete session.lastStageError;
      const queue = readyQueues.get(jid) || [];
      const alreadyActive = activeDocuments.get(jid)?.sessionKey === sessionKey;
      if (!alreadyActive && !queue.includes(sessionKey) && session.state !== 'uploaded') queue.push(sessionKey);
      readyQueues.set(jid, queue);
      persistState();
      activateNextDocumentSession(jid).catch(console.error);
      if (alreadyActive) {
        if(Array.isArray(session.preparedDocuments)&&session.preparedDocuments.length===2){
          if(!session.preparedUploadStarted&&!uploadLocks.get(jid)) uploadPreparedDocuments(session,jid).catch(async error=>{
            await send(jid, session.lastStageError?.detail && Date.now()-session.lastStageError.at<120000 ? `BDRIS ${session.lastStageError.stage} ধাপে থেমেছে: ${session.lastStageError.detail}` : 'Document upload ব্যর্থ: '+error.message);
          });
        }else{
          const nextNo = (session.doc || 0) + 1;
          send(jid, `আবেদন ${session.shortId}: Document page ready। ${nextNo === 1 ? 'পিতা/মাতা' : 'চিকিৎসা'} Document পাঠান।`);
        }
      }
    }
    return res.end(JSON.stringify({ ok: !!session && jid === session?.jid && session.state !== 'cancelled' && (!session.reviewCommand || session.reviewApproved) }));
  }
  res.statusCode = 404; res.end(JSON.stringify({ ok: false, error: 'Not found' }));
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST') return json(req, res);
  route(req, res);
});
server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} অন্য program ব্যবহার করছে। সেটি বন্ধ করে Bot আবার চালান।`);
    process.exitCode = 1;
  }
  else console.error('Bridge server error:', error);
});
server.listen(PORT, HOST, () => {
  const otpUrl=`http://${HOST}:${PORT}/otp`;
  console.log(`Extension bridge: http://${HOST}:${PORT}`);
  console.log(`OTP Control Page: ${otpUrl}`);
  console.log(`DOB/ID Mapping Control Page: http://${HOST}:${PORT}/application-mappings`);
  console.log(`Pending Format Queue: http://${HOST}:${PORT}/pending-formats`);
  if(process.platform==='win32'){
    try { const child=spawn('cmd.exe',['/c','start','',otpUrl],{detached:true,stdio:'ignore'});child.unref(); } catch(_) {}
  }
});

const wss = new WebSocketServer({server, path:'/extension'});
wss.on('connection', ws => {
  extensionSockets.add(ws);
  // V91: a live Bridge socket IS an application profile. Do not wait for
  // HELLO/profile assignment before the Bot can use this Extension. HELLO,
  // when received, simply replaces this temporary server-side identity with
  // the Extension's persistent identity.
  const socketProfileId=crypto.randomUUID();
  extensionProfiles.set(ws,socketProfileId);
  console.log(`[BDRIS ACTIVE EXTENSION] connected ${socketProfileId.slice(0,8)} | active=${connectedProfileIds().length}`);
  ws.on('close', () => {
    extensionSockets.delete(ws);
    extensionProfiles.delete(ws);
    for(const [id,pending] of extensionRequests){
      if(pending.client!==ws)continue;
      clearTimeout(pending.timer);
      extensionRequests.delete(id);
      pending.reject(new Error(pending.action==='SEND_OTP'
        ? 'OTP request চলার সময় Extension সংযোগ বন্ধ হয়েছে; SMS পেয়েছেন কি না দেখুন। নিশ্চিত না হয়ে আবার পাঠাবেন না।'
        : `Extension ${pending.action} চলার সময় সংযোগ বন্ধ হয়েছে`));
    }
  });
  ws.on('error', () => {extensionSockets.delete(ws);extensionProfiles.delete(ws);});
  ws.on('message', raw => {
    try {
      const message = JSON.parse(String(raw));
      if(message?.type==='HELLO'){
        const profileId=String(message.profileId||'');
        const profileEmail=normalizeProfileEmail(message.profileEmail||'');
        if(!/^[a-f0-9-]{36}$/i.test(profileId))return;
        const duplicate=[...extensionSockets].find(other=>other!==ws && other.readyState===WebSocket.OPEN && extensionProfiles.get(other)===profileId);
        if(duplicate){
          console.warn(`[BDRIS PROFILE] duplicate identity ${profileId.slice(0,8)}; requesting new ID from this Extension`);
          ws.send(JSON.stringify({type:'PROFILE_ID_CONFLICT'}));
          return;
        }
        const previousId=extensionProfiles.get(ws)||'';
        extensionProfiles.set(ws,profileId);
        registerProfileIdentity(profileId,profileEmail);
        httpProfileLastSeen.set(profileId,Date.now());
        // If an application was leased during the tiny window before HELLO,
        // keep that lease attached to this same live Extension connection.
        if(previousId && previousId!==profileId){
          for(const session of applicationSessions.values()){
            if(session.profileLeaseActive===true && session.profileId===previousId){
              session.profileId=profileId;
              if(session.data) session.data.__botProfileId=profileId;
            }
          }
          persistState();
        }
        console.log(`[BDRIS ACTIVE EXTENSION] identified ${profileId.slice(0,8)} | active=${connectedProfileIds().length} | free=${connectedProfileIds().filter(id=>!occupiedProfileIds().has(id)).length}`);
        return;
      }
      if(message?.type==='BDRIS_FLOW_TRACE'){
        const application=applicationSessions.get(String(message.sessionKey||''));
        if(!application || application.profileId!==extensionProfiles.get(ws))return;
        const item=message.item||{};
        const stage=String(item.stage||'TRACE');
        console.log(`[BDRIS FLOW ${String(message.sessionKey||'').slice(-8)}] ${stage} | visibility=${item.visibility} hidden=${item.hidden} focus=${item.focus} ready=${item.ready} | ${item.href||''}`);
        application.lastFlowTrace=Array.isArray(application.lastFlowTrace)?application.lastFlowTrace:[];
        application.lastFlowTrace.push(item); if(application.lastFlowTrace.length>30)application.lastFlowTrace.shift();
        applicationSessions.set(application.sessionKey,application);
        return;
      }
      if(message?.type==='BDRIS_STAGE_ERROR'){
        const application=applicationSessions.get(String(message.sessionKey||''));
        if(!application || ['completed','cancelled'].includes(application.state) || application.profileId!==extensionProfiles.get(ws))return;
        handleBdrisStageEvent(application,message);
        return;
      }
      if (message?.type !== 'COMMAND_RESULT' || !message.id) return;
      const pending = extensionRequests.get(message.id);
      if (!pending) return;
      if(pending.client!==ws)return;
      clearTimeout(pending.timer);
      extensionRequests.delete(message.id);
      if (message.ok) pending.resolve(message.result || {});
      else pending.reject(new Error(message.error || 'Extension command ব্যর্থ'));
    } catch (_) {}
  });
});
setInterval(() => {
  for (const ws of extensionSockets) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'PING',at:Date.now()}));
  }
}, 20000);

function acquireWhatsAppProcessLock() {
  // Reconnect happens inside this same Node process. The original lock is
  // still open; Windows will deny deleting the open .bot.lock file.
  if (whatsappLockFd !== null) return true;
  fs.mkdirSync(AUTH_DIR, {recursive:true});
  try {
    whatsappLockFd = fs.openSync(AUTH_LOCK_FILE, 'wx');
    fs.writeFileSync(whatsappLockFd, JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString()
    }));
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;

    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(AUTH_LOCK_FILE, 'utf8')); } catch (_) {}

    const pid = Number(owner?.pid || 0);
    let alive = false;
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); alive = true; } catch (_) { alive = false; }
    }

    if (alive) {
      console.error(`এই Baileys auth session ইতিমধ্যে অন্য Bot process ব্যবহার করছে (PID ${pid})।`);
      console.error('দ্বিতীয় Bot চালানো হয়নি, কারণ এতে WhatsApp connection closed → 440 (connectionReplaced) হতে পারে।');
      return false;
    }

    try { fs.unlinkSync(AUTH_LOCK_FILE); }
    catch (removeError) {
      console.error('পুরোনো WhatsApp lock ফাইল সরানো যায়নি:', removeError.message);
      return false;
    }
    whatsappLockFd = fs.openSync(AUTH_LOCK_FILE, 'wx');
    fs.writeFileSync(whatsappLockFd, JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString()
    }));
    return true;
  }
}

function releaseWhatsAppProcessLock() {
  if (whatsappLockFd === null) return;
  try { fs.closeSync(whatsappLockFd); } catch (_) {}
  whatsappLockFd = null;
  try { fs.unlinkSync(AUTH_LOCK_FILE); } catch (_) {}
}

function scheduleWhatsAppReconnect(generation, delay = 3000) {
  if (whatsappReconnectTimer || whatsappGeneration !== generation) return;
  whatsappReconnectTimer = setTimeout(() => {
    whatsappReconnectTimer = null;
    if (whatsappGeneration !== generation || whatsappStarting || whatsappConnectionState === 'open') return;
    startWhatsApp().catch(error => {
      console.error('Baileys reconnect failed:', error);
    });
  }, delay);
}

async function startWhatsApp(externalSocket = null) {
  if (whatsappStarting) return;
  if (whatsappConnectionState === 'open' && socket) return;
  if (!externalSocket && !acquireWhatsAppProcessLock()) {
    process.exitCode = 1;
    return;
  }

  whatsappStarting = true;
  const generation = ++whatsappGeneration;
  try {
    let currentSocket, saveCreds = null;
    if (externalSocket) {
      currentSocket = externalSocket;
      console.log('[V153] attached to V5.6 master Baileys socket (no second WhatsApp login)');
    } else {
      const auth = await useMultiFileAuthState(AUTH_DIR);
      saveCreds = auth.saveCreds;
      currentSocket = makeWASocket({
        auth: auth.state,
        logger: P({ level: 'silent' }),
        browser: ['BDRIS Extension Bridge', 'Chrome', '1.0']
      });
    }
    socket = currentSocket;
    whatsappConnectionState = externalSocket ? 'open' : 'connecting';

    if (!externalSocket) currentSocket.ev.on('creds.update', saveCreds);
    // Embedded mode receives reactions from the master transport on EACH newly
    // created Baileys socket, including sockets created after reconnect.
    if (!externalSocket) currentSocket.ev.on('messages.reaction', handleIncomingReactionEntries);
    if (!externalSocket) currentSocket.ev.on('connection.update', update => {
      if (socket !== currentSocket || generation !== whatsappGeneration) return;

      if (update.qr) {
        console.log('WhatsApp QR scan করুন:');
        qrcode.generate(update.qr, { small: true });
      }

      if (update.connection === 'open') {
        whatsappConnectionState = 'open';
        console.log('New Baileys Extension Bot ready');
      }

      if (update.connection === 'close') {
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        const isReplaced = statusCode === DisconnectReason.connectionReplaced || statusCode === 440;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        whatsappConnectionState = 'closed';
        if (socket === currentSocket) socket = null;

        if (isReplaced) {
          // 440 means another WhatsApp connection replaced this socket.
          // Reconnecting immediately would create another competing socket
          // and can produce an endless 440 loop.
          console.error('WhatsApp connection closed → 440 (connectionReplaced).');
          console.error('এই auth session অন্য Baileys socket/process ব্যবহার করছে কি না পরীক্ষা করুন। Bot auto-reconnect করবে না।');
          return;
        }

        if (isLoggedOut) {
          console.error('WhatsApp logged out. আবার QR scan করতে হবে।');
          return;
        }

        console.warn(`WhatsApp connection closed (code ${statusCode || 'unknown'}). 3s পরে reconnect চেষ্টা হবে।`);
        scheduleWhatsAppReconnect(generation, 3000);
      }
    });

    const handleV153Upsert = async ({ messages }) => {
    for (const message of messages) {
      if (!message.message) continue;
      if (!markIncomingOnce(message)) continue;
      // IMPORTANT: an own-account reaction can arrive through messages.upsert with
      // fromMe=true.  In some Baileys payloads its key/id overlaps a Bot-sent message
      // id, so the old botSentMessageIds guard discarded the reaction before the
      // reaction handler could inspect reactionMessage.key.id.  Detect reactions first
      // and never suppress them as ordinary Bot output.
      const reacted=message.message.reactionMessage;
      // Own-account commands are valid input. Ignore only ordinary messages known to
      // have been emitted by this Bot itself, so automatic replies cannot recurse.
      if (!reacted && message.key.fromMe && botSentMessageIds.has(String(message.key.id||''))) continue;
      const jid = message.key.remoteJid || reacted?.key?.remoteJid;
      if (!jid) continue;
      const text = clean(message.message.conversation || message.message.extendedTextMessage?.text ||
        message.message.imageMessage?.caption || message.message.documentMessage?.caption || '');
      let session = sessions.get(jid) || { state: 'idle' };
      // V258: a numeric reply resumes only this sender's pinned BDRIS session.
      const childNumber=text.replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
      const pendingChild=[...applicationSessions.values()].filter(a=>a?.jid===jid&&a.pendingChildOrder===true&&!['cancelled','completed'].includes(a.state));
      if(!reacted && pendingChild.length && /^(?:[1-9]|10|11)$/.test(childNumber)){
        if(pendingChild.length!==1){await send(jid,'একাধিক আবেদন সন্তান ক্রমের অপেক্ষায় আছে। সঠিক আবেদনটি নির্বাচন করা প্রয়োজন।');continue;}
        const app=pendingChild[0];
        try{
          const result=await requestExtension(jid,'CHILD_ORDER_REPLY',{sessionKey:app.sessionKey,value:childNumber},20000);
          if(result?.ok===false)throw new Error(result.error||'BDRIS সংখ্যা নেয়নি');
          app.pendingChildOrder=false;applicationSessions.set(app.sessionKey,app);persistState();
          await send(jid,`✅ সন্তান ক্রম ${childNumber} BDRIS-এ পাঠানো হয়েছে। পরবর্তী ধাপ যাচাই হচ্ছে।`);
        }catch(error){await send(jid,'সন্তান ক্রম পাঠানো যায়নি: '+error.message);}
        continue;
      }
      // V290: the inner V153 authorization gate must recognize the same office
      // shortcuts that the MAIN ROUTER already routes here. Otherwise /৯/ and
      // /৯/৩ are silently dropped before the numericOfficeShortcut handler.
      const numericOfficeInput=/^\/\s*[০-৯0-9]{1,2}(?=\s*(?:\/|$))/u.test(text);
      let namedOfficeInput=false;
      if(!numericOfficeInput && /^\/[^\s]+/u.test(text)) {
        const officePart=text.slice(1).split('/')[0].trim();
        try { reactApplication.findOffice(officePart); namedOfficeInput=true; } catch (_) {}
      }
      const explicitV153Command=/^\/(?:আবেদন|abedon|cancel|retry|প্রোফাইল|profiles|verify|verify-done|start-reviewed|otp\s*(?:keper|keeper))(?:\s|$)/iu.test(text) || numericOfficeInput || namedOfficeInput;
      // Own-account check must be initialized before any command gate uses it.
      const isOwnAccountCommand = message?.key?.fromMe === true;
      if (!reacted && explicitV153Command && !isOwnAccountCommand) {
        continue;
      }
      const authAge=Date.now()-Number(session?.commandStartedAt||0);
      const exactAuthorized=session?.commandAuthorized===true &&
        String(session.authorizedJid||'')===String(jid) &&
        Number(session.commandStartedAt||0)>0 &&
        authAge>=0 && authAge<=6*60*60*1000 &&
        !['idle','completed','cancelled','failed','error','preview-error'].includes(String(session.state||'idle'));
      // Non-command traffic must never revive/continue a legacy or another-ID session.
      // Reactions are handled below because office/review reaction is itself an explicit user action.
      // V171: bare replies such as `3` after `/প্রোফাইল বাদ` or `/প্রোফাইল`
      // are explicit continuations of the profile menu. They must pass this gate
      // even though they are not slash commands and do not carry application authority.
      // V214: /Cancel must always be accepted, including idle /আবেদন and pending office menus.
      // Revoke authorization synchronously before any potentially slow tab cleanup.
      if(!reacted && /^\s*\/\s*cancel\s*$/iu.test(text)) {
        const menuCount=cancelPendingOfficeMenus(jid);
        const current=sessions.get(jid)||{state:'idle'};
        const hadPending=menuCount>0 || (!!current.commandAuthorized && !['idle','completed','cancelled'].includes(String(current.state||''))) ||
          [...applicationSessions.values()].some(x=>x?.jid===jid&&!['completed','cancelled'].includes(x.state));
        current.state='cancelled';
        revokeSessionAuthority(jid,current,'user-cancel');
        sessions.set(jid,current);
        persistState();
        await send(jid,hadPending?'⛔ /আবেদন বাতিল হয়েছে। আগের কমান্ড, Review ও Reaction আর আবেদন শুরু করবে না।':'✅ /Cancel গ্রহণ করা হয়েছে। কোনো আবেদন চালু নেই।');
        // Do not make the cancellation acknowledgement wait for Chrome/CDP timeouts.
        cancelCurrentWorkflow(jid).catch(error=>console.warn('[V214 CANCEL CLEANUP]',error?.stack||error));
        continue;
      }
      const profileMenuContinuation=['profile-release-choice','profile-choice'].includes(String(session?.state||''));
      // V226: accept only an exact answer to an existing profile menu.
      // Preserve every original profile handler, lock-release rule and /Cancel flow.
      const profileMenuReply = !reacted && (
        (session?.state === 'profile-release-choice' && /^(?:[1-9][0-9]*|সব|cancel)$/iu.test(text.trim())) ||
        (session?.state === 'profile-choice' && /^[1-9][0-9]*$/u.test(text.trim()))
      );
      // Configured group sessions are strictly owner-only, even while active.
      if(String(jid).endsWith('@g.us') && groupCommands()[jid] && message.key.fromMe!==true)continue;
      const configuredOwnerGroup=groupCommandFor(message);
      if(!reacted && !explicitV153Command && !exactAuthorized && !profileMenuReply && !configuredOwnerGroup){
        let officeShortcut=false;
        if(/^\/[^\s]+(?:\s+[^\s]+)*$/u.test(text)){
          try{reactApplication.findOffice(text.replace(/^\//,'').trim());officeShortcut=true;}catch(_){}
        }
        if(!officeShortcut) continue;
      }
      if(reacted){
        console.log(`[V153 REACTION UPSERT] fromMe=${!!message.key.fromMe} chat=${jid} target=${String(reacted.key?.id||'')} emoji=${String(reacted.text||'')}`);
        // V309: Any explicit emoji reaction to the country suggestion confirms the proposed foreign country.
        const countrySession=sessions.get(jid);
        if(countrySession?.state==='foreign-country-confirmation' &&
           String(reacted.key?.id||'')===String(countrySession.pendingForeignCountryMessageId||'') &&
           String(reacted.text||'').trim()){
          const foreign=countrySession.pendingForeignCountryCandidate;
          if(!foreign){countrySession.state='birthplace-district-required';sessions.set(jid,countrySession);persistState();await send(jid,'⚠️ দেশের প্রস্তাব পাওয়া যায়নি। জন্মস্থানের দেশ আবার লিখুন।');continue;}
          countrySession.parserResult=countrySession.parserResult||{data:countrySession.data||{},addressCandidates:[]};
          countrySession.parserResult.addressCandidates=[foreign];
          countrySession.candidateIndex=0;
          countrySession.state='react-format';
          delete countrySession.pendingForeignCountryCandidate;
          delete countrySession.pendingForeignCountryMessageId;
          sessions.set(jid,countrySession);persistState();
          await send(jid,`✅ ${foreign.label.replace(' — বিদেশি জন্মস্থান','')} নির্বাচন করা হয়েছে। Review-তে বাকি জন্মস্থানের ঠিকানা যাচাই করুন।`);
          await finishReactReview(jid,countrySession);
          continue;
        }
        if(!submittedApplicationReactionMap.has(String(reacted.key?.id||'')))console.log('[REACTION APPLICATION ID NOT REGISTERED]',String(reacted.key?.id||''));
        if(await handleSubmittedApplicationReaction(jid,[reacted.key?.id].filter(Boolean),reacted.text).catch(error=>{send(jid,'Application Office reaction নেওয়া যায়নি: '+error.message);return false;})) continue;
        if(await handleOfficeCommandReaction(jid,[reacted.key?.id],reacted.text).catch(error=>{send(jid,'Office command reaction নেওয়া যায়নি: '+error.message);return false;})) continue;
        if(await handleGenderReaction(jid,reacted.key?.id,reacted.text).catch(error=>{send(jid,'লিঙ্গ reaction নেওয়া যায়নি: '+error.message);return false;})) continue;
        await handleReviewReaction(jid,reacted.key?.id,reacted.text)
          .catch(error=>send(jid,'Reaction-এর পরে Document ধাপ শুরু হয়নি: '+error.message));
        continue;
      }
      // V254: a configured group behaves as if the owner had typed its office command.
      // Never trust other participants, including their replies/quoted messages.
      if(configuredOwnerGroup && !explicitV153Command && !reacted){
        const current=sessions.get(jid)||{state:'idle'};
        if(!current.commandAuthorized || ['idle','completed','cancelled','failed','error'].includes(current.state)){
          if(text && !hasImageMedia(message) && !quotedMediaRawOf(message)){
            const ok=await beginOfficeApplicationCommand(jid,configuredOwnerGroup);
            if(!ok)continue;
            session=sessions.get(jid);
          }else{continue;}
        }
      }
      if (/^\/otp\s*keper$/iu.test(text) || /^\/otp\s*keeper$/iu.test(text)) {
        try{await startManualOtpKeeper(jid);}
        catch(error){await send(jid,'OTP Keeper চালু হয়নি: '+error.message);}
        continue;
      }
      if (/^\/প্রোফাইল(?:\s|$)/u.test(text)) {
        await handleProfileCommand(jid,text.replace(/^\/প্রোফাইল/u,''));continue;
      }
      // V170: /প্রোফাইল বাদ opens a release list. A bare number releases
      // exactly that profile's stale application lease + persistent assignment.
      if(session.state === 'profile-release-choice') {
        const choiceText=String(text||'').trim();
        if(/^cancel$/i.test(choiceText)){
          session.state='idle';delete session.profileReleaseChoices;delete session.profileReleaseRequestedAt;sessions.set(jid,session);persistState();
          await send(jid,'Profile lock বাতিল করা হয়নি।');continue;
        }
        const choices=Array.isArray(session.profileReleaseChoices)?session.profileReleaseChoices:[];
        if(/^সব$/u.test(choiceText)){
          let apps=0,assigns=0;
          for(const id of choices){const r=releaseProfileState(id);apps+=r.applications;assigns+=r.assignments;}
          const refreshed=sessions.get(jid)||session;refreshed.state='idle';delete refreshed.profileReleaseChoices;delete refreshed.profileReleaseRequestedAt;sessions.set(jid,refreshed);persistState();
          await send(jid,`✅ ${choices.length}টি Profile-এর lock/assignment ছাড়া হয়েছে। Application lock: ${apps}, assignment: ${assigns}। Chrome profile delete হয়নি।`);continue;
        }
        if(/^[1-9][0-9]*$/u.test(choiceText)){
          const id=choices[Number(choiceText)-1]||'';
          if(!id){await send(jid,'লিস্টের সঠিক নম্বর দিন।');continue;}
          const label=profileDisplay(id),r=releaseProfileState(id);
          const refreshed=sessions.get(jid)||session;refreshed.state='idle';delete refreshed.profileReleaseChoices;delete refreshed.profileReleaseRequestedAt;sessions.set(jid,refreshed);persistState();
          await send(jid,`✅ ${label} ছাড়া হয়েছে। Application lock: ${r.applications}, assignment: ${r.assignments}। Chrome profile delete হয়নি।`);continue;
        }
        await send(jid,'Profile বাদ দিতে লিস্টের নম্বর, সব, অথবা cancel লিখুন।');continue;
      }
      // V149: after /প্রোফাইল, a bare list number selects that live profile.
      if (/^[1-9][0-9]*$/u.test(text) && session.state === 'profile-choice') {
        await handleProfileCommand(jid,text);
        const refreshed=sessions.get(jid)||session; refreshed.state='idle'; revokeSessionAuthority(jid,refreshed,'idle'); persistState();
        continue;
      }
      if (/^\/profiles$/i.test(text)) {
        const ids=[...new Set([...extensionSockets]
          .filter(ws=>ws.readyState===WebSocket.OPEN)
          .map(ws=>extensionProfiles.get(ws)).filter(Boolean))];
        const occupied=new Set([...applicationSessions.values()]
          .filter(item=>!['cancelled','completed'].includes(item.state))
          .map(item=>item.profileId).filter(Boolean));
        await send(jid, `Chrome profile সংযুক্ত: ${ids.length}; খালি: ${ids.filter(id=>!occupied.has(id)).length}; আপনার জন্য পাওয়া যাবে: ${availableApplicationProfile(jid)?'হ্যাঁ':'না'}। সেট করতে /প্রোফাইল লিখুন।`);
        continue;
      }
      if (/^\/(verify|brc-verify|ভেরিফাই)$/i.test(text)) {
        sessions.set(jid, { state: 'verify-images', commandAuthorized:true, authorizedJid:jid, commandStartedAt:Date.now() });
        persistState();
        await send(jid, `📷 এখন যতগুলো BRC Image পাঠাতে চান পাঠান। ১০/১০০ নয়, বড় batch-ও নেওয়া যাবে (সর্বোচ্চ ${VERIFY_MAX_IMAGES})। BRN + DOB OCR হয়ে Verification Server-এ যাবে। শেষে /verify-done পাঠালে সঙ্গে সঙ্গে batch শুরু হবে।`);
        continue;
      }
      if (/^\/verify-done$/i.test(text)) {
        if (sessions.get(jid)?.state !== 'verify-images') { await send(jid, 'আগে /verify পাঠান।'); continue; }
        const timer=verifyBatchTimers.get(jid); if(timer) clearTimeout(timer);
        await finishVerifyBatch(jid);
        sessions.set(jid, { state: 'idle', commandAuthorized:false, authorizedJid:'' });
        persistState();
        continue;
      }
      if(hasImageMedia(message)&&session.state==='verify-images'){
        try { await queueVerifyImage(message,jid); }
        catch(error){ await send(jid,'Verify Image নেওয়া যায়নি: '+error.message); }
        continue;
      }
      if(/^\/start-reviewed$/i.test(text)&&session.reviewCommand&&session.state==='address'){
        await startReviewedApplication(jid,session);continue;
      }
      // V287: Shortcuts use the same V153 parser as full application commands.
      // /৯/৩ => office 09 + three addresses; /৩ => office 03 (not three addresses).
      // /মুহাম্মদপুর and /মোহাম্মদপুর are direct application commands.
      // Unknown slash commands are not consumed by this office shortcut.
      const suppressCertificatePrefix = /^\/\//.test(text);
      const commandText = suppressCertificatePrefix ? text.slice(1) : text;
      const numericOfficeShortcut = commandText.match(/^\/\s*([০-৯0-9]{1,2})(?=\s*(?:\/|$))(.*)$/u);
      if (numericOfficeShortcut) {
        const number = numericOfficeShortcut[1].replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
        const tail = numericOfficeShortcut[2].trim();
        const expanded = `${suppressCertificatePrefix?'//':'/'}আবেদন জুন-${number.padStart(2,'0')}${tail}`;
        const started = await beginOfficeApplicationCommand(jid,expanded);
        if (started) {
          const quoted=quotedTextOf(message);
          if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted,extractSourceJidMeta(message,jid));
        }
        continue;
      }
      // Named office shortcuts: only start if the office resolves in V153's
      // configured presets/custom registry. Preserve /৩, /', /হাইড F modifiers.
      const namedOfficeShortcut = commandText.match(/^\/([^\/\s]+(?:\s+[^\/\s]+)*)(\s*\/.*)?$/u);
      if (namedOfficeShortcut && !/^(?:আবেদন|abedon|প্রোফাইল|profiles|verify|verify-done|start-reviewed|Otp\s*Keper)$/iu.test(namedOfficeShortcut[1].trim())) {
        const officeName = namedOfficeShortcut[1].trim();
        const suffix = (namedOfficeShortcut[2]||'').trim();
        let knownOffice = false;
        try { reactApplication.findOffice(officeName); knownOffice=true; } catch (_) {}
        if (knownOffice) {
          const started=await beginOfficeApplicationCommand(jid,`${suppressCertificatePrefix?'//':'/'}আবেদন ${officeName}${suffix}`);
          if (started) {
            const quoted=quotedTextOf(message);
            if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted,extractSourceJidMeta(message,jid));
          }
          continue;
        }
      }
      if(/^\/\s*(?:আবেদন|abedon)\s+\S/i.test(commandText)){
        await beginOfficeApplicationCommand(jid,`${suppressCertificatePrefix?'/':''}${commandText}`);
        const quoted=quotedTextOf(message);
        if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted,extractSourceJidMeta(message,jid));
        continue;
      }
      if (/^\/retry\s*$/i.test(text)) {
        const failed=activeOtpSessions.get(jid) || [...applicationSessions.values()].find(item=>item?.jid===jid&&item.retryReady===true) || (sessions.get(jid)?.retryReady===true?sessions.get(jid):null);
        if(!failed || !failed.data?.person || !failed.retryReady){await send(jid,'ℹ️ Retry নেই');continue;}
        const oldKey=failed.sessionKey;
        try{if(oldKey)await requestExtension(jid,'CLEANUP_SESSION',{sessionKey:oldKey,closeApplication:true},15000).catch(error=>console.warn('[RETRY] old tab cleanup:',error.message));}catch(_){}
        activeOtpSessions.delete(jid);
        activeDocuments.delete(jid);
        if(oldKey)applicationSessions.delete(oldKey);
        failed.profileLeaseActive=false;failed.profileId='';failed.sessionKey='';failed.state='address';
        failed.reviewApproved=true;failed.retryReady=false;failed.doc=0;
        delete failed.receivedOtp;delete failed.otpExpiresAt;delete failed.targetId;
        if((!Array.isArray(failed.preparedDocuments)||!failed.preparedDocuments.length)&&Array.isArray(failed.retryDocuments)){
          failed.preparedDocuments=failed.retryDocuments.filter(item=>item?.file&&fs.existsSync(item.file)).sort((a,b)=>a.index-b.index).map(item=>({file:item.file,name:item.name||path.basename(item.file)}));
        }
        if((!Array.isArray(failed.preparedDocuments)||!failed.preparedDocuments.length)&&Array.isArray(failed.reactionDocumentFiles)){
          failed.preparedDocuments=failed.reactionDocumentFiles.filter(file=>typeof file==='string'&&fs.existsSync(file)).map(file=>({file,name:path.basename(file)}));
        }
        sessions.set(jid,failed);persistState();
        await send(jid,'🔁 পুনরায় শুরু');
        await startReviewedApplication(jid,failed);
        continue;
      }
      if (/^\/(আবেদন|abedon)$/i.test(text)) {
        const cancelledCount = await cancelCurrentWorkflow(jid);
        sessions.set(jid, { state: 'json', commandAuthorized:true, authorizedJid:jid, commandStartedAt:Date.now() });
        persistState();
        await send(jid, cancelledCount
          ? 'বাতিল ✓ তথ্য/JSON দিন'
          : 'তথ্য/JSON দিন');
        continue;
      }
      if(hasImageMedia(message)&&session.state==='json'&&!text){
        await send(jid,'আগে JSON অথবা format পাঠান। তথ্য নেওয়ার পরে Bot Document চাইবে।');
        continue;
      }
      if(session.state==='react-format'&&text){
        const formatVerdict=await module.exports.classifyFormatText(text);
        if(!formatVerdict.isFormat){
          await send(jid,'❌ Strong Regex অনুযায়ী এটি পূর্ণ Format নয়। নতুন Serial তৈরি হয়নি। কারণ: '+formatVerdict.reason);
          continue;
        }
        // FORMAT FLOW RULES 1–3:
        // Keep the original WhatsApp text in session.raw, open document intake immediately,
        // and mark parserPending while requestParser works. Do not delay document reception.
        // V138 behaviour: the moment the format arrives, open the document intake.
        // Parsing may continue, but images sent immediately afterwards belong to this application.
        session.raw=text;session.preReviewDocuments=true;session.collageEligible=true;
        session.jid=jid;session.formatReceivedAt=session.formatReceivedAt||Date.now();session.formatDob=formatVerdict.dobRaw||'';session.formatRegexMatch=formatVerdict.matched||{};session.formatRecognition='strong-regex';session.formatRecognitionReason=formatVerdict.reason;delete session.formatIntakeError;updateFormatIntake(session,'parsing',{recognition:'strong-regex',recognitionReason:formatVerdict.reason});
        session.state='collecting-documents';session.parserPending=true;sessions.set(jid,session);persistState();
        await send(jid,'📋 ফরম্যাট ✓');
        try{
          const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
          if(parsed.fallback) await send(jid,'⚠️ Rules');
          session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
          await persistParsedFormatMapping(jid,session);
          await askMissingParentOrDocuments(jid,session);
        }catch(error){session.parserPending=false;session.formatIntakeError=String(error?.message||error);updateFormatIntake(session,'failed',{error:session.formatIntakeError});sessions.set(jid,session);persistState();await send(jid,'❌ Parse ত্রুটি: '+error.message);}
        continue;
      }
      if (session.state === 'waiting-parent-certificate' && !hasImageMedia(message) && text) {
        const role = session.pendingParentRole || nextMissingParent(session.data);
        if (!role) { session.state='collecting-documents'; delete session.pendingParentRole; sessions.set(jid,session); persistState(); await send(jid,'📎 ডকুমেন্ট পাঠান।'); continue; }
        const fields = normalizeParentTextFields(text);
        const accepted = {};
        if (fields.brn) accepted.brn = fields.brn;
        if (fields.birthDate) accepted.birthDate = fields.birthDate;
        session.data[role] = { ...(session.data[role] || {}), ...accepted };
        if (session.parserResult?.data) session.parserResult.data[role] = { ...(session.parserResult.data[role] || {}), ...accepted };
        delete session.pendingParentRole;
        sessions.set(jid, session); persistState();
        if (fields.brn && fields.birthDate) {
          await send(jid, `✅ ${role === 'father' ? 'পিতা' : 'মাতা'}: ${fields.brn} | ${fields.birthDate}`);
          await askMissingParentOrDocuments(jid, session);
        } else {
          const missing = [!fields.brn ? '১৭ ডিজিট BRN' : '', !fields.birthDate ? 'DOB (DD/MM/YYYY)' : ''].filter(Boolean).join(' + ');
          session.state = 'waiting-parent-certificate'; session.pendingParentRole = role;
          sessions.set(jid, session); persistState();
          await send(jid, `⚠️ ${role === 'father' ? 'পিতার' : 'মাতার'} লেখায় ${missing} পাওয়া যায়নি। ১৭ ডিজিট নম্বর ও জন্মতারিখ স্পষ্ট করে পাঠান।`);
        }
        continue;
      }
      if(session.state==='waiting-parent-certificate'&&hasImageMedia(message)){
        const role=session.pendingParentRole||nextMissingParent(session.data);
        try{
          const fields=await geminiParentImage(message,role);
          const accepted={}; if(fields.brn)accepted.brn=fields.brn; if(fields.birthDate)accepted.birthDate=fields.birthDate;
          session.data[role]={...(session.data[role]||{}),...accepted};
          if(session.parserResult?.data)session.parserResult.data[role]={...(session.parserResult.data[role]||{}),...accepted};
          delete session.pendingParentRole;sessions.set(jid,session);persistState();
          if(fields.brn && fields.birthDate){
            await send(jid,`✅ ${role==='father'?'পিতা':'মাতা'}: ${fields.brn} | ${fields.birthDate}`);
            await askMissingParentOrDocuments(jid,session);
          }else{
            session.parentVisionManualRole=role; sessions.set(jid,session);persistState();
            const missing=[!fields.brn?'BRN':'',!fields.birthDate?'DOB':''].filter(Boolean).join('+');
            await send(jid,`⚠️ ${role==='father'?'পিতা':'মাতা'} ${missing} নেই; Review দিন`);
            await finishReactReview(jid,session);
          }
        }catch(error){
          // V151: Gemini gets exactly one image attempt. If any required value is
          // unclear, do not ask for another image and never guess. Open the normal
          // Public Review so the missing parent BRN/DOB can be entered manually.
          delete session.pendingParentRole;
          session.parentVisionManualRole=role;
          if(session.parserResult?.data) session.parserResult.data=session.data;
          sessions.set(jid,session);persistState();
          await send(jid,`⚠️ ${role==='father'?'পিতা':'মাতা'} BRN/DOB নেই; Review দিন`);
          try{ await finishReactReview(jid,session); }
          catch(reviewError){ await send(jid,'❌ Review ত্রুটি: '+reviewError.message); }
        }
        continue;
      }
      if(session.state==='birthplace-district-required'&&text){
        try{
          const candidate=reactApplication.districtFallbackCandidate(text)||reactApplication.countryFallbackCandidate(text);
          if(!candidate){await send(jid,'⚠️ জেলা/দেশ দিন');continue;}
          session.parserResult.addressCandidates=[candidate];
          session.candidateIndex=0;
          session.state='react-format';sessions.set(jid,session);persistState();
          await send(jid,candidate.address.country!=='1'?`🌍 ${candidate.label} ✓`:`📍 ${candidate.address.district} ✓`);
          await finishReactReview(jid,session);
        }catch(error){session.state='birthplace-district-required';sessions.set(jid,session);persistState();await send(jid,'❌ জেলা ত্রুটি: '+error.message);}
        continue;
      }
      if(session.state==='choose-district'&&text){
        const candidates=session.parserResult?.addressCandidates||[];
        const number=Number(normalizeDigits(text));
        if(!Number.isInteger(number)||number<1||number>candidates.length){await send(jid,`১ থেকে ${candidates.length} পর্যন্ত একটি নম্বর লিখুন।`);continue;}
        try{
          session.candidateIndex=number-1;
          const login=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
          if(login.fallback) await send(jid,'⚠️ Rules');
          session.parserCookie=login.cookie;
          await finishReactReview(jid,session);
        }catch(error){delete session.parserCookie;await send(jid,'❌ Review ত্রুটি: '+error.message);}
        continue;
      }
      const otpSession = activeOtpSessions.get(jid);
      if (otpSession && text) {
        // Fast recovery input: an 11-digit Bangladeshi mobile number on the
        // first line and a 6-digit OTP on the next line. Submit both directly
        // to the ORIGINAL verified application session; do not replace its JSON.
        const pair=String(text).trim().match(/^\s*(01\d{9})\s*[\r\n]+\s*(\d{6})\s*$/);
        if(pair){
          const phone=normalizeDigits(pair[1]), otp=normalizeDigits(pair[2]);
          try{
            otpSession.phone=phone; otpSession.receivedOtp=otp; otpSession.state='submitting-otp';
            applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
            await send(jid,'⏳ BDRIS-এ OTP যাচাই…');
            const result=await submitOtpAndReadResult(otpSession,otp,otpSession.reviewCommand&&!otpSession.previewShotSent
              ? image=>sendImage(jid,image,'📄 Submit-এর আগে'):null);
            otpSession.targetId=result.targetId||otpSession.targetId; otpSession.state='completed';
            otpSession.applicationNumber=result.applicationNumber;completeMatchingFormatIntake(otpSession,result.applicationNumber); delete otpSession.receivedOtp; delete otpSession.otpExpiresAt;
            try {
              const p = otpSession.data?.person || {};
              const fullName = p.nameBn || [p.firstNameBn, p.lastNameBn].filter(Boolean).join(' ') || p.nameEn || [p.firstNameEn, p.lastNameEn].filter(Boolean).join(' ') || '';
              if (typeof global.__BDRIS_MARK_FORMAT_COMPLETED === 'function') {
                global.__BDRIS_MARK_FORMAT_COMPLETED({ dob: p.birthDate || otpSession.formatDob || '', name: fullName, customerJid: jid });
              }
            } catch (_) {}
            applicationSessions.set(otpSession.sessionKey,otpSession);activeOtpSessions.delete(jid);persistState();
            await requestExtension(jid,'CLEANUP_SESSION',{sessionKey:otpSession.sessionKey,closeApplication:true},10000).catch(error=>console.warn('Completed tab cleanup হয়নি:',error.message));
            const quickFinalMessage=await send(jid,`✅ ${result.applicationNumber||'BDRIS সফল'}\n${String(result.serverMessage||'আবেদন গ্রহণ হয়েছে').slice(0,450)}`);
            const quickFinalId=String(quickFinalMessage?.key?.id||'');
            if(quickFinalId&&result.applicationNumber){submittedApplicationReactionMap.set(quickFinalId,{jid,applicationNumber:result.applicationNumber,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${quickFinalId} → ${result.applicationNumber}`);}
            await activateNextDocumentSession(jid);
          }catch(error){
            otpSession.state='awaiting-otp'; otpSession.retryReady=true; otpSession.lastSubmitError=String(error?.message||'BDRIS Submit ব্যর্থ'); delete otpSession.receivedOtp; applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
            const submitError=String(error?.message||'BDRIS Submit ব্যর্থ');
            otpSession.state='awaiting-otp';await send(jid,'❌ BDRIS: '+submitError.slice(0,700));
            delete otpSession.receivedOtp; applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
          }
          continue;
        }
        if (otpSession.state === 'awaiting-phone') {
          const phone = normalizeDigits(text);
          if (phone.length < 10 || phone.length > 15) {
            await send(jid, 'সঠিক মোবাইল নম্বর লিখুন। উদাহরণ: 017XXXXXXXX');
            continue;
          }
          try {
            const udcReply = await sendOtpForSession(otpSession, phone);
            otpSession.phone = phone;
            otpSession.state = 'awaiting-otp';
            otpSession.otpReadyAt = Date.now();
            otpSession.otpExpiresAt = Date.now() + 10 * 60 * 1000;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            await send(jid, udcReply || `🔐 ${otpSession.shortId}: OTP ✓ (১০ মিনিট)`);
          } catch (error) {
            if(/OTP_LIMIT/.test(error.message))
              await send(jid, 'এই মোবাইল নম্বরে OTP limit হয়েছে। অন্য মোবাইল নম্বর লিখুন।');
            else if(/OTP_UNCONFIRMED/.test(error.message))
              await send(jid, 'OTP পাঠানো নিশ্চিত হয়নি। অন্য মোবাইল নম্বর লিখুন অথবা আবার চেষ্টা করুন।');
            else
              await send(jid, shortOtpError(error));
          }
          continue;
        }
        if (otpSession.state === 'awaiting-otp') {
          const otp = normalizeDigits(text);
          if(otp.length>=10 && otp.length<=15){
            const previous=otpSession.phone;
            if(otp===previous){await send(jid,'এই নম্বরেই OTP চলমান আছে। নতুন নম্বর দিন অথবা পাওয়া OTP code লিখুন।');continue;}
            try{
              const udcReply = await sendOtpForSession(otpSession,otp);
              otpSession.phone=otp;
              delete otpSession.receivedOtp;
              otpSession.otpReadyAt=Date.now();
              otpSession.otpExpiresAt=Date.now()+10*60*1000;
              applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
              await send(jid,udcReply || '🔐 OTP গেছে (১০ মিনিট)। কোড দিন / নতুন নম্বর দিন।');
            }catch(error){await send(jid,shortOtpError(error)+' আগের নম্বর চালু আছে।');}
            continue;
          }
          if (otpSession.otpExpiresAt && Date.now() > otpSession.otpExpiresAt) {
            otpSession.state = 'awaiting-phone';
            otpSession.phone = '';
            delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            await send(jid, '🔐 OTP মেয়াদ শেষ। নতুন নম্বর দিন।');
            continue;
          }
          if (otp.length < 4 || otp.length > 8) {
            await send(jid, 'সঠিক OTP code লিখুন।');
            continue;
          }
          try {
            await send(jid, '⏳ BDRIS যাচাই…');
            otpSession.receivedOtp = otp;
            otpSession.state = 'submitting-otp';
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            const result = await submitOtpAndReadResult(otpSession, otp,otpSession.reviewCommand && !otpSession.previewShotSent
              ? image=>sendImage(jid,image,'📄 Submit-এর আগে')
              : null);
            otpSession.targetId = result.targetId || otpSession.targetId;
            otpSession.state = 'completed';
            otpSession.applicationNumber = result.applicationNumber;completeMatchingFormatIntake(otpSession,result.applicationNumber);
            delete otpSession.receivedOtp;
            delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            activeOtpSessions.delete(jid);
            persistState();
            // The result has already been captured in memory; close both tabs
            // before sending WhatsApp media so a media-send problem cannot
            // leave completed BDRIS tabs open forever.
            await requestExtension(jid,'CLEANUP_SESSION',{
              sessionKey:otpSession.sessionKey,closeApplication:true
            },10000).catch(error=>console.warn('Completed tab cleanup হয়নি:',error.message));
            if(result.screenshot?.length&&!result.preSubmitSent&&!otpSession.previewShotSent)
              await sendImage(jid, result.screenshot, '📄 Submit-এর আগে');
            else if(result.screenshotError&&!otpSession.previewShotSent)
              await send(jid,'OTP Submit-এর আগের আবেদন screenshot তৈরি হয়নি: '+result.screenshotError);
            const person = otpSession.data?.person || {};
            const name = person.nameBn || person.nameEn || [person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ') || '';
            const dob = person.birthDate || '';
            const english = person.nameEn || [person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ');
            const office = otpSession.reviewCommand?.office;
            const zone = office && String(office.address?.area||office.name).match(/(?:অঞ্চল|zone|zon)\s*[-–]?\s*([০-৯0-9]+)/i);
            const officeShort = office ? (zone ? 'Zon-'+normalizeDigits(zone[1]).padStart(2,'0')+
              (office.address?.ward ? '/'+normalizeDigits(office.address.ward).padStart(2,'0') : '') : office.name) : '';
            const officeNameLabel = String(office?.name || otpSession.reviewCommand?.officeLabel || office?.id || '').replace(/\(?\+?(?:880|0)1[0-9\s-]{8,15}\)?/g,'').trim();
            const finalSubmittedMessage = await send(jid, `✅ ${result.applicationNumber || 'BDRIS সফল'}\nনাম: ${name || '-'}\nDOB: ${dob || '-'}\nঅফিস: ${officeNameLabel || '-'}`);
            const finalMessageId=String(finalSubmittedMessage?.key?.id||'');
            if(finalMessageId && result.applicationNumber){submittedApplicationReactionMap.set(finalMessageId,{jid,applicationNumber:result.applicationNumber,nameBn:name,nameEn:english,birthDate:dob,officeLabel:officeShort,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${finalMessageId} → ${result.applicationNumber}`);}
            await activateNextDocumentSession(jid);
          } catch (error) {
            otpSession.state = 'awaiting-otp';
            otpSession.retryReady = true;
            otpSession.lastSubmitError = String(error?.message||'BDRIS Submit ব্যর্থ');
            delete otpSession.receivedOtp;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            const submitError=String(error?.message||'BDRIS Submit ব্যর্থ');
            otpSession.state='awaiting-otp';
            await send(jid, '❌ BDRIS: '+submitError.slice(0,700));
          }
          continue;
        }
      }
      const documentSession = activeDocuments.get(jid);
      if (documentSession && (message.message.imageMessage || message.message.documentMessage)) {
        try { await queueDocument(message, documentSession, jid); }
        catch (e) {
          documentSession.retryReady=true;documentSession.lastSubmitError=String(e?.message||e);applicationSessions.set(documentSession.sessionKey,documentSession);persistState();
          await send(jid, documentSession.lastStageError?.detail && Date.now()-documentSession.lastStageError.at<120000 ? `BDRIS ${documentSession.lastStageError.stage} ধাপে থেমেছে: ${documentSession.lastStageError.detail}` : 'Document নেওয়া যায়নি: ' + e.message);
          if (/BDRIS tab পাওয়া যায়নি|এই JSON-এর BDRIS tab পাওয়া যায়নি|Application tab mapping পাওয়া যায়নি/.test(e.message)) {
            documentSession.state = 'tab-missing';
            applicationSessions.set(documentSession.sessionKey, documentSession);
            activeDocuments.delete(jid);
            persistState();
            await send(jid, `আবেদন ${documentSession.shortId}: tab বন্ধ/পুরোনো হওয়ায় queue থেকে বাদ দেওয়া হয়েছে।`);
            await activateNextDocumentSession(jid);
          }
        }
        continue;
      }
      // V163: quoted document intake. Reply/quote an image/document and type any
      // Bangla/English letter (e.g. হ / a). Treat the QUOTED media exactly like a
      // normally sent document while preserving the existing session/window rules.
      const quotedDocumentRaw=quotedMediaRawOf(message);
      const quotedDocumentAllowed=!!quotedDocumentRaw && isQuotedDocumentTrigger(text) && !!session.preReviewDocuments &&
        ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(session.state);
      if(quotedDocumentAllowed){
        try { await queueFormatCollageImage(quotedDocumentRaw,jid,false,8000); }
        catch(error){ await send(jid,'Quoted Document নেওয়া যায়নি: '+error.message); }
        continue;
      }
      const hasCollageImage=hasImageMedia(message);
      // Office-command flow accepts user documents as soon as the format has been
      // received. They may arrive back-to-back with the format; do not force the
      // user to wait for the later "send documents" prompt. Parent-certificate
      // state is intentionally excluded because that image has a different role.
      const earlyOfficeDocument = !!session.preReviewDocuments &&
        ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(session.state);
      if(hasCollageImage&&(session.state==='collecting-documents'||earlyOfficeDocument)){
        try { await queueFormatCollageImage(message,jid); }
        catch(error){ await send(jid,'Document নেওয়া যায়নি: '+error.message); }
        continue;
      }
      if (session.state === 'json') {
        const formatVerdict=await module.exports.classifyFormatText(text);
        if(!formatVerdict.isFormat){await send(jid,'❌ Strong Regex অনুযায়ী এটি পূর্ণ Format নয়। নতুন Serial তৈরি হয়নি। কারণ: '+formatVerdict.reason);continue;}
        session.raw=text;session.jid=jid;session.formatReceivedAt=session.formatReceivedAt||Date.now();session.formatDob=formatVerdict.dobRaw||'';session.formatRegexMatch=formatVerdict.matched||{};session.formatRecognition='strong-regex';session.formatRecognitionReason=formatVerdict.reason;delete session.formatIntakeError;updateFormatIntake(session,'parsing',{recognition:'strong-regex',recognitionReason:formatVerdict.reason});sessions.set(jid,session);persistState();
        try {
          session.data = JSON.parse(text);
        } catch {
          try {
            await send(jid, 'তথ্যটি Gemini দিয়ে BDRIS JSON-এ রূপান্তর হচ্ছে…');
            const parsed = await reactApplication.requestParser(text,{addressMode:'plain'});
            if(parsed.fallback) await send(jid,'⚠️ API নেই • Local Rules');
            session.data = parsed.result.data;
            console.log(`[PARSER] source=${parsed.result.method || parsed.result.provider || 'gemini'} fallback=${parsed.fallback ? 'rules' : 'no'}`);
            await send(jid, `✅ তথ্য JSON-এ রূপান্তর হয়েছে। নিচের JSON দেখে নিন:\n\n${JSON.stringify(session.data, null, 2)}`);
          } catch (error) {
            session.formatIntakeError=String(error?.message||error);updateFormatIntake(session,'failed',{error:session.formatIntakeError});sessions.set(jid,session);persistState();
            await send(jid, `JSON তৈরি হয়নি: ${error.message}`);
            continue;
          }
        }
        const birthYear=birthYearFromData(session.data);
        session.collageEligible=true;
        if(birthYear>=2000){
          const generated=await sendYearCertificate(jid,session.data);
          if(generated) session.generatedDocumentPath=cacheDocument(generated,birthYear>=2018?'vaccine-card':'certificate');
        }
        sessions.set(jid,session);persistState();
        await persistParsedFormatMapping(jid,session);
        await askMissingParentOrDocuments(jid,session);
        continue;
      }
      if (session.state === 'address') {
        const type = officeType(text);
        if (!type) { await send(jid, 'শুধু লিখুন: জন্মস্থান অথবা স্থায়ী ঠিকানা'); continue; }
        const profileId=availableApplicationProfile(jid);
        if(!profileId){
          await send(jid,`কোনো live Extension Bridge connection পাওয়া যায়নি। যে Chrome profile-এ আবেদন চালাবেন, সেখানে Extension চালু/Reload করুন। Bridge connect হলেই Bot সেটিতেই আবেদন চালাবে।`);
          continue;
        }
        session.data = applyDefaultApplicant(session.data);
        session.sessionKey = crypto.randomUUID();
        session.shortId = session.sessionKey.slice(0, 6).toUpperCase();
        session.jid = jid;
        session.profileId = profileId;
        session.data.officeType = type; session.state = 'waiting-extension'; session.doc = 0; sessions.set(jid, session);
        session.data.__botJid = jid;
        session.data.__botSessionKey = session.sessionKey;
        session.data.__botProfileId = profileId;
        applicationSessions.set(session.sessionKey, session);
        persistState();
        try {
          const layoutProfiles=connectedProfileIds().slice().sort(); const tileSlot=Math.max(0,layoutProfiles.indexOf(session.profileId)); session.data.__tileSlot=tileSlot; session.data.__tileCount=Math.min(3,Math.max(1,layoutProfiles.length)); await requestExtension(jid, 'START_APPLICATION', {sessionKey:session.sessionKey,officeType:type,json:session.data,tileSlot:session.data.__tileSlot,tileCount:session.data.__tileCount},45000);
          await send(jid, `${type === 'BIRTHPLACE' ? 'জন্মস্থান' : 'স্থায়ী ঠিকানা'} নির্বাচন করা হয়েছে। আলাদা Chrome profile-এ Extension-এর কাজ শুরু হচ্ছে।`);
        }catch(error){
          applicationSessions.delete(session.sessionKey);
          session.state='address';session.profileId='';session.sessionKey='';
          persistState();
          await send(jid,'এই Chrome profile-এ আবেদন শুরু হয়নি: '+error.message+' আবার জন্মস্থান অথবা স্থায়ী ঠিকানা লিখুন।');
        }
        continue;
      }
      if (session.state === 'waiting-extension' && /^\/status$/i.test(text)) { await send(jid, 'Extension command-এর অপেক্ষায় আছে।'); continue; }
      if (session.state === 'waiting-extension' && (message.message.imageMessage || message.message.documentMessage)) {
        await send(jid, 'BDRIS Document page এখনো ready হয়নি। “প্রথম Document পাঠান” message আসার পর পাঠান।');
        continue;
      }
    }
  };
  embeddedMessageHandler = handleV153Upsert;
  if (process.env.V153_EMBEDDED !== '1') currentSocket.ev.on('messages.upsert', handleV153Upsert);
  } catch (error) {
    if (socket && generation === whatsappGeneration) socket = null;
    whatsappConnectionState = 'closed';
    console.error('Baileys start failed:', error);
    scheduleWhatsAppReconnect(generation, 5000);
  } finally {
    whatsappStarting = false;
  }
}

process.once('exit', releaseWhatsAppProcessLock);
process.once('SIGINT', () => {
  releaseWhatsAppProcessLock();
  process.exit(0);
});
process.once('SIGTERM', () => {
  releaseWhatsAppProcessLock();
  process.exit(0);
});

reactApplication.startEmbeddedParser()
  .then(()=>reactApplication.reviewSiteUrl({maxWaitMs:0}))
  .then(url=>{if(url)console.log('[PUBLIC REVIEW] pre-warmed and ready: '+url);})
  .catch(error=>console.error('[REACT/PUBLIC REVIEW START ERROR]',error.message));

if (process.env.V153_EMBEDDED !== '1') {
  startWhatsApp().catch(error => console.error('Baileys startup error:', error));
}

let embeddedMessageHandler = null;
module.exports.handleIncomingRaw = async function(message) {
  if (typeof embeddedMessageHandler !== 'function') throw new Error('V153 message handler not ready');
  return embeddedMessageHandler({ messages: [message] });
};

module.exports.startEmbedded = async function(masterTransport) {
  if (!masterTransport || !masterTransport.sock) throw new Error('V5.6 master Baileys socket is not ready');
  // Resolve the CURRENT master socket on every operation. Baileys replaces the
  // socket object after reconnect; retaining the old object causes Connection Closed.
  const raw = masterTransport.sock;
  const sharedSocket = new Proxy(raw, {
    get(_target, prop) {
      const active = masterTransport.sock;
      if (prop === 'sendMessage') return async (...args) => {
        const current = masterTransport.sock;
        if (!current || current.ws?.readyState === 3 || current.ws?.readyState === 2) {
          const error = new Error('WhatsApp connection not ready; message not sent');
          error.code = 'WA_NOT_READY';
          throw error;
        }
        const sent = await current.sendMessage(...args);
        return masterTransport._rememberBotOutbound(sent);
      };
      if (!active) return undefined;
      const value = active[prop];
      return typeof value === 'function' ? value.bind(active) : value;
    }
  });
  return startWhatsApp(sharedSocket);
};

module.exports.classifyFormatText = async function(text) {
  return require('./format-gate').classify(text);
};

module.exports.shouldOwnRawMessage = function(message) {
  try {
    const jid=String(message?.key?.remoteJid||'');
    const text=clean(message?.message?.conversation || message?.message?.extendedTextMessage?.text ||
      message?.message?.imageMessage?.caption || message?.message?.documentMessage?.caption || '');
    const session=sessions.get(jid);
    // Strict identity binding. Legacy/stale sessions do not contain authorizedJid
    // and therefore cannot claim arbitrary messages after restart.
    const authorizationAge=Date.now()-Number(session?.commandStartedAt||0);
    const active=!!session &&
      session.commandAuthorized===true &&
      String(session.authorizedJid||'')===jid &&
      Number(session.commandStartedAt||0)>0 &&
      authorizationAge>=0 && authorizationAge<=6*60*60*1000 &&
      !['idle','completed','cancelled','failed','error','preview-error'].includes(String(session.state||'idle'));

    const ownerGroup=!!groupCommandFor(message);
    if (message?.key?.fromMe && !active && !ownerGroup && !/^\s*\/\S+/u.test(text)) return false;

    const reserved=/^\/(?:আবেদন|abedon|cancel|retry|প্রোফাইল|profiles|verify|verify-done|start-reviewed|otp\s*(?:keper|keeper))(?:\s|$)/iu.test(text);
    let officeSlash=false;
    // Route numeric office shortcuts with any valid suffix before the ordinary-text classifier.
    // The V153 command parser itself validates the office and modifiers.
    if (/^\/\s*[০-৯0-9]{1,2}(?=\s*(?:\/|$))/u.test(text)) officeSlash=true;
    if (!officeSlash && /^\/[^\s]+/u.test(text) && !/^\/(?:make|cancel|বাতিল)(?:\s|$)/iu.test(text)) {
      const officePart=text.slice(1).split('/')[0].trim();
      try { reactApplication.findOffice(officePart); officeSlash=true; } catch (_) {}
    }
    return active || ownerGroup || reserved || officeSlash || (!!message?.message?.reactionMessage && active);
  } catch (_) { return false; }
};
