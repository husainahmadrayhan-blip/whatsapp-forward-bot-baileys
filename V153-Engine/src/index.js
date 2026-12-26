if (process.env.V153_EMBEDDED !== '1' && process.env.V153_ALLOW_STANDALONE_LOGIN !== '1') {
  console.error('[V153 START BLOCKED] V153 is launched by the V5.6 Main Bot as an isolated IPC process. Do not start a second WhatsApp login. For intentional standalone testing only, set V153_ALLOW_STANDALONE_LOGIN=1.');
  process.exit(1);
}

// Capture Bot + embedded V153/Playwright console output to a persistent local log.
const runtimeLog = require('./runtime-log');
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
        if (filename === '.env.example' && !key.startsWith('REACT_PARSER_') && key !== 'USE_REMOTE_REACT') continue;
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
// Local-only policy: public tunnel URL settings are deliberately blank at runtime.
for (const key of ['PUBLIC_URL', 'PUBLIC_REVIEW_URL', 'TUNNEL_URL']) process.env[key] = '';
console.log('[PUBLIC TUNNELS] Cloudflare/localhost.run disabled. Tailscale Funnel serves token Review and password-protected Full React Parser.');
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
const { PlaywrightWorkerClient } = require('./playwright-worker-client');
const { parseParentCertificateText, parentRoleFromCaption } = require('./parent-certificate');
const reactApplication = require('./react-application');
const { createDashboardGateway } = require('./dashboard-gateway');

const HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.BRIDGE_PORT || 8791);
function routeSessionActive(jid, session) {
  const age = Date.now() - Number(session?.commandStartedAt || 0);
  return !!session && session.commandAuthorized === true &&
    String(session.authorizedJid || '') === String(jid || '') &&
    Number(session.commandStartedAt || 0) > 0 && age >= 0 && age <= 6 * 60 * 60 * 1000 &&
    !['idle','completed','cancelled','failed','error','preview-error'].includes(String(session.state || 'idle'));
}
let routePublishingEnabled = false;
function publishRouteState(jid, session) {
  if (!routePublishingEnabled || typeof process.send !== 'function' || !process.connected) return;
  const current = session && sessions.get(jid) === session ? session : null;
  try {
    process.send({ type: 'route-state', jid: String(jid || ''), active: routeSessionActive(jid, current),
      commandStartedAt: Number(current?.commandStartedAt || 0), state: String(current?.state || 'idle') });
  } catch (_) {}
}
const sessions = new Map();
const mapSetSession = Map.prototype.set.bind(sessions);
const mapDeleteSession = Map.prototype.delete.bind(sessions);
const mapClearSessions = Map.prototype.clear.bind(sessions);
const trackedSessionObjects = new WeakSet();
function trackSessionForRouting(jid, value) {
  if (!value || typeof value !== 'object' || trackedSessionObjects.has(value)) return value;
  for (const property of ['state','commandAuthorized','authorizedJid','commandStartedAt']) {
    let current = value[property];
    try {
      Object.defineProperty(value, property, {
        enumerable: true, configurable: true,
        get() { return current; },
        set(next) { current = next; publishRouteState(jid, value); }
      });
    } catch (_) {}
  }
  trackedSessionObjects.add(value);
  return value;
}
sessions.set = function(jid, value) {
  mapSetSession(jid, trackSessionForRouting(String(jid || ''), value));
  publishRouteState(jid, this.get(jid));
  return this;
};
sessions.delete = function(jid) {
  const removed = mapDeleteSession(jid);
  if (removed) publishRouteState(jid, null);
  return removed;
};
sessions.clear = function() {
  const keys = [...this.keys()];
  mapClearSessions();
  for (const jid of keys) publishRouteState(jid, null);
};
const applicationSessions = new Map();
const readyQueues = new Map();
const activeDocuments = new Map();
const activeOtpSessions = new Map();
const userProfileAssignments = new Map();
const profileDisplayNames = new Map();
const profileEmails = new Map();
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
// A document sent during an authorized office-format workflow can also be
// selected by reacting to that exact message. This map is intentionally
// populated only while a command-authorized format/document session is active.
const officeFormatDocumentReactionMap = new Map();
// A reaction can be delivered through both messages.reaction and messages.upsert.
// Lock and consume the exact original chat + target message pair.
const officeFormatDocumentReactionInFlight = new Set();
const officeFormatDocumentReactionConsumed = new Map();
function officeFormatDocumentReactionKey(chatJid, messageId) {
  return `${String(chatJid || '')}::${String(messageId || '')}`;
}
function closeOfficeDocumentIntake(jid,session){
  if(session)session.documentIntakeOpen=false;
  for(const [key,row] of officeFormatDocumentReactionMap){
    if(String(row.jid||row.message?.key?.remoteJid||'')===String(jid||''))officeFormatDocumentReactionMap.delete(key);
  }
}
const submittedApplicationReactionMap = new Map();
let socket;
let whatsappStarting = false;
let whatsappReconnectTimer = null;
let whatsappGeneration = 0;
let whatsappConnectionState = 'closed';
let whatsappLockFd = null;
const uploadLocks = new Map();
// Profiles are queue reservations, not Chrome user-data profiles. Keep more IDs than active browser slots so >8 users can wait safely.
const PLAYWRIGHT_PROFILE_CONFIG = Number(process.env.PLAYWRIGHT_PROFILE_COUNT || 48);
const PLAYWRIGHT_PROFILE_COUNT = Math.max(16, Math.min(60, Number.isFinite(PLAYWRIGHT_PROFILE_CONFIG) ? PLAYWRIGHT_PROFILE_CONFIG : 48));
const PLAYWRIGHT_PROFILE_IDS = Array.from({length: PLAYWRIGHT_PROFILE_COUNT}, (_, i) => {
  const hex = crypto.createHash('sha256').update(`V154-PLAYWRIGHT-PROFILE-${i + 1}`).digest('hex').slice(0, 32);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
});
const playwrightManager = new PlaywrightWorkerClient({ onEvent: async event => {
  const application = applicationSessions.get(event.sessionKey);
  if (event.type === 'BDRIS_SUBMIT_PHASE' && application && !['completed','cancelled','abandoned-on-restart'].includes(application.state)) {
    application.submitPhase = String(event.phase || '');
    application.submitPhaseAt = Number(event.at || Date.now());
    applicationSessions.set(application.sessionKey, application);
    persistState();
  } else if (event.type === 'BDRIS_STAGE_ERROR' && application && !['completed','cancelled','abandoned-on-restart'].includes(application.state)) {
    handleBdrisStageEvent(application, event);
  } else if (event.type === 'BDRIS_FLOW_TRACE' && application) {
    application.lastFlowTrace = Array.isArray(application.lastFlowTrace) ? application.lastFlowTrace : [];
    application.lastFlowTrace.push(event.item || {});
    if (application.lastFlowTrace.length > 30) application.lastFlowTrace.shift();
    applicationSessions.set(application.sessionKey, application);
  } else if (event.type === 'BDRIS_DISPLAY_RESPONSE' && application && !['completed','cancelled','abandoned-on-restart'].includes(application.state)) {
    const item = event.item || {};
    if (String(item.source || '') === 'BDRIS_DISPLAY' && String(item.method || '') === 'DISPLAY') {
      // Forward the actual visible BDRIS message. Do not parse or forward the
      // long API response body; the content bridge only sends rendered DOM text.
      const detail = String(item.message || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const bad = String(item.kind || '') === 'validation-error';
      if (detail && application.jid) {
        Promise.resolve(send(application.jid, `${bad ? '❌ BDRIS Error' : '📩 BDRIS Status'}: ${detail}`))
          .catch(error => console.warn('[BDRIS DISPLAY STATUS SEND]', error?.message || error));
      }
    }
  } else if (event.type === 'BDRIS_DOCUMENT_READY' && application && application.jid) {
    fetch(`http://${HOST}:${PORT}/document-request`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({jid:application.jid, sessionKey:event.sessionKey})}).catch(error => console.warn('[PLAYWRIGHT DOCUMENT READY]', error.message));
  }
}});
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
const VERIFY_OCR_TIMEOUT_MS = Number(process.env.VERIFY_OCR_TIMEOUT_MS || 30000);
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
const userV153SuccessCounts = new Map();
const { IdentityCounts } = require('../../identity_counts');
const sharedIdentityCounts = new IdentityCounts();
const CIRCLED_DIGITS = Array.from({length:10},(_,d)=>String.fromCodePoint(0x30+d,0xFE0F,0x20E3));
function formatCircledSerial(num) {
  const n = Math.max(1, Number(num) || 1);
  return String(n).split('').map(ch => CIRCLED_DIGITS[Number(ch)] || ch).join('');
}
function dhaka3AmCycleKey(ts = Date.now()) {
  // Bangladesh time is UTC+6. A cycle starting at 03:00 AM Dhaka time is 21:00 UTC the previous day.
  const shifted = new Date(Number(ts) + 6 * 3600000 - 3 * 3600000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function normalizeOfficeSuccessKey(raw, officeObj = null) {
  const s = String(raw || '').trim();
  const oid = String(officeObj?.id || officeObj?.code || '').trim();
  const ward = String(officeObj?.address?.ward || '').trim().replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
  if (!s && !oid) return 'OFFICE';
  const m = s.match(/(?:অঞ্চল|zone|zon)\s*[-–—:：]?\s*([০-৯0-9]+)/i);
  if (m) {
    const digits = String(m[1] || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).padStart(2, '0');
    return ward ? `ZONE_${digits}_W${ward}` : `ZONE_${digits}`;
  }
  const base = s || oid;
  return oid && oid !== base ? `${base}__${oid}` : base;
}
function syncV153SuccessFromDisk(cycleKey) {
  try {
    const icPath = path.resolve(__dirname, '..', '..', 'identity_counts.json');
    if (!fs.existsSync(icPath)) return;
    const raw = JSON.parse(fs.readFileSync(icPath, 'utf8'));
    const dayCounts = raw?.days?.[cycleKey]?.counts;
    if (!dayCounts || typeof dayCounts !== 'object') return;
    for (const [fullKey, val] of Object.entries(dayCounts)) {
      if (!fullKey.startsWith('V153_SUCCESS_SERIAL:')) continue;
      const parts = fullKey.split(':');
      const scopePart = parts[1] || 'GLOBAL';
      const jidPart = parts.slice(2).join(':') || '';
      if (!jidPart) continue;
      const mapKey = scopePart && scopePart !== 'GLOBAL' ? `${scopePart}::${jidPart}` : jidPart;
      const diskNum = Number(val || 0);
      if (!Number.isFinite(diskNum) || diskNum <= 0) continue;
      const existing = userV153SuccessCounts.get(mapKey);
      const curCount = (existing && existing.cycleKey === cycleKey) ? Number(existing.count || 0) : 0;
      if (diskNum > curCount) {
        const prevKeys = (existing && existing.cycleKey === cycleKey && Array.isArray(existing.countedSessionKeys)) ? existing.countedSessionKeys : [];
        userV153SuccessCounts.set(mapKey, { cycleKey, count: Math.floor(diskNum), countedSessionKeys: prevKeys });
      }
    }
  } catch (_) {}
}
function persistV153SuccessToDisk(cycleKey, offKey, jidKey, nextVal) {
  try {
    const icPath = path.resolve(__dirname, '..', '..', 'identity_counts.json');
    const lockPath = icPath + '.lock';
    let fd = null;
    for (let attempt = 0; attempt < 200; attempt++) {
      try { fd = fs.openSync(lockPath, 'wx'); break; }
      catch (err) {
        if (err.code !== 'EEXIST') return;
        try { const st = fs.statSync(lockPath); if (Date.now() - st.mtimeMs > 15000) fs.unlinkSync(lockPath); } catch (_) {}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    if (fd === null) return;
    try {
      let data = { days: {} };
      try { if (fs.existsSync(icPath)) data = JSON.parse(fs.readFileSync(icPath, 'utf8')) || { days: {} }; } catch (_) {}
      data.days = data.days && typeof data.days === 'object' ? data.days : {};
      const dayObj = data.days[cycleKey] && typeof data.days[cycleKey] === 'object' ? data.days[cycleKey] : { counts: {}, updatedAt: Date.now() };
      dayObj.counts = dayObj.counts && typeof dayObj.counts === 'object' ? dayObj.counts : {};
      const k = `V153_SUCCESS_SERIAL:${offKey || 'GLOBAL'}:${jidKey}`;
      const existingDisk = Number(dayObj.counts[k] || 0);
      const mergedVal = Math.max(Number.isFinite(existingDisk) ? existingDisk : 0, Number(nextVal || 0));
      dayObj.counts[k] = mergedVal;
      dayObj.updatedAt = Date.now();
      data.days[cycleKey] = dayObj;
      fs.writeFileSync(icPath, JSON.stringify(data, null, 2), 'utf8');
    } finally {
      try { fs.closeSync(fd); } catch (_) {}
      try { fs.unlinkSync(lockPath); } catch (_) {}
    }
  } catch (_) {}
}
function recordUserV153Success(userJid, sessionKey, officeHint = '', officeObj = null) {
  const jidKey = String(userJid || '').trim();
  if (!jidKey) return { count: 0, totalCount: 0, badge: '' };
  const offKey = normalizeOfficeSuccessKey(officeHint, officeObj);
  const key = `${offKey}::${jidKey}`;
  const sk = String(sessionKey || '').trim();
  const cycleKey = dhaka3AmCycleKey(Date.now());
  syncV153SuccessFromDisk(cycleKey);
  const rawEntry = userV153SuccessCounts.get(key);
  const sameCycle = rawEntry && typeof rawEntry === 'object' && rawEntry.cycleKey === cycleKey;
  const prevEntry = sameCycle ? rawEntry : { cycleKey, count: 0, countedSessionKeys: [] };
  const prevCount = Number(prevEntry.count || 0);
  const prevKeys = Array.isArray(prevEntry.countedSessionKeys) ? prevEntry.countedSessionKeys : [];
  if (sk && prevKeys.includes(sk)) {
    return { count: prevCount, totalCount: prevCount, badge: formatCircledSerial(prevCount) };
  }
  const nextCount = prevCount + 1;
  const nextKeys = sk ? [...prevKeys, sk].slice(-500) : prevKeys;
  userV153SuccessCounts.set(key, { cycleKey, count: nextCount, countedSessionKeys: nextKeys });
  persistState();
  persistV153SuccessToDisk(cycleKey, offKey, jidKey, nextCount);
  return { count: nextCount, totalCount: nextCount, badge: formatCircledSerial(nextCount) };
}

function persistState() {
  const payload = {
    sessions: [...sessions],
    applications: [...applicationSessions],
    readyQueues: [...readyQueues],
    activeDocuments: [...activeDocuments].map(([jid, session]) => [jid, session.sessionKey]),
    activeOtpSessions: [...activeOtpSessions].map(([jid, session]) => [jid, session.sessionKey]),
    userProfileAssignments:[...userProfileAssignments],
    profileDisplayNames:[...profileDisplayNames],
    profileEmails:[...profileEmails],
    userV153SuccessCounts:[...userV153SuccessCounts],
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
    for (const [key, value] of saved.applications || []) {
      if((value?.doc||0)<2) value.preparedUploadStarted=false;
      // Preserve active state; startup reattaches the detached Playwright context.
      value.profileLeaseActive = false;
      value.recoveryPending = !['completed','cancelled','abandoned-on-restart'].includes(String(value.state || ''));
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
    const savedProfileNames = new Map(saved.profileDisplayNames || []);
    let profileSlot = 0;
    const migratedProfiles = new Map();
    for (const [jid, oldId] of saved.userProfileAssignments || []) {
      if(!/^[a-f0-9-]{36}$/i.test(oldId)) continue;
      let newId = migratedProfiles.get(oldId);
      if (!newId) {
        newId = PLAYWRIGHT_PROFILE_IDS[profileSlot++];
        if (!newId) continue;
        migratedProfiles.set(oldId, newId);
        const oldName = savedProfileNames.get(oldId);
        if (oldName) profileDisplayNames.set(newId, String(oldName).slice(0,64));
      }
      userProfileAssignments.set(jid, newId);
    }
    for (const [id, name] of savedProfileNames) if(PLAYWRIGHT_PROFILE_IDS.includes(id))profileDisplayNames.set(id,String(name).slice(0,64));
    for (const [id, email] of saved.profileEmails || []) if(/^[a-f0-9-]{36}$/i.test(id))profileEmails.set(id,String(email).trim().toLowerCase().slice(0,120));
    for (const [jid, value] of saved.readyQueues || []) { if((value||[]).length)readyQueues.set(jid,value); }
    for (const [jid, key] of saved.activeDocuments || []) {
      const session = applicationSessions.get(key);
      if (session && session.state !== 'uploaded') activeDocuments.set(jid, session);
    }
    for (const [jid, key] of saved.activeOtpSessions || []) {
      const session = applicationSessions.get(key);
      if (session && /^awaiting-|^submitting-otp$/.test(session.state || '')) activeOtpSessions.set(jid, session);
    }
    const currentCycleKey = dhaka3AmCycleKey(Date.now());
    for (const [userJid, entry] of saved.userV153SuccessCounts || []) {
      if (userJid && entry && typeof entry === 'object') {
        const entryCycleKey = String(entry.cycleKey || '');
        const countVal = entryCycleKey === currentCycleKey ? Number(entry.count || 0) : 0;
        const keysVal = entryCycleKey === currentCycleKey && Array.isArray(entry.countedSessionKeys)
          ? entry.countedSessionKeys.slice(-500)
          : [];
        userV153SuccessCounts.set(String(userJid), {
          cycleKey: currentCycleKey,
          count: countVal,
          countedSessionKeys: keysVal
        });
      }
    }
  } catch (error) { console.warn('Saved Bot state load হয়নি:', error.message); }
}
loadState();

async function abandonPersistedPlaywrightSessions() {
  const active = [...new Map([...applicationSessions.values()].filter(item => item && item.sessionKey && !['completed','cancelled','abandoned-on-restart'].includes(String(item.state || ''))).map(item => [String(item.sessionKey),item])).values()];
  let result = { restored:0, missing:active.length, host:'no-active-applications' };
  try { result = await playwrightManager.restorePersistedSessions(active); }
  catch(error) { console.warn('[V154 SESSION RESTORE] startup recovery failed:',error.message); }
  for (const app of active) {
    const key=String(app.sessionKey);
    const restored=Array.isArray(result.restoredKeys) && result.restoredKeys.includes(key) && result.host==='connected';
    if(restored) {
      app.profileLeaseActive=true; app.recoveryPending=false; app.recoveredAt=Date.now(); app.lastRecoveryError='';
      if(app.jid) {
        if(/^awaiting-|^submitting-otp$/.test(String(app.state||''))) activeOtpSessions.set(app.jid,app);
        else if(!['uploaded','completed','cancelled'].includes(String(app.state||''))) activeDocuments.set(app.jid,app);
      }
      console.log('[V154 SESSION] preserved session='+key.slice(0,8)+' state='+app.state);
    } else {
      app.profileLeaseActive=false; app.recoveryPending=true;
      app.lastRecoveryError=result.host==='unavailable'?'Playwright Browser Host পাওয়া যায়নি; saved state রাখা হয়েছে':'আগের BrowserContext পাওয়া যায়নি; saved state রাখা হয়েছে';
      console.warn('[V154 SESSION] kept recoverable session='+key.slice(0,8)+'; page not found');
    }
    applicationSessions.set(key,app);
  }
  persistState();
  console.log('[V154 SESSION] startup recovery restored='+result.restored+' missing='+result.missing+' host='+result.host+'; active applications are not auto-cancelled');
  return result;
}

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
  // A new office command invalidates every older office-menu reaction for this chat.
  cancelPendingOfficeMenus(jid);
  const cancelledCount=await cancelCurrentWorkflow(jid);
  // Lock this Office command to the connected WhatsApp account. In group chats,
  // remoteJid is shared by every participant, so chat-JID authorization alone
  // is not enough to stop another participant from supplying a different format.
  const commandOwnerJids=[socket?.user?.id,socket?.user?.lid]
    .filter(Boolean).map(value=>String(value).split(':')[0]);
  const next={state:'react-format',reviewCommand:command,suppressCertificate:command.suppressCertificate===true,commandAuthorized:true,authorizedJid:jid,commandOwnerJids,commandStartedAt:Date.now()};sessions.set(jid,next);persistState();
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
  if(/PARENT_180_DAY_INPUT_REQUIRED/.test(detail)){
    if(application.pendingParent180 && Date.now()-Number(application.parent180RequestedAt||0)<2500)return;
    application.pendingParent180=true;
    application.parent180RequestedAt=Date.now();
    applicationSessions.set(application.sessionKey,application);persistState();
    Promise.resolve(send(application.jid,`⚠️ ১৮০ দিনের সমস্যা। নতুন BRN (১৭ ডিজিট), DOB, বাংলা ও ইংরেজি নাম দিন`)).catch(console.warn);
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
    const whatsappIds=Array.isArray(value.whatsappIds)?value.whatsappIds.map(x=>String(x||'').trim()).filter(Boolean):[];
    const groupId=whatsappIds.find(x=>/@g\.us$/i.test(x))||'';
    const number=String(value.number||value.phone||value.whatsapp||value.officeNumber||value.office_number||groupId||'').trim();
    if((id||name)&&number)rows.push({...value,id,name,number,whatsappIds});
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
  const raw=String(v||'').trim();
  // V301: map React preset IDs to their actual office zone numbers.
  const presetMap={'v20-1':7,'v20-2':9,'v20-3':5,'v20-4':3,'v20-5':10,'v20-6':8,'v20-7':1,'v20-8':2,'v20-9':6};
  const preset=presetMap[raw.toLowerCase()];
  if(preset!==undefined)return preset;
  const text=raw.replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
  const m=text.match(/(?:ZON|ZONE|অঞ্চল|region|area)\s*[_-]?\s*(\d{1,2})(?!\d)/i);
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
    /(?:^|[^a-z0-9])(?:zone?|zon|অঞ্চল|জোন|জন|জুন)\s*[-_\/ ]?\s*0?7(?![0-9])/iu.test(value) ||
    /(?:^|[^a-z0-9])(?:zone?|zon|অঞ্চল|জোন|জন|জুন)\s*[-_\/ ]?\s*0?8(?![0-9])/iu.test(value)
  );
}

function resolveReactionOffice(session){
  const rows=currentMainOfficeRegistry();
  const wanted=session?.reviewCommand?.office||{};
  const id=String(wanted.id||'').trim();
  const candidates=[id,wanted.name,wanted.address?.area,session?.officeLabel,session?.officeName,session?.officeId,...(Array.isArray(wanted.keywords)?wanted.keywords:[])].filter(Boolean);
  const validPhone=n=>/^(?:01\d{9}|8801\d{9})$/.test(String(n||'').replace(/\D/g,''));
  const validGroup=row=>{
    const wids=Array.isArray(row?.whatsappIds)?row.whatsappIds:[];
    return /@g\.us$/i.test(String(row?.number||'')) || wids.some(x=>/@g\.us$/i.test(String(x||'')));
  };
  const targetToken=row=>{
    const wids=Array.isArray(row?.whatsappIds)?row.whatsappIds:[];
    const grp=wids.find(x=>/@g\.us$/i.test(String(x||''))) || (/@g\.us$/i.test(String(row?.number||'')) ? String(row.number).trim() : '');
    if(grp) return grp;
    const digits=String(row?.number||'').replace(/\D/g,'');
    return validPhone(digits) ? digits.replace(/^880/,'0') : '';
  };
  const valid=rows.filter(x=>validPhone(x.number)||validGroup(x));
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
  const numbers=[...new Set(matches.map(targetToken).filter(Boolean))];
  console.log('[REACTION OFFICE RESOLVE]',JSON.stringify({wantedId:id,wantedName:wanted.name,registryCount:rows.length,matched:matches.map(x=>x.id||x.name),validNumbers:numbers.length}));
  console.log('[V301 OFFICE MATCH STAGES]',JSON.stringify({exact:exact.map(x=>x.id),candidateZones:[...new Set(candidates.map(officeZoneNumber).filter(x=>x!==null))],matches:matches.map(x=>({id:x.id,name:x.name,last4:String(targetToken(x)).replace(/\D/g,'').slice(-4)})),uniqueNumbers:numbers.length}));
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
// V347: Recover explicit applicant/parent identity labels from raw format to prevent role swaps.
function applyExplicitFormatIdentity(raw,data){
  if(!data||typeof data!=='object'||!data.person||!data.father||!data.mother)return data;
  const lines=String(raw||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const value=(labels)=>{for(const line of lines){for(const label of labels){if(line.toLowerCase().startsWith(label.toLowerCase())){const idx=line.search(/[:：=\-]/);if(idx>=0)return line.slice(idx+1).trim();}}}return '';};
  const digits=s=>String(s||'').replace(/[০-৯]/g,c=>'0123456789'['০১২৩৪৫৬৭৮৯'.indexOf(c)]);
  const split=s=>{const p=String(s||'').trim().split(/\s+/);return p.length>1?[p.slice(0,-1).join(' '),p.at(-1)]:[p[0]||'',''];};
  const bn=value(['নাম বাংলা:','বাংলা নাম:']),en=value(['নাম ইংরেজী:','নাম ইংরেজি:']);
  if(bn){const [a,b]=split(bn);data.person.firstNameBn=a;data.person.lastNameBn=b;}
  if(en){const [a,b]=split(en);data.person.firstNameEn=a;data.person.lastNameEn=b;}
  const dob=value(['জন্ম তারিখ:','জন্মতারিখ:','DOB:','Date of Birth:']);const dm=digits(dob).match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);if(dm){const d=dm[1].padStart(2,'0'),m=dm[2].padStart(2,'0'),y=dm[3];if(Number(d)<=31&&Number(m)<=12&&!String(data.person.birthDate||'').trim())data.person.birthDate=d+'/'+m+'/'+y;}
  const order=value(['সন্তান তম:','সন্তানতম:','Child order:']);const om=digits(order).match(/\d+/);if(om&&Number(om[0])>=1&&Number(om[0])<=20)data.person.childOrder=om[0];
  let role='';for(const line of lines){let v='';if(line.startsWith('পিতা নাম:')||line.startsWith('পিতার নাম:')||line.startsWith('পিতা:')){v=line.slice(line.search(/[:：=\-]/)+1).trim();if(v)data.father.nameBn=v;role='father';continue;}if(line.startsWith('মাতা নাম:')||line.startsWith('মাতার নাম:')||line.startsWith('মাতা:')){v=line.slice(line.search(/[:：=\-]/)+1).trim();if(v)data.mother.nameBn=v;role='mother';continue;}if(role&&(line.startsWith('ইংরেজী:')||line.startsWith('ইংরেজি:')||line.toLowerCase().startsWith('english:'))){v=line.slice(line.search(/[:：=\-]/)+1).trim();if(v)data[role].nameEn=v;role='';}}
  return data;
}async function persistParsedFormatMapping(jid,session){
  // V153 claims active workflows before the native format handler. Persist here
  // after parsing, using only the applicant DOB and original application chat.
  if(!session?.data?.person?.birthDate){console.warn('[V336 FORMAT DOB MISSING]',jid);await send(jid,'⚠️ আবেদনকারীর DOB পাওয়া যায়নি; ডাটাবেজে সেভ হয়নি।');return false;}
  const signature=crypto.createHash('sha256').update(JSON.stringify([session.raw||'',session.data.person.birthDate])).digest('hex').slice(0,16);
  if(session.formatMappingSignature===signature)return true;
  try{
    if(typeof formatMatchRegistrar!=='function')throw new Error('Format database bridge প্রস্তুত নয়');
    session.formatMappingCreatedAt=session.formatMappingCreatedAt||Date.now();
    const record=await formatMatchRegistrar({customerJid:jid,birthDate:session.data.person.birthDate,raw:session.raw||'',createdAt:session.formatMappingCreatedAt,formatSerial:'V153-'+signature});
    if(record?.recordType!=='format')throw new Error('Format database সেভ নিশ্চিত হয়নি');
    session.formatMappingSignature=signature;persistState();
    console.log('[V336 V153 FORMAT MAPPING SAVED]',jid,record.birthDate);
    await send(jid,'ফরম্যাট ও DOB সেভ হয়েছে ✅');
    return true;
  }catch(error){
    console.warn('[V336 FORMAT MAPPING FAILED]',jid,error.message);
    await send(jid,'⚠️ ফরম্যাটের DOB সেভ হয়নি: '+error.message);
    return false;
  }
}

module.exports.repairRecentFormatMappings=async function(verifyGroup){
  for(const [jid,session] of sessions){
    const age=Date.now()-Number(session.commandStartedAt||0);
    if(!session.commandAuthorized||session.authorizedJid!==jid||age<0||age>3*86400000||!session.raw||!session.data?.person?.birthDate||['cancelled','failed','error'].includes(session.state))continue;
    try{
      if(typeof verifyGroup==='function')await verifyGroup(jid);
      session.formatMappingCreatedAt=session.formatMappingCreatedAt||session.commandStartedAt;
      await persistParsedFormatMapping(jid,session);
    }catch(error){console.warn('[V336 FORMAT REPAIR]',jid,error.message);}
  }
};

let walletBillingRegistrar = null;
module.exports.setWalletBillingRegistrar = function(registrar) {
  if (typeof registrar !== 'function') throw new Error('Wallet Billing registrar must be a function');
  walletBillingRegistrar = registrar;
};
async function reserveV153ApplicationWallet(jid, session) {
  if (typeof walletBillingRegistrar !== 'function') throw new Error('Wallet billing service unavailable; submit paused');
  const result = await walletBillingRegistrar({ action: 'reserve', userJid: String(jid || ''), sessionKey: String(session && session.sessionKey || ''), ownerBypassVerified: session?.ownerBypassVerified === true });
  if (!result || !result.ok) { const available = Number(result && result.balance || 0), required = Number(result && result.amount || 5); throw new Error(result && result.message === 'Insufficient wallet balance' ? 'Wallet balance insufficient. Required: Tk ' + required.toFixed(2) + ' | Available: Tk ' + available.toFixed(2) : (result && result.message || 'Wallet account not found; contact admin')); }
  session.walletReservationKey = String(result.reservationKey || ''); if (!session.walletReservationKey) throw new Error('Wallet reservation key missing');
  persistState(); return result;
}
async function commitV153ApplicationWallet(jid, session) {
  const reservationKey = String(session && session.walletReservationKey || ''); if (!reservationKey) throw new Error('Wallet reservation missing');
  const result = await walletBillingRegistrar({ action: 'commit', userJid: String(jid || ''), sessionKey: String(session && session.sessionKey || ''), reservationKey, ownerBypassVerified: session?.ownerBypassVerified === true });
  if (!result || !result.ok) throw new Error(result && result.message || 'Wallet charge settlement failed');
  delete session.walletReservationKey; persistState(); return result;
}
async function releaseV153ApplicationWallet(jid, session, reason) {
  const reservationKey = String(session && session.walletReservationKey || '');
  if (session && session.bdrisSubmitConfirmed) return { ok: true, skipped: true, reason: 'BDRIS submit already confirmed' };
  if (!reservationKey || typeof walletBillingRegistrar !== 'function') return { ok: true, skipped: true };
  const result = await walletBillingRegistrar({ action: 'release', userJid: String(jid || ''), sessionKey: String(session && session.sessionKey || ''), reservationKey, reason: String(reason || 'BDRIS submit not confirmed').slice(0, 300), ownerBypassVerified: session?.ownerBypassVerified === true });
  if (!result || !result.ok) throw new Error(result && result.message || 'Wallet hold release failed');
  delete session.walletReservationKey; persistState(); return result;
}
let officeMatchRegistrar = null;
function registerSubmittedOfficeMapping(row){
  if(typeof officeMatchRegistrar!=='function')throw new Error('Office mapping bridge not attached');
  const person=row.session?.data?.person||{};
  const payload={
    applicationNumber:row.applicationNumber,birthDate:row.birthDate||person.birthDate||'',
    customerJid:row.jid,
    nameBn:row.nameBn||person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' '),
    nameEn:row.nameEn||person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' '),
    officeId:row.officeId||row.session?.reviewCommand?.office?.id||'',
    officeName:row.officeLabel||row.session?.reviewCommand?.office?.name||''
  };
  const finalize=result=>{
    if(String(row.jid||'').endsWith('@g.us')&&String(result?.recordType||'').startsWith('skipped-'))throw new Error('Customer group membership verification pending');
    row.officeMatchRegistered=true;row.officeMatchPolicyVersion=334;
    return result;
  };
  const result=officeMatchRegistrar(payload);
  return result && typeof result.then==='function' ? result.then(finalize) : finalize(result);
}
module.exports.setOfficeMatchRegistrar = function(registrar) {
  if(typeof registrar!=='function')throw new Error('Office match registrar must be a function');
  officeMatchRegistrar=registrar;
  // Repair recent completed handoffs whose old policy incorrectly marked a
  // skipped customer/group registration as successful. Never resend documents.
  let repaired=0;
  const pending=[];
  for(const row of submittedApplicationReactionMap.values()){
    if(row.deliveryStatus!=='completed'||row.officeMatchPolicyVersion===334||Date.now()-Number(row.createdAt||0)>3*86400000)continue;
    try{
      const result=registerSubmittedOfficeMapping(row);
      if(result && typeof result.then==='function') pending.push(result.then(()=>{repaired++;}).catch(error=>console.warn('[V333 MAPPING REPAIR PENDING]',row.applicationNumber,error.message)));
      else repaired++;
    }catch(error){console.warn('[V333 MAPPING REPAIR PENDING]',row.applicationNumber,error.message);}
  }
  const finish=()=>{if(repaired){persistState();console.log('[V333 COMPLETED MAPPINGS RECHECKED]',repaired);}};
  if(pending.length)return Promise.all(pending).then(finish);
  finish();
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
    if(row.deliveryStatus==='completed'){if(row.officeMatchPolicyVersion!==334){await registerSubmittedOfficeMapping(row);persistState();}console.log('[REACTION ALREADY DELIVERED]',id);return true;}
    console.log('[REACTION APPLICATION MATCH]',JSON.stringify({messageId:id,applicationNumber:row.applicationNumber,officeId:row.session?.reviewCommand?.office?.id,documents:(row.documents||[]).length}));
    if(submittedReactionInFlight.has(id)){console.log(`[REACTION DUPLICATE BLOCKED] ${row.applicationNumber} → ${id}`);return true;}
    submittedReactionInFlight.add(id);
    try{
      const office=resolveReactionOffice({...row.session,officeLabel:row.officeLabel,officeName:row.officeName,officeId:row.officeId});
      if(!office)throw new Error('নির্বাচিত Office শনাক্ত হয়নি অথবা একাধিক ভিন্ন Office মিলে গেছে; CMD-এর [V301 OFFICE MATCH STAGES] দেখুন।');
      const rawOfficeTarget=String(office.number||'').trim();
      const target=/@(?:g\.us|lid|c\.us|s\.whatsapp\.net)$/i.test(rawOfficeTarget)
        ? rawOfficeTarget.replace(/@c\.us$/i,'@s.whatsapp.net')
        : ((rawOfficeTarget.replace(/\D/g,'').replace(/^0/,'880'))+'@s.whatsapp.net');
      const person=row.session?.data?.person||{};
      const name=row.nameBn||person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ')||'';
      const english=row.nameEn||person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')||'';
      const dob=row.birthDate||person.birthDate||'';
      const officeLabel=String(row.officeLabel||office.name||office.id||'').replace(/\(?\+?(?:880|0)1[0-9\s-]{8,15}\)?/g,'').trim();
       if(row.officeGlobalSerial==null){
         const rawOff = String(office.id||office.number||target).trim();
         const zm = rawOff.match(/(?:অঞ্চল|zone|zon)\s*[-–—:：]?\s*([০-৯0-9]+)/i);
         const officeSerialKey = zm ? `ZONE_${String(zm[1]||'').replace(/[০-৯]/g, d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d))).padStart(2,'0')}` : rawOff;
         row.officeGlobalSerial=sharedIdentityCounts.increment('OFFICE_APPLICATION_SERIAL',officeSerialKey,'GLOBAL');
         row.officeGlobalSerialReservedAt=Date.now();
         persistState();
       }
      const officeSerialEmoji=String(row.officeGlobalSerial).split('').map(ch=>CIRCLED_DIGITS[Number(ch)]||ch).join('');
      const details=[
        `\uD83C\uDFE2 \u0985\u09ab\u09bf\u09b8 \u09b8\u09bf\u09b0\u09bf\u09df\u09be\u09b2: ${officeSerialEmoji}`,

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
      if(!row.officeMatchRegistered||row.officeMatchPolicyVersion!==334)await registerSubmittedOfficeMapping(row);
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
    // entry.key is the original message being reacted to. reaction.key is
    // the actor's reaction message and must not decide the application owner.
    const targetChat=String(entry.key?.remoteJid || entry.reaction?.key?.remoteJid || '');
    const jid=targetChat;
    if(!jid || !entry.reaction?.text)continue;
    // Only reactions authored by the connected WhatsApp account may select documents.
    if(entry.reaction?.key?.fromMe!==true)continue;
    const targetIds=reactionTargetIds(entry);
    console.log('[V294 REACTION EVENT]',JSON.stringify({jid,targetChat,targetIds,emoji:entry.reaction.text,actorFromMe:true}));
    if(await handleSubmittedApplicationReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Application Office reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleOfficeCommandReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Office command reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleOfficeFormatDocumentReaction(jid,targetIds,entry.reaction.text,targetChat).catch(error=>{send(jid,'Document reaction নেওয়া যায়নি: '+error.message).catch(console.warn);return false;}))continue;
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
async function handleOfficeFormatDocumentReaction(jid,targetIds,reactionText,targetChat=jid){
  // Document selection is intentionally limited to the explicit thumbs-up reaction.
  if(String(reactionText||'').trim()!=='👍')return false;
  const ids=(Array.isArray(targetIds)?targetIds:[targetIds]).filter(Boolean).map(String);
  for(const id of ids){
    const chat=String(targetChat||jid||'');
    const key=officeFormatDocumentReactionKey(chat,id);
    let row=officeFormatDocumentReactionMap.get(key);
    const exactChatMatch=!!row;
    // Baileys may report the same original target under its LID/PN alias.
    // Fall back by the globally unique original message ID, then authorize
    // against the original chat's active application session below.
    if(!row){
      const matches=[...officeFormatDocumentReactionMap.values()].filter(candidate=>String(candidate.messageId||candidate.message?.key?.id||'')===id);
      if(matches.length===1)row=matches[0];
    }
    const consumedAt=officeFormatDocumentReactionConsumed.get(key);
    if(!row && consumedAt && Date.now()-consumedAt<10*60*1000)return true;
    if(!row){
      console.warn('[V153 DOCUMENT REACTION IMAGE NOT FOUND]',JSON.stringify({chat,id,registeredImages:officeFormatDocumentReactionMap.size}));
      continue;
    }

    // Bind by the original image's chat/message pair, not by the reactor's JID.
    const originalChat=String(row.jid||row.message?.key?.remoteJid||'');
    if(chat && originalChat && chat!==originalChat && exactChatMatch)continue;
    const session=sessions.get(originalChat);
    const formatAcknowledgedAt=Number(session?.formatAcknowledgedAt||0);
    const formatReceivedAt=Number(session?.formatReceivedAt||0);
    const valid=session&&session.commandAuthorized===true&&
      String(session.authorizedJid||'')===String(row.authorizedJid||originalChat)&&
      formatAcknowledgedAt>0&&formatAcknowledgedAt>=formatReceivedAt&&
      session.documentIntakeOpen===true&&
      ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(String(session.state||''));
    if(!valid){
      for(const [mapKey,candidate] of officeFormatDocumentReactionMap){
        if(candidate===row)officeFormatDocumentReactionMap.delete(mapKey);
      }
      return false;
    }

    const lockKey=officeFormatDocumentReactionKey(originalChat,id);
    if(officeFormatDocumentReactionInFlight.has(lockKey)||officeFormatDocumentReactionConsumed.has(lockKey))return true;
    officeFormatDocumentReactionInFlight.add(lockKey);
    try{
      await queueFormatCollageImage(row.message,originalChat,false,8000);
      for(const [mapKey,candidate] of officeFormatDocumentReactionMap){
        if(candidate===row)officeFormatDocumentReactionMap.delete(mapKey);
      }
      officeFormatDocumentReactionConsumed.set(lockKey,Date.now());
      const cutoff=Date.now()-10*60*1000;
      for(const [seenKey,seenAt] of officeFormatDocumentReactionConsumed){
        if(Number(seenAt||0)<cutoff)officeFormatDocumentReactionConsumed.delete(seenKey);
      }
      await send(originalChat,'✅ Document reaction গ্রহণ করা হয়েছে।').catch(()=>{});
      return true;
    }finally{
      officeFormatDocumentReactionInFlight.delete(lockKey);
    }
  }
  return false;
}
const clean = value => String(value ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
function quotedMediaRawOf(message){
  const m=unwrapIncomingMessageContent(message?.message||{});
  const ctx=m.extendedTextMessage?.contextInfo||m.imageMessage?.contextInfo||m.documentMessage?.contextInfo||m.videoMessage?.contextInfo||{};
  const q=unwrapIncomingMessageContent(ctx.quotedMessage||{});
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
function unwrapQuotedMessageContent(value){
  let current=value||{};
  // Baileys may wrap quoted messages in ephemeral/view-once/document-caption envelopes.
  for(let depth=0;depth<6;depth++){
    const next=current.ephemeralMessage?.message||
      current.viewOnceMessage?.message||
      current.viewOnceMessageV2?.message||
      current.viewOnceMessageV2Extension?.message||
      current.documentWithCaptionMessage?.message;
    if(!next)break;
    current=next;
  }
  return current;
}
function quotedTextOf(message){
  const m=message?.message||{};
  const ctx=m.extendedTextMessage?.contextInfo||m.imageMessage?.contextInfo||m.documentMessage?.contextInfo||m.videoMessage?.contextInfo||{};
  const q=unwrapQuotedMessageContent(ctx.quotedMessage||{});
  return clean(q.conversation||q.extendedTextMessage?.text||q.imageMessage?.caption||q.documentMessage?.caption||q.videoMessage?.caption||'');
}
function isBanglaEnglishQuoteTrigger(value){
  // A single Bangla or English letter is enough; @Bot mention is NOT required.
  return /[A-Za-z\u0980-\u09FF]/u.test(String(value||''));
}
// FORMAT FLOW RULES 1–3 also apply to a quoted Format accepted by a command.
async function ingestQuotedFormatAfterCommand(jid, raw){
  const text=clean(raw||''); if(!text)return false;
  const session=sessions.get(jid); if(!session||session.state!=='react-format')return false;
  const verdict=await module.exports.classifyFormatText(text);
  if(!verdict.isFormat){await send(jid,'এই quoted message-টি Format condition পূরণ করেনি: '+verdict.reason);return false;}
  session.raw=text; session.preReviewDocuments=true; session.collageEligible=true;
  session.formatReceivedAt=Date.now();session.formatAcknowledgedAt=0;
  session.state='collecting-documents'; session.documentIntakeOpen=false; session.parserPending=true; session.formatDob=verdict.dobRaw||''; sessions.set(jid,session);persistState();
  await send(jid,'📋 ফরম্যাট ✓');
  // Same acknowledgement boundary as the direct-format path.
  session.formatAcknowledgedAt=Date.now();session.documentIntakeOpen=true;sessions.set(jid,session);persistState();
  try{
    const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
    if(parsed.fallback) await send(jid,'⚠️ API নেই • Local Rules');
    session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
    await askMissingParentOrDocuments(jid,session);
  }catch(error){session.parserPending=false;sessions.set(jid,session);persistState();await send(jid,'❌ Parse ত্রুটি: '+error.message);}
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
    // Keep local card generation independent from WhatsApp group delivery.
    // Baileys may temporarily fail to fetch group metadata; that must not
    // discard a valid image or block the following React/BDRIS review.
    const caption = english ? `???? ????? ? ??????? ${year}` : `???????????? ? ??????? ${year}`;
    let delivered = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await sendImage(jid, image, caption);
        delivered = true;
        console.log(`[V153 CERTIFICATE] image delivered jid=${jid} attempt=${attempt}`);
        break;
      } catch (deliveryError) {
        console.error(`[V153 CERTIFICATE] image delivery attempt ${attempt}/3 failed jid=${jid}:`, deliveryError?.message || deliveryError);
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1200));
      }
    }
    if (!delivered) {
      console.error(`[V153 CERTIFICATE] image rendered locally; WhatsApp delivery failed after 3 attempts jid=${jid}; continuing React review`);
    }
    return image;
  } catch (error) {
    console.error('Certificate render error:', error);
    try {
      await send(jid, '????????/???? ????? ???? ??? ?????: ' + error.message);
    } catch (notifyError) {
      console.error('[V153 CERTIFICATE] render-failure notification also failed:', notifyError?.message || notifyError);
    }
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
        if(parsed.fallback) await send(jid,'⚠️ API নেই • Local Rules');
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
  const activeFormatSession=sessions.get(jid);
  if(mediaId&&activeFormatSession?.preReviewDocuments&&Array.isArray(activeFormatSession.officeFormatDocumentMessageIds)&&activeFormatSession.officeFormatDocumentMessageIds.includes(mediaId)){
    await send(jid,'এই Document আগে নেওয়া হয়েছে—duplicate বাদ দেওয়া হয়েছে.');return;
  }
  if(mediaId&&queue.mediaIds.includes(mediaId)){await send(jid,'এই Document আগে নেওয়া হয়েছে—duplicate বাদ দেওয়া হয়েছে।');return;}
  if(queue.buffers.length>=6){
    await send(jid,'একটি collage-এ সর্বোচ্চ ৬টি ছবি নেওয়া যাবে।');
    return;
  }
  queue.buffers.push(buffer);
  if(mediaId){
    queue.mediaIds.push(mediaId);
    if(activeFormatSession?.preReviewDocuments){
      activeFormatSession.officeFormatDocumentMessageIds??=[];
      activeFormatSession.officeFormatDocumentMessageIds.push(mediaId);
      activeFormatSession.officeFormatDocumentMessageIds=activeFormatSession.officeFormatDocumentMessageIds.slice(-40);
      sessions.set(jid,activeFormatSession);persistState();
    }
  }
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
    return text.split(/[,ØŒï¼Œ]/).map(part=>part.trim()).filter(Boolean).filter(part=>{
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
  const vowels={'া':'a','ি':'i','৬':'i','ু':'u','ূ':'u','৒':'ri','ে':'e','ৈ':'oi','ো':'o','ৌ':'ou'};
  const letters={'অ':'O','আ':'A','ই':'I','ঈ':'I','উ':'U','ঊ':'U','এ':'E','ঐ':'Oi','ও':'O','ঔ':'Ou','ক':'k','খ':'kh','গ':'g','ঘ':'gh','ঙ':'ng','চ':'ch','ছ':'chh','জ':'j','ঝ':'jh','ঞ':'n','ট':'t','ঠ':'th','ড':'d','ঢ':'dh','ণ':'n','ত':'t','থ':'th','দ':'d','ধ':'dh','ন':'n','প':'p','ফ':'f','ব':'b','ভ':'bh','ম':'m','য':'j','য়':'y','র':'r','ল':'l','শ':'sh','ষ':'sh','স':'s','হ':'h','ড়':'r','ঢ়':'rh','ং':'ng','঒':'h','ঁ':'n'};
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
    const parts=String(bn).split(/[,ØŒï¼Œ]/).map(x=>x.trim()).filter(Boolean);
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
  const split=v=>String(v||'').split(/[,ØŒï¼Œ]/).map(x=>x.trim()).filter(Boolean);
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
  const ascii = toAsciiDigits(String(rawText || ''));
  const brnMatch = ascii.match(/(?<!\d)(\d{17})(?!\d)/);
  const brn = brnMatch ? brnMatch[1] : '';

  const monthMap = {
    january: '01', jan: '01', 'জানুয়ারি': '01', 'জানুয়ারি': '01', 'জানুয়ারী': '01', 'জানুয়ারী': '01',
    february: '02', feb: '02', 'ফেব্রুয়ারি': '02', 'ফেব্রুয়ারি': '02', 'ফেব্রুয়ারী': '02', 'ফেব্রুয়ারী': '02',
    march: '03', mar: '03', 'মার্চ': '03',
    april: '04', apr: '04', 'এপ্রিল': '04',
    may: '05', 'মে': '05',
    june: '06', jun: '06', 'জুন': '06',
    july: '07', jul: '07', 'জুলাই': '07',
    august: '08', aug: '08', 'আগস্ট': '08', 'অগাস্ট': '08',
    september: '09', sept: '09', sep: '09', 'সেপ্টেম্বর': '09', 'সেপ্টেম্বার': '09',
    october: '10', oct: '10', 'অক্টোবর': '10',
    november: '11', nov: '11', 'নভেম্বর': '11',
    december: '12', dec: '12', 'ডিসেম্বর': '12'
  };

  let birthDate = '';
  let m = ascii.match(/(?<!\d)(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*((?:19|20)\d{2})(?!\d)/);
  if (m) {
    birthDate = `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`;
  }

  if (!birthDate) {
    m = ascii.match(/(?<!\d)((?:19|20)\d{2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{1,2})(?!\d)/);
    if (m) {
      birthDate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    }
  }

  if (!birthDate) {
    m = ascii.match(/(?<!\d)(\d{1,2})\s+([A-Za-z\u0980-\u09ff]+)\s+((?:19|20)\d{2})(?!\d)/i);
    if (m) {
      const mm = monthMap[String(m[2]).toLowerCase()];
      if (mm) birthDate = `${m[1].padStart(2, '0')}/${mm}/${m[3]}`;
    }
  }

  return { brn, birthDate };
}
async function askMissingParentOrDocuments(jid,session){
  const role=nextMissingParent(session.data);
  if(role){session.state='waiting-parent-certificate';session.pendingParentRole=role;sessions.set(jid,session);persistState();
    await send(jid,`${role==='father'?'পিতার':'মাতার'} ১৭ সংখ্যার জন্ম নিবন্ধন নম্বর/জন্মতারিখ ফরম্যাটে নেই। এখন ${role==='father'?'পিতার':'মাতার'} জন্ম নিবন্ধনের পরিষ্কার ছবি অথবা ১৭ ডিজিট BRN ও জন্মতারিখ (DD/MM/YYYY) টেক্সটে পাঠান।`);return true;}
  session.state='collecting-documents';session.documentIntakeOpen=true;sessions.set(jid,session);persistState();
  await send(jid,'📎 ডকু (৬টি)');return false;
}
function unwrapIncomingMessageContent(value){
  let current=value||{};
  // WhatsApp/Baileys can wrap images in ephemeral or view-once envelopes.
  for(let depth=0;depth<6;depth++){
    const next=current.ephemeralMessage?.message||
      current.viewOnceMessage?.message||
      current.viewOnceMessageV2?.message||
      current.viewOnceMessageV2Extension?.message||
      current.documentWithCaptionMessage?.message;
    if(!next)break;
    current=next;
  }
  return current;
}
function hasImageMedia(message) {
  const content=unwrapIncomingMessageContent(message?.message||{});
  if(content.imageMessage) return true;
  const doc=content.documentMessage;
  return !!doc && /^image\//i.test(String(doc.mimetype||''));
}

// Separate image registry listener: deliberately does NOT call markIncomingOnce(),
// because the Master Router may already have consumed that shared dedupe key.
function handleOfficeDocumentImageRegistryUpsert({messages}={}) {
  for(const message of messages||[]){
    if(!message?.message || message.message.reactionMessage || !hasImageMedia(message))continue;
    const id=String(message.key?.id||'');
    const jid=String(message.key?.remoteJid||'');
    if(!id||!jid)continue;
    // Do not register images generated by this bot itself; manually sent images
    // from the connected account remain eligible like images from other senders.
    if(message.key?.fromMe===true && botSentMessageIds.has(id))continue;
    const session=sessions.get(jid);
    const state=String(session?.state||'');
    const formatAcknowledgedAt=Number(session?.formatAcknowledgedAt||0);
    const formatReceivedAt=Number(session?.formatReceivedAt||0);
    const active=!!session && session.commandAuthorized===true &&
      (!session.authorizedJid || String(session.authorizedJid)===jid) &&
      formatAcknowledgedAt>0 && formatAcknowledgedAt>=formatReceivedAt &&
      session.documentIntakeOpen===true &&
      ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(state);
    if(!active){
      console.log('[V153 DOCUMENT IMAGE SKIPPED]',JSON.stringify({chat:jid,messageId:id,reason:'intake_not_active',state,intakeOpen:session?.documentIntakeOpen===true,authorized:session?.commandAuthorized===true}));
      continue;
    }
    const registryKey=officeFormatDocumentReactionKey(jid,id);
    officeFormatDocumentReactionMap.set(registryKey,{
      jid,message,messageId:id,
      authorizedJid:String(session.authorizedJid||jid),
      commandStartedAt:Number(session.commandStartedAt||0),
      createdAt:Date.now()
    });
    console.log('[V153 DOCUMENT IMAGE REGISTERED]',JSON.stringify({chat:jid,messageId:id,senderFromMe:message.key?.fromMe===true,state,intakeOpen:true}));
    const expiry=Date.now()-24*60*60*1000;
    for(const [key,row] of officeFormatDocumentReactionMap)if(Number(row.createdAt||0)<expiry)officeFormatDocumentReactionMap.delete(key);
  }
}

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
  for(const [id,row] of officeFormatDocumentReactionMap){if(row?.jid===jid)officeFormatDocumentReactionMap.delete(id);}
  activeOtpSessions.delete(jid);
  readyQueues.delete(jid);
  const collageQueue=formatCollageQueues.get(jid);
  if(collageQueue?.timer) clearTimeout(collageQueue.timer);
  for(const file of collageQueue?.paths||[]) fs.unlink(file,()=>{});
  formatCollageQueues.delete(jid);
  const workflowSession=sessions.get(jid);
  if(workflowSession?.generatedDocumentPath) fs.unlink(workflowSession.generatedDocumentPath,()=>{});
  for (let index = commands.length - 1; index >= 0; index -= 1) {
    if (commands[index]?.target === jid) commands.splice(index, 1);
  }
  persistState();

  // Playwright-owned tabs must also close when CDP port 9222 is unavailable.
  for(const item of cancelled){
    const files=[...(item.preparedDocuments||[]).map(doc=>doc?.file),item.generatedDocumentPath].filter(Boolean);
    for(const file of new Set(files)) fs.unlink(file,()=>{});
    await requestPlaywright(jid,'CLEANUP_SESSION',{sessionKey:item.sessionKey,closeApplication:true},10000).catch(()=>{});
  }

  if (!cancelled.length) return 0;
  return cancelled.length;
}

async function openPreviewAndSendScreenshot(jid, sessionKey, targetId) {
  const session = applicationSessions.get(sessionKey);
  const year = Number(String(session?.data?.person?.birthDate || '').split(/[\/-]/).pop());
  const relation = year && year <= 2007 ? 'SELF' : 'OTHERS';
  const result = await requestPlaywright(jid, 'FINALIZE_PREVIEW', {sessionKey, relation}, 150000);
  if (!result?.previewOpened) throw new Error('Playwright Preview page খোলেনি');
  const shot = result.screenshot ? Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/, ''), 'base64') : Buffer.alloc(0);
  if (!shot.length) throw new Error('BDRIS Preview খুলেছে কিন্তু final screenshot পাওয়া যায়নি: ' + (result.screenshotError || 'Playwright capture ব্যর্থ'));
  if (result.screenshotPath && session) { session.previewScreenshotPath = result.screenshotPath; applicationSessions.set(sessionKey, session); persistState(); }
  const sent = await sendImage(jid, shot, 'BDRIS শেষ পেজ • OTP পাঠানোর আগের পূর্ণ আবেদন তথ্য');
  if (!sent?.key?.id) throw new Error('BDRIS Preview screenshot WhatsApp-এ পাঠানো নিশ্চিত হয়নি');
  console.log('[BDRIS PREVIEW] Playwright final screenshot sent before OTP request');
  return {targetId:'', shotSent:true};
}

const normalizeDigits = value => String(value || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');
const toAsciiDigits = value => String(value || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));

function __stripOtpPageBoilerplate(v) {
  const raw = String(v || '');
  const m = raw.match(/msgEl\.textContent\s*=\s*"((?:[^"\\]|\\.)*)"/i);
  let toast = '';
  if (m && m[1]) {
    try { toast = JSON.parse('"' + m[1] + '"').trim(); }
    catch (_) { toast = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim(); }
  }
  const stMatch = raw.match(/OTP\s*Procedure\s*Finished\s*\(HTTP\s*\d+\)/i);
  const st = stMatch ? stMatch[0] : '';
  const cleaned = raw
    .replace(/Secure\s*OTP\s*Sender|Secure\s*gateway|Identity\s*verification|Verify\s*with\s*a\s*secure\s*OTP\.?|Verify\s*with\s*a|secure\s*OTP\.?|Enter\s*your\s*Bangladeshi\s*mobile\s*number\s*to\s*receive\s*a\s*one-time\s*verification\s*code\.?|Mobile\s*number|11\s*digits|\+88|Send\s*verification\s*code|Protected\s*verification[^\r\n]*|Your\s*number\s*stays\s*private/gi, ' ')
    .replace(/[ \t]+/g, ' ').trim();
  if (toast) return toast + (st ? '\n' + st : '');
  return cleaned || st || 'UDC রেসপন্স পাওয়া যায়নি';
}

const DEFAULT_SHARED_KEEPER_JSON = {
  person: {
    firstNameBn: "জাতসগবস",
    lastNameBn: "মোল্লা'''''",
    firstNameEn: " Uahha",
    lastNameEn: "MOLLAkskskk''''",
    birthDate: "25/08/1911",
    childOrder: "8",
    gender: "MALE"
  },
  father: { brn: "", birthDate: "", nameBn: "মিরহাব সেন'", nameEn: "Jsjsjns", nid: "", passport: "", nationality: "1" },
  mother: { brn: "", birthDate: "", nameBn: "মালে", nameEn: "Jshsbbs", nid: "", passport: "", nationality: "1" },
  birthPlace: { country: "1", division: "ঢাকা বিভাগ", district: "নারায়ণগঞ্জ", upazila: "আড়াইহাজার", postOfficeBn: "চৈতনকান্দা", postOfficeEn: "COITONKANDA", postCode: "1450", villageBn: "দয়াকান্দা", villageEn: "DOYA KANDA", union: "আড়াইহাজার পৌরসভা", ward: "1" },
  permanentAddress: { country: "1", division: "ঢাকা", district: "ঢাকা", upazila: "ঢাকা দক্ষিণ সিটি কর্পোরেশন", union: "", ward: "৭৩", area: "অঞ্চল - ৭", postOfficeBn: "বাসাবো-১২১৪", postOfficeEn: "Basabo-1214", villageBn: "দক্ষিণগাঁও", villageEn: "Dakhingaon", houseRoadBn: "", houseRoadEn: "", postCode: "1214" },
  presentAddress: { country: "1", division: "ঢাকা", district: "ঢাকা", upazila: "ঢাকা দক্ষিণ সিটি কর্পোরেশন", union: "", ward: "৭৩", area: "অঞ্চল - ৭", postOfficeBn: "বাসাবো-১২১৪", postOfficeEn: "Basabo-1214", villageBn: "দক্ষিণগাঁও", villageEn: "Dakhingaon", houseRoadBn: "", houseRoadEn: "", postCode: "1214" },
  applicant: { relation: "SELF" },
  officeType: "PERMANENT",
  __botJid: "15990649786380@lid",
  __botSessionKey: "582e8478-8dbb-4d01-a719-5928ac1c8873",
  __botProfileId: "718a7405-1549-4346-af76-c9ffa2baaa14",
  __nameModifier: { kind: "legacy-apostrophe", target: "AUTO" },
  __tileSlot: 20,
  __tileCount: 3
};

function shortOtpError(error){
  const message=String(error?.message||'').replace(/^\[(?:UDC_OTP_RESPONSE|BDRIS_CSRF_OTP)\]\s*/,'').trim();
  console.warn('[OTP SEND ERROR]',message);
  return message || 'UDC রেসপন্স পাওয়া যায়নি';
}

async function ensureKeeperSession({ sessionKey, json, raw = '', officeType = 'PERMANENT' } = {}) {
  const key = String(sessionKey || '').trim() || DEFAULT_SHARED_KEEPER_JSON.__botSessionKey;
  const payloadJson = json && typeof json === 'object' ? json : DEFAULT_SHARED_KEEPER_JSON;
  return playwrightManager.ensureKeeperSession({ sessionKey: key, json: payloadJson, raw, officeType });
}

async function sendOtpForSession(session, phone) {
  const source = DEFAULT_SHARED_KEEPER_JSON;
  const sessionKey = source.__botSessionKey || '582e8478-8dbb-4d01-a719-5928ac1c8873';
  const applicant = source.applicant || {};
  await ensureKeeperSession({
    sessionKey,
    json: source,
    officeType: source.officeType || 'PERMANENT'
  });
  const otpContext = {
    relation: applicant.relation || 'SELF',
    applicantName: applicant.name || source.person?.nameEn || [source.person?.firstNameEn, source.person?.lastNameEn].filter(Boolean).join(' '),
    applicantBrn: applicant.brn || '',
    applicantDob: applicant.dob || '',
    officeAddressType: source.officeType || 'PERMANENT',
    personNameBn: source.person?.nameBn || [source.person?.firstNameBn, source.person?.lastNameBn].filter(Boolean).join(' '),
    personNameEn: source.person?.nameEn || [source.person?.firstNameEn, source.person?.lastNameEn].filter(Boolean).join(' '),
    fatherNameEn: source.father?.nameEn || '',
    motherNameEn: source.mother?.nameEn || ''
  };
  const result = await requestPlaywright(session?.jid || source.__botJid, 'SEND_OTP', {
    sessionKey,
    phone,
    otpContext,
    csrfTokenMode: true
  }, 45000);
  if (!result?.ok) {
    const detail = String(result?.message || result?.responseText || 'OTP response পাওয়া যায়নি').slice(0, 500);
    const error = new Error(`[BDRIS_CSRF_OTP] ${detail}`);
    if (result?.httpStatus) error.httpStatus = result.httpStatus;
    if (result?.code) error.code = result.code;
    if (result?.screenshot) error.udcScreenshot = result.screenshot;
    throw error;
  }
  const cleanPhone = normalizeDigits(phone);
  const rawUdc = String(result?.message || result?.responseText || '').trim();
  result.udcReplyText = rawUdc ? ('📱 নম্বর: ' + cleanPhone + '\n' + rawUdc) : '';
  return result;
}

async function submitOtpAndReadResult(session, otp, beforeSubmit) {
  let preSubmitSent = false;
  const submitMayAlreadyHaveBeenClicked = session.state === 'submitting-otp' && ['clicking','clicked'].includes(String(session.submitPhase || ''));
  if (beforeSubmit && !submitMayAlreadyHaveBeenClicked) {
    try {
      const prepared = await requestPlaywright(session.jid, 'PREPARE_OTP_SCREENSHOT', {sessionKey:session.sessionKey, otp, phone:session.phone}, 30000);
      const image = prepared.screenshot ? Buffer.from(String(prepared.screenshot).replace(/^data:image\/png;base64,/,''), 'base64') : Buffer.alloc(0);
      if (image.length) { await beforeSubmit(image); preSubmitSent = true; }
    } catch (error) { console.warn('[PLAYWRIGHT PRE-SUBMIT SCREENSHOT]', error.message); }
  }
  const result = await requestPlaywright(session.jid, 'SUBMIT_OTP', {sessionKey:session.sessionKey, otp, phone:session.phone}, 30000);
  const screenshot = result.screenshot ? Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/,''), 'base64') : Buffer.alloc(0);
  return {applicationNumber:result.applicationNumber||'', serverMessage:result.serverMessage||'BDRIS আবেদন গ্রহণ করেছে', status:result.status||'success', addresses:result.addresses||{}, screenshot, screenshotPath:result.screenshotPath||'', screenshotError:result.screenshotError||'', preSubmitSent, targetId:''};
}

function officeType(text) {
  const v = clean(text).toLowerCase().replace(/\s+/g, '');
  if (/জন্মস্থান|জন্ম|birthplace|birth/.test(v)) return 'BIRTHPLACE';
  if (/স্থায়ী|স্থায়ী|permanent/.test(v)) return 'PERMANENT';
  return '';
}

async function startManualOtpKeeper(jid){
  const candidates=[...applicationSessions.values()]
    .filter(x=>x&&x.jid===jid&&!['completed','cancelled','abandoned-on-restart'].includes(x.state))
    .sort((a,b)=>(b.otpReadyAt||b.createdAt||0)-(a.otpReadyAt||a.createdAt||0));
  const session=candidates.find(x=>x.state==='preview-error')||candidates[0];
  if(!session){await send(jid,'/Otp Keper চালানোর মতো কোনো pending আবেদন পাওয়া যায়নি।');return;}
  await requestPlaywright(jid,'CREATE_MANUAL_OTP_KEEPER',{sessionKey:session.sessionKey},60000);
  delete session.otpKeeperData;
  session.manualOtpKeeperActive=true;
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
  // Upload is Playwright-owned for every user, with the sessionKey selecting
  // that user's exact tab. The old CDP branch hard-coded 41/40 and bypassed
  // the Playwright's actual 31/30 vs 41/40 document-type detection.
  const ext = path.extname(name).toLowerCase();
  const mimeType = ext === '.png' ? 'image/png' : ext === '.pdf' ? 'application/pdf' : 'image/jpeg';
  await requestPlaywright(jid, 'UPLOAD_FILE', {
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
        await send(jid, `🔐 ${session.shortId || ''}: নম্বর দিন`);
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
  closeOfficeDocumentIntake(jid,session);
  if(!session.reviewApproved){await send(jid,'আগে WhatsApp review ছবিতে reaction দিন অথবা React লিংকে তথ্য যাচাই করে সম্মতি দিন।');return;}
  const type=reactApplication.officeTypeForCommand(session.reviewCommand);
  // V100 STRICT PROFILE LEASE: every application must reserve one FREE
  // Playwright session before START_APPLICATION is sent. Never put an unbound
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
  // to Playwright, so Playwright does not have to invent/recover the suffix.
  session.data=restoreThreeAddressOfficeSelection(session,session.data,'before-playwright');
  session.data=applyDefaultApplicant(session.data);
  if(session.reviewCommand?.nameModifier){
    session.data=reactApplication.applyNameModifier(session.data,session.reviewCommand.nameModifier);
  }
  session.sessionKey=crypto.randomUUID();session.shortId=session.sessionKey.slice(0,6).toUpperCase();
  console.log(`[V153 START REVIEWED] session allocated id=${session.shortId} profile=${profileId} mode=${session.reviewCommand?.mode||'unknown'}`);
  session.jid=jid;session.profileId=profileId;session.profileLeaseActive=true;session.data.officeType=type;
  session.state='waiting-playwright';session.doc=0;
  session.data.__botJid=jid;session.data.__botSessionKey=session.sessionKey;session.data.__botProfileId=profileId;
  // V127: carry the selector as metadata so Playwright can enforce the exact suffix at the final DOM boundary.
  session.data.__nameModifier=session.reviewCommand?.nameModifier ? structuredClone(session.reviewCommand.nameModifier) : null;
  sessions.set(jid,session);applicationSessions.set(session.sessionKey,session);persistState();
  try{
    const layoutProfiles=connectedProfileIds().slice().sort();
    const tileSlot=Math.max(0,layoutProfiles.indexOf(profileId));
    session.data.__tileSlot=tileSlot; session.data.__tileCount=Math.min(3,Math.max(1,layoutProfiles.length));
    // Final JSON guard: re-apply once more on the exact object serialized to Playwright.
    // JSON.stringify/parse preserves U+00AD, so the payload itself now contains the mark.
    const finalJsonForPlaywright=session.reviewCommand?.nameModifier
      ? reactApplication.applyNameModifier(session.data,session.reviewCommand.nameModifier)
      : structuredClone(session.data);
    finalJsonForPlaywright.__nameModifier=session.data.__nameModifier;
    session.data=finalJsonForPlaywright; persistState();
    console.log(`[V153 START REVIEWED] calling Playwright id=${session.shortId} sessionKey=${session.sessionKey.slice(0,8)}`);
    const started = await requestPlaywright(jid,'START_APPLICATION',{sessionKey:session.sessionKey,officeType:type,json:finalJsonForPlaywright,raw:session.raw||'',tileSlot:session.data.__tileSlot,tileCount:session.data.__tileCount},180000);
    console.log(`[V153 START REVIEWED] Playwright returned id=${session.shortId} result=${JSON.stringify(started)}`);
    if (started?.queued) {
      await send(jid, `⏳ আবেদন Queue-তে রাখা হয়েছে। আপনার অবস্থান ${bnNumber(started.queuePosition)}। আগের আবেদনগুলোর জায়গা খালি হলেই স্বয়ংক্রিয়ভাবে শুরু হবে।`);
    }
  }catch(error){
    console.error(`[V153 START REVIEWED] failed id=${session.shortId||'n/a'}:`, error?.stack || error?.message || error);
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
  // screenshot message do we obtain/deliver the Tailscale Review URL. This task is
  // detached so a slow Tailscale connection never blocks reactions/application.
  void (async()=>{
    // Retry Tailscale readiness for up to 5 minutes; review/application
    // processing remains detached and is never blocked by tunnel recovery.
    const deadline=Date.now()+300000;
    let reviewBase='';
    while(Date.now()<deadline && !reviewBase){
      try{ reviewBase=await reactApplication.reviewSiteUrl({maxWaitMs:7000}); }
      catch(error){ console.warn('[TAILSCALE REVIEW] post-screenshot retry:',error.message); }
      if(!reviewBase) await new Promise(resolve=>setTimeout(resolve,2000));
    }
    if(reviewBase){
      await send(jid,`🔗 তথ্য যাচাই/সংশোধন: ${reviewBase}/?review=${encodeURIComponent(review.token)}${session.reviewCommand?.mode==='birthPresent'?'&copyPermanent=1':''}
সম্মতিতে টিক দিলে আবেদন শুরু হবে।`).catch(()=>{});
    }else{
      console.warn('[TAILSCALE REVIEW] HTTPS URL was not ready within 5 minutes; local review remains available. Check Tailscale login/Funnel permissions.');
    }
  })();
}

async function restartReviewedApplication(jid,session,reason='retry'){
  if(!session?.data?.person)throw new Error('আবেদনের JSON পাওয়া যায়নি');
  const oldKey=session.sessionKey;
  // Stop the old browser tab but deliberately retain the JSON and cached documents.
  if(oldKey)await requestPlaywright(jid,'CLEANUP_SESSION',{sessionKey:oldKey,closeApplication:true},15000).catch(error=>console.warn('[RETRY] old tab cleanup:',error.message));
  activeOtpSessions.delete(jid);activeDocuments.delete(jid);
  if(oldKey)applicationSessions.delete(oldKey);
  session.profileLeaseActive=false;session.profileId='';session.sessionKey='';
  session.state='address';session.reviewApproved=true;session.retryReady=false;session.doc=0;
  session.preReviewDocuments=Array.isArray(session.preparedDocuments)&&session.preparedDocuments.length>0;
  session.retryReviewInFlight=false;session.retryRestartInFlight=false;
  delete session.retryReviewToken;delete session.retryReviewImageId;delete session.retryReviewCreatedAt;delete session.retryReviewOriginalData;
  delete session.receivedOtp;delete session.otpExpiresAt;delete session.targetId;
  if((!Array.isArray(session.preparedDocuments)||!session.preparedDocuments.length)&&Array.isArray(session.retryDocuments)){
    session.preparedDocuments=session.retryDocuments.filter(item=>item?.file&&fs.existsSync(item.file)).sort((a,b)=>a.index-b.index).map(item=>({file:item.file,name:item.name||path.basename(item.file)}));
  }
  if((!Array.isArray(session.preparedDocuments)||!session.preparedDocuments.length)&&Array.isArray(session.reactionDocumentFiles)){
    session.preparedDocuments=session.reactionDocumentFiles.filter(file=>typeof file==='string'&&fs.existsSync(file)).map(file=>({file,name:path.basename(file)}));
  }
  session.preReviewDocuments=Array.isArray(session.preparedDocuments)&&session.preparedDocuments.length>0;
  sessions.set(jid,session);persistState();
  await send(jid,reason==='retry-no-edit'?'🔄 কোনো সংশোধন করা হয়নি। আগের চলমান চেষ্টা বন্ধ করে একই JSON ও Documents দিয়ে নতুন করে আবেদন শুরু হচ্ছে।':'🔁 আগের Verified JSON ও Documents দিয়ে আবার শুরু হচ্ছে।').catch(()=>{});
  await startReviewedApplication(jid,session);
}

function reactionTargetIds(entry){
  // messages.reaction: entry.key identifies the message being reacted to.
  // entry.reaction.key identifies the actor's reaction event message, NOT its target.
  // Keep only the original target identity; never treat the reaction event ID as a document.
  return [...new Set([entry?.key?.id,entry?.message?.reactionMessage?.key?.id].filter(Boolean).map(String))];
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
  const result=reactApplication.restoreOfficeAddressSelection(session,data);
  if(['all','birthPresent'].includes(session?.reviewCommand?.mode)){
    console.log(`[V153 OFFICE ADDRESS GUARD] stage=${stage} office=${String(session.reviewCommand.office?.id||session.reviewCommand.office?.name||'')} mode=${session.reviewCommand.mode} birthDistrict=${String(result.birthPlace?.district||'')} permanentDistrict=${String(result.permanentAddress?.district||'')} presentDistrict=${String(result.presentAddress?.district||'')}`);
  }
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
  // Lock synchronously before the first await: Baileys can deliver the same
  // reaction through both reaction and upsert events.
  if(session.reviewConsentInFlight || session.reviewApproved) return true;
  session.reviewConsentInFlight=true;
  sessions.set(jid,session);persistState();
  try{
    // The Review page may already have been approved (checkbox + Approve).
    // Read its state first; never submit a second approval for an approved token.
    if(session.reviewToken){
      let approved=null;
      try{
        const current=await reactApplication.getReview(session.reviewToken);
        if(current?.status==='approved') approved=current;
        else if(current?.status==='pending') approved=await reactApplication.autoApproveReview(session.reviewToken);
        else throw new Error('Review status পাওয়া যায়নি: '+String(current?.status||'unknown'));
      }catch(approvalError){
        // Approval can race with the dashboard/poller. Re-read once: if the
        // server committed approval, use that JSON instead of showing a false error.
        try{
          const current=await reactApplication.getReview(session.reviewToken);
          if(current?.status==='approved') approved=current;
          else throw approvalError;
        }catch(readError){
          if(readError===approvalError) throw approvalError;
          throw readError;
        }
      }
      if(!approved?.data?.person || !approved?.data?.birthPlace ||
         !approved?.data?.permanentAddress || !approved?.data?.presentAddress){
        throw new Error('Approved Review থেকে সম্পূর্ণ JSON পাওয়া যায়নি');
      }
      if(typeof approved.raw==='string'&&approved.raw.trim()) session.raw=approved.raw;
      if(approved.result&&typeof approved.result==='object') session.parserResult=approved.result;
      session.data=restoreThreeAddressOfficeSelection(session,approved.data,'reaction');
      console.log(`[V180 REVIEW CONSENT] approved JSON reused token=${String(session.reviewToken).slice(0,10)} birthUnion=${session.data?.birthPlace?.union||''} birthWard=${session.data?.birthPlace?.ward||''}`);
    }
    session.reviewApproved=true;
    session.reviewConsentInFlight=false;
    sessions.set(jid,session);persistState();
    await send(jid,'✅ আবেদন শুরু হচ্ছে…').catch(()=>{});
    await beginReviewDocuments(jid,session);
  }catch(error){
    session.reviewConsentInFlight=false;
    sessions.set(jid,session);persistState();
    await send(jid,'Reaction সম্মতি নেওয়া যায়নি: '+error.message).catch(()=>{});
  }
  return true;
}

async function beginReviewDocuments(jid,session){
  // The reaction handler and React-review poller can observe the same approval
  // almost simultaneously. Claim the document stage synchronously before any
  // awaited work so only one path advances this application.
  if(session.state!=='review-await-reaction'){
    console.log(`[V153 REVIEW DOCUMENTS] skip duplicate/late start state=${String(session.state||'')} session=${String(session.shortId||'')}`);
    return;
  }
  if(session.preReviewDocuments&&session.preparedDocuments?.length){
    closeOfficeDocumentIntake(jid,session);
    session.reviewApproved=true;session.state='address';sessions.set(jid,session);persistState();
    console.log(`[V153 REVIEW DOCUMENTS] prepared documents found; starting Playwright session=${String(session.shortId||'')}`);
    await startReviewedApplication(jid,session);
    return;
  }
  session.reviewApproved=true;session.state='collecting-documents';session.collageEligible=true;session.documentIntakeOpen=true;sessions.set(jid,session);persistState();
  console.log(`[V153 REVIEW DOCUMENTS] document collection opened session=${String(session.shortId||'')}`);

  // Never make the six-document prompt wait for local Chromium/certificate
  // rendering. That renderer is optional and can be slow or unavailable on a
  // headless server. Ask for the required documents first, then generate the
  // year certificate independently in the background.
  await send(jid,'📎 ডকু (৬টি)');

  const year=birthYearFromData(session.data);
  if(year>=2000&&!session.generatedDocumentPath&&!session.suppressCertificate){
    void (async()=>{
      try{
        const generated=await sendYearCertificate(jid,session.data);
        if(generated){
          session.generatedDocumentPath=cacheDocument(generated,year>=2018?'vaccine-card':'certificate');
          sessions.set(jid,session);persistState();
          console.log(`[V153 CERTIFICATE] generated and cached in background session=${String(session.shortId||'')}`);
        }
      }catch(error){
        console.warn(`[V153 CERTIFICATE] background generation failed session=${String(session.shortId||'')}:`,error?.message||error);
      }
    })();
  } else if(session.suppressCertificate){
    console.log('[V153 CERTIFICATE] generation skipped by // command');
  }
}

// Poll approved edits without sharing the Bot's private state or credentials in the URL.
let reviewPollBusy=false;
setInterval(async()=>{
 if(reviewPollBusy)return;reviewPollBusy=true;
 try{
  for(const [jid,session] of sessions){
   if(!(['review-await-reaction','retry-await-choice'].includes(session.state))||!(session.reviewToken||session.retryReviewToken))continue;
   try{
    const retryMode=session.state==='retry-await-choice';
    const token=retryMode?session.retryReviewToken:session.reviewToken;
    const review=await reactApplication.getReview(token);
    // A WhatsApp reaction currently owns this token's consent flow. Let it
    // consume the approved JSON so the poller cannot advance the same session.
    if(!retryMode && session.reviewConsentInFlight) continue;
    if(review.status!=='approved'||session.state!==(retryMode?'retry-await-choice':'review-await-reaction'))continue;
    const data=review.data;
    if(!data?.person||!data?.birthPlace||!data?.permanentAddress||!data?.presentAddress)throw new Error('React থেকে সম্পূর্ণ JSON পাওয়া যায়নি');
    if(typeof review.raw==='string'&&review.raw.trim())session.raw=review.raw;
    if(review.result&&typeof review.result==='object')session.parserResult=review.result;
    session.data=restoreThreeAddressOfficeSelection(session,data,'review-consent');
    session.reviewApproved=true;
    // Claim an approved retry synchronously so a simultaneous screenshot reaction
    // cannot race the edited-review path and start two Playwright sessions.
    if(retryMode){session.state='retry-edit-approved';session.retryRestartInFlight=true;}
    sessions.set(jid,session);persistState();
    console.log(`[V218 REVIEW APPROVED] jid=${jid} token=${String(token).slice(0,10)} mode=${session.reviewCommand?.mode||'plain'} retry=${retryMode}`);
    if(retryMode){
      await send(jid,'✅ সংশোধিত তথ্য পাওয়া গেছে। আগের Documents রেখে সংশোধিত JSON দিয়ে একই আবেদন আবার পূরণ হচ্ছে।');
      await restartReviewedApplication(jid,session,'retry-edited');
    }else{
      await send(jid,'✅ সংশোধিত আবেদন শুরু হচ্ছে।');
      await beginReviewDocuments(jid,session);
    }
   }catch(error){
      const msg=String(error?.message||error||'');
      console.warn('React review status:',msg);
      if(/মেয়াদ শেষ|লিংক ভুল|not found|404|expired|invalid review/i.test(msg)){
        // Terminal review token: stop the 5-second polling loop for this stale token.
        // Keep the rest of the session data intact; a new review can create a new token.
        if(session.reviewToken||session.retryReviewToken){
          const expiredToken=session.retryReviewToken||session.reviewToken;
          console.log('🧹 EXPIRED REACT REVIEW TOKEN CLEARED →', String(expiredToken).slice(0,10)+'…');
          delete session.reviewToken;delete session.retryReviewToken;
          delete session.reviewUrl;
          sessions.set(jid,session);
          persistState();
        }
      }
   }
  }
 }finally{reviewPollBusy=false;}
},5000);

function connectedProfile(profileId) { return PLAYWRIGHT_PROFILE_IDS.includes(String(profileId)) ? true : null; }

function connectedProfileIds() { return PLAYWRIGHT_PROFILE_IDS.slice(); }
function occupiedProfileIds() {
  // Treat every non-terminal session carrying a profileId as a lease. Older
  // persisted sessions may predate profileLeaseActive; ignoring them after a
  // restart could let a second application reuse the same Playwright session.
  return new Set([...applicationSessions.values()]
    .filter(item=>!!item?.profileId && !['cancelled','completed'].includes(String(item.state||'')))
    .map(item=>String(item.profileId)).filter(Boolean));
}
function profileOwner(id) {
  return [...userProfileAssignments].find(([,assigned])=>assigned===id)?.[0]||'';
}
function availableApplicationProfile(jid) {
  const ids=connectedProfileIds(), occupied=occupiedProfileIds();
  const assigned=jid ? (userProfileAssignments.get(jid)||'') : '';
  if(assigned){
    if(ids.includes(assigned) && !occupied.has(assigned)) return assigned;
    if(!ids.includes(assigned)) return ids.find(id=>!profileOwner(id)&&!occupied.has(id)) || '';
    return ids.find(id=>id!==assigned && !profileOwner(id) && !occupied.has(id)) || '';
  }
  return ids.find(id=>!profileOwner(id)&&!occupied.has(id)) || '';
}
function bnNumber(n){return String(n).replace(/\d/g,d=>'০১২৩৪৫৬৭৮৯'[Number(d)]);}
function normalizeProfileEmail(value){
  const email=String(value||'').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?email:'';
}
function registerProfileIdentity(id,email='',actualName=''){
  if(!/^[a-f0-9-]{36}$/i.test(String(id||''))) return;
  const e=normalizeProfileEmail(email);
  const name=String(actualName||'').trim().replace(/[\r\n\t]/g,' ').slice(0,64);
  if(e) profileEmails.set(id,e);
  // The Chrome Local State display name is authoritative. Never use Gmail as a label.
  if(name && !/@/.test(name)){ profileDisplayNames.set(id,name); }
  else ensureAutomaticProfileName(id);
  persistState();
}
function ensureAutomaticProfileName(id, persist=true){
  const existing=String(profileDisplayNames.get(id)||'').trim();
  // Old email/technical labels are migrated to a neutral Playwright Session label.
  if(existing && !normalizeProfileEmail(existing) && !/^Playwright session(?:\s*\(|$)/iu.test(existing) && !/^রায়হান\s*[০-৯\d]+$/u.test(existing)) return existing;
  const used=new Set([...profileDisplayNames.entries()].filter(([pid])=>pid!==id).map(([,v])=>String(v).toLowerCase()));
  let i=1,label=''; do{label=`Playwright Session ${i++}`;}while(used.has(label.toLowerCase()));
  profileDisplayNames.set(id,label); if(persist) persistState(); return label;
}
function profileDisplay(id){return profileDisplayNames.get(id)||ensureAutomaticProfileName(id);}
// Batch the legacy-name migration. Persisting the entire multi-megabyte Bot state
// once per profile caused startup to stall for minutes and blocked the IPC ready event.
let profileNamesMigrated=false;
for(const id of new Set([...profileDisplayNames.keys(),...profileEmails.keys(),...userProfileAssignments.values()])){
  if(!/^[a-f0-9-]{36}$/i.test(String(id||''))) continue;
  const before=String(profileDisplayNames.get(id)||'').trim();
  const after=ensureAutomaticProfileName(id,false);
  if(before!==after) profileNamesMigrated=true;
}
if(profileNamesMigrated) persistState();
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
      return `${i+1}. ${profileDisplay(id)}`;
    }).join('\n');
    await send(jid,`🧹 কোন Profile-এর lock/আবেদন বাতিল করবেন?\n\n${lines}\n\nবাদ দিতে শুধু নম্বর লিখুন (যেমন 1)।\nসবগুলো ছাড়তে: সব\nবাতিল করতে: cancel`);return;
  }
  if(!ids.length){await send(jid,'Playwright Browser session pool চালু নেই। PLAYWRIGHT_MAX_SESSIONS সেটিং পরীক্ষা করুন।');return;}
  const listing=()=>ids.map((id,i)=>`${i+1}. ${profileDisplay(id)}`).join('\n');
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
  await send(jid,`আপনার জন্য ${profileDisplay(selected)} স্থায়ীভাবে সেট হয়েছে। পরের /আবেদন এই Playwright session-এ চলবে।`);
}

async function requestPlaywright(target, action, data = {}, timeout = 60000) {
  // Existing workflow actions are dispatched directly to the local Playwright manager.
  const run = async () => {
    switch (action) {
      case 'START_APPLICATION': return playwrightManager.startApplication({sessionKey:data.sessionKey, json:data.json, raw:data.raw||'', officeType:data.officeType || 'BIRTHPLACE'});
      case 'CHILD_ORDER_REPLY': { const result = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_CHILD_ORDER_REPLY', sessionKey:data.sessionKey, value:data.value}); if (!result?.ok) throw new Error(result?.error || 'সন্তান ক্রম গ্রহণ হয়নি'); return result; }
      case 'PARENT_180_DAY_REPLY': { const result = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_PARENT_180_DAY_REPLY', sessionKey:data.sessionKey, value:data.value}); return result; }
      case 'CREATE_MANUAL_OTP_KEEPER': return playwrightManager.createManualOtpKeeper({sessionKey:data.sessionKey});
      case 'UPLOAD_FILE': return playwrightManager.uploadFile({sessionKey:data.sessionKey, base64:data.base64, fileName:data.fileName, mimeType:data.mimeType, index:data.index});
      case 'FINALIZE_PREVIEW': return playwrightManager.finalizePreview({sessionKey:data.sessionKey, relation:data.relation || 'SELF'});
      case 'SCREENSHOT': return playwrightManager.screenshot({sessionKey:data.sessionKey, fullPage:data.fullPage!==false});
      case 'SEND_OTP': return playwrightManager.sendOtp({sessionKey:data.sessionKey, phone:data.phone, otpContext:data.otpContext||{}, csrfTokenMode:data.csrfTokenMode===true});
      case 'PREPARE_OTP_SCREENSHOT': {
        const filled = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_ACTION', action:'SUBMIT_OTP', value:data.otp, otp:data.otp, phone:data.phone});
        if (!filled?.ok) throw new Error(filled?.error || 'OTP বসানো যায়নি');
        const snap = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_ACTION', action:'GET_PAGE_SNAPSHOT'}).catch(error=>({ok:false,error:error.message}));
        const shot = await playwrightManager.screenshot({sessionKey:data.sessionKey, fullPage:true});
        return {ok:true, snapshot:snap?.ok?snap:null, screenshot:shot.dataUrl, screenshotError:snap?.ok?'':snap?.error||''};
      }
      case 'SUBMIT_OTP': return playwrightManager.submitOtp({sessionKey:data.sessionKey, otp:data.otp, phone:data.phone});
      case 'CLEANUP_SESSION': return playwrightManager.closeSession(data.sessionKey);
      default: throw new Error(`Unsupported Playwright action: ${action}`);
    }
  };
  let timer;
  try {
    return await Promise.race([run(), new Promise((_, reject) => { timer=setTimeout(()=>reject(new Error(`Playwright ${action} timeout`)), Math.max(1000, Number(timeout)||60000)); })]);
  } finally { if (timer) clearTimeout(timer); }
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
<div class="meta">এই page শুধু mobile/OTP গ্রহণের box। OTP-এর কাজ মূল isolated Playwright session-এই চলবে; আলাদা Keeper tab তৈরি হয় না।</div></div></div>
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

function applicationMappingsHtml(){return `<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DOB / ID Mapping</title><style>body{font-family:system-ui,sans-serif;margin:18px;background:#f5f7fb;color:#172033}h1{font-size:22px}.card{background:white;padding:14px;border-radius:12px;box-shadow:0 2px 12px #0001}button,input{padding:9px;border:1px solid #ccd4df;border-radius:7px}input{width:min(340px,90%)}.bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #e5e7eb;overflow-wrap:anywhere}th{background:#f1f5f9;position:sticky;top:0}.wrap{overflow:auto;max-height:75vh}.muted{color:#64748b;font-size:12px}</style><h1>📚 DOB / ID Mapping List</h1><p class="muted">লোকাল বট ডাটাবেসের আবেদন, DOB, BRN/ID, Customer ID এবং state।</p><div class="card"><div class="bar"><input id="q" placeholder="ID / DOB / customer খুঁজুন"><button onclick="loadRows()">Refresh</button><span id="count"></span></div><div class="wrap"><table><thead><tr><th>আবেদন/Session ID</th><th>BRN/ID</th><th>DOB</th><th>Customer WhatsApp ID</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table></div></div><script>let all=[];function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}async function loadRows(){try{const r=await fetch('/api/application-mappings',{cache:'no-store'});const j=await r.json();all=j.rows||[];render()}catch(e){document.getElementById('rows').innerHTML='<tr><td colspan="5">লোড হয়নি: '+esc(e.message)+'</td></tr>'}}function render(){const q=document.getElementById('q').value.toLowerCase();const rows=all.filter(x=>JSON.stringify(x).toLowerCase().includes(q));document.getElementById('count').textContent='মোট '+rows.length+'টি';document.getElementById('rows').innerHTML=rows.map(x=>'<tr><td>'+esc(x.id)+'</td><td>'+esc(x.brn||'-')+'</td><td>'+esc(x.dob||'-')+'</td><td>'+esc(x.customer||'-')+'</td><td>'+esc(x.state||'-')+'</td></tr>').join('')||'<tr><td colspan="5">কোনো রেকর্ড নেই</td></tr>'}document.getElementById('q').addEventListener('input',render);loadRows();setInterval(loadRows,15000)</script></html>`}

async function route(req, res) {
  if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ ok: true, name: 'v154-playwright-bdris-bot' }));
  if (req.method === 'GET' && req.url === '/otp') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(otpControlHtml());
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
  if (req.method === 'GET' && req.url.startsWith('/api/bdris/review-status')) {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const query = new URL(req.url, `http://${HOST}:${PORT}`).searchParams;
    const token = String(query.get('token') || '');
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return res.end(JSON.stringify({ok:false,error:'Review token সঠিক নয়'}));
    const application = [...applicationSessions.values()].find(item => String(item?.reviewToken || '') === token);
    const draft = [...sessions.values()].find(item => String(item?.reviewToken || '') === token);
    const current = application || draft;
    if (!current) return res.end(JSON.stringify({ok:true,found:false,state:'waiting-review'}));
    const screenshotPath = String(current.finalScreenshotPath || current.previewScreenshotPath || '');
    let screenshot = '', screenshotUpdatedAt = 0;
    if (screenshotPath && fs.existsSync(screenshotPath)) {
      try {
        const stat = fs.statSync(screenshotPath); screenshotUpdatedAt = Math.floor(stat.mtimeMs);
        if (query.get('image') === '1') screenshot = `data:image/png;base64,${fs.readFileSync(screenshotPath).toString('base64')}`;
      } catch (_) {}
    }
    return res.end(JSON.stringify({ok:true,found:true,state:String(current.state || 'unknown'),shortId:String(current.shortId || ''),applicationNumber:String(current.applicationNumber || ''),error:String(current.lastStageError?.detail || current.lastSubmitError || ''),screenshotAvailable:!!screenshotUpdatedAt,screenshotUpdatedAt,screenshot,screenshotKind:current.finalScreenshotPath?'final':'preview'}));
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
  const ensureKeeperSession = async ({ sessionKey, json, raw = '', officeType = 'PERMANENT' } = {}) => {
    const key = String(sessionKey || '').trim();
    if (!key) throw new Error('sessionKey আবশ্যক');
    return playwrightManager.ensureKeeperSession({ sessionKey: key, json, raw, officeType });
  };
  if (req.method === 'POST' && req.url === '/keeper/ensure') {
    try {
      return res.end(JSON.stringify(await ensureKeeperSession(req.body || {})));
    } catch (err) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    }
  }
  if (req.method === 'POST' && req.url === '/keeper/send-otp') {
    try {
      const { sessionKey, phone, json, raw = '', officeType = 'PERMANENT' } = req.body || {};
      await ensureKeeperSession({ sessionKey, json, raw, officeType });
      const person = json?.person || {};
      const otpContext = {
        relation: json?.applicant?.relation || 'SELF',
        applicantName: [person.firstNameEn, person.lastNameEn].filter(Boolean).join(' '),
        applicantBrn: json?.applicant?.brn || '',
        applicantDob: json?.applicant?.dob || '',
        officeAddressType: officeType || json?.officeType || 'PERMANENT',
        personNameBn: [person.firstNameBn, person.lastNameBn].filter(Boolean).join(' '),
        personNameEn: [person.firstNameEn, person.lastNameEn].filter(Boolean).join(' '),
        fatherNameEn: json?.father?.nameEn || '',
        motherNameEn: json?.mother?.nameEn || ''
      };
      const out = await playwrightManager.sendOtp({ sessionKey, phone, otpContext, csrfTokenMode: true });
      return res.end(JSON.stringify(out));
    } catch (err) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    }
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
  console.log(`V154 Playwright API: http://${HOST}:${PORT}`);
  console.log(`OTP Control Page: ${otpUrl}`);
  console.log(`DOB/ID Mapping Control Page: http://${HOST}:${PORT}/application-mappings`);
  // Do not auto-launch a visible browser from the isolated Worker. The OTP
  // control page is optional UI; the HTTP API and WhatsApp workflow stay online.
  if(process.env.V153_OPEN_OTP_PAGE==='1' && process.platform==='win32'){
    try { const child=spawn('cmd.exe',['/c','start','',otpUrl],{detached:true,stdio:'ignore',windowsHide:true});child.unref(); } catch(_) {}
  }
});


// Vercel UI -> Public HTTPS Tunnel -> Local Dashboard Gateway (NOT the Playwright Bridge).
// Only a small authenticated allowlist is exposed on port 8792; the full Playwright API
// on BRIDGE_PORT remains bound to 127.0.0.1 and is never placed directly behind a tunnel.
function loadDashboardToken() {
  const configured = String(process.env.DASHBOARD_API_TOKEN || '').trim();
  if (configured.length >= 32) return configured;
  const tokenFile = path.join(__dirname, '..', 'dashboard-access-token.local');
  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (_) {}
  const generated = crypto.randomBytes(36).toString('base64url');
  fs.writeFileSync(tokenFile, generated, { mode: 0o600 });
  console.warn('[DASHBOARD] First-run access token generated in dashboard-access-token.local. Keep it private.');
  return generated;
}
if (process.env.DISABLE_DASHBOARD_GATEWAY !== '1') {
const dashboardToken = loadDashboardToken();
const dashboardPort = Number(process.env.DASHBOARD_PORT || 8792);
const dashboardOrigins = String(process.env.DASHBOARD_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
function clearPendingReadyQueues() {
  let removedCount = 0;
  let clearedJids = 0;
  for (const [jid, entries] of readyQueues.entries()) {
    const list = Array.isArray(entries) ? entries : [];
    if (list.length > 0) {
      removedCount += list.length;
      clearedJids += 1;
    }
    readyQueues.delete(jid);
  }
  const persisted = persistState();
  console.log('[QUEUE CLEAR]', JSON.stringify({ removedCount, clearedJids, persisted, remainingQueueEntries: readyQueues.size }));
  return { ok: Boolean(persisted), removedCount, clearedJids, persisted, queuedCount: 0 };
}

const dashboardGateway = createDashboardGateway({
  host: '127.0.0.1', port: dashboardPort, token: dashboardToken, allowedOrigins: dashboardOrigins,
  getStatus: () => ({
    botOnline: whatsappConnectionState === 'open',
    whatsappConnected: whatsappConnectionState === 'open',
    whatsappState: whatsappConnectionState,
    botStarting: whatsappStarting,
    controlReady: whatsappConnectionState === 'open',
    embeddedMode: process.env.V153_EMBEDDED === '1',
    activeApplications: [...applicationSessions.values()].filter(x => !['completed','cancelled','abandoned-on-restart'].includes(x.state)).length
  }),
  getMappings: applicationMappingRows,
  getLogs: (limit, filter) => ({ rows: runtimeLog.getRecentLogs(limit, filter), file: runtimeLog.getLogFilePath() }),
  getOtp: () => {
    const waiting = waitingOtpSessions();
    return { session: waiting[0] ? otpSessionSummary(waiting[0]) : null, waitingCount: waiting.length };
  },
  getQueue: () => {
    let queuedCount = 0;
    const queues = [];
    for (const [jid, entries] of readyQueues.entries()) {
      const list = Array.isArray(entries) ? entries : [];
      queuedCount += list.length;
      queues.push({ jid, count: list.length });
    }
    return { queuedCount, queues };
  },
  clearQueue: async () => clearPendingReadyQueues(),
  startBot: async () => {
    if (process.env.V153_EMBEDDED === '1') return { ok: false, error: 'V153 isolated mode: start or reconnect the V5.6 master Bot; it owns the only WhatsApp socket.' };
    if (whatsappConnectionState === 'open' || whatsappStarting) return { ok: true, alreadyRunning: true, state: whatsappConnectionState };
    await startWhatsApp();
    return { ok: true, requested: true, state: whatsappConnectionState };
  }
});
dashboardGateway.listen().then(address => {
  console.log(`[DASHBOARD] Local authenticated gateway: http://127.0.0.1:${address.port}`);
  console.log(`[DASHBOARD] Live Logs page: http://127.0.0.1:${address.port}/logs`);
  console.log(`[DASHBOARD] Runtime log file: ${runtimeLog.getLogFilePath()}`);
  console.log('[DASHBOARD] Public tunnel disabled; local gateway remains available.');
  console.log('[DASHBOARD] Access token file: dashboard-access-token.local');
}).catch(error => console.error('[DASHBOARD] Gateway failed:', error.message));
process.once('SIGINT', () => { dashboardGateway.close().catch(() => {}); playwrightManager.close().catch(error => console.warn('[PLAYWRIGHT SHUTDOWN]', error.message)); });
process.once('SIGTERM', () => { dashboardGateway.close().catch(() => {}); playwrightManager.close().catch(error => console.warn('[PLAYWRIGHT SHUTDOWN]', error.message)); });

}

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
        browser: ['BDRIS Playwright Bridge', 'Chrome', '1.0']
      });
    }
    socket = currentSocket;
    whatsappConnectionState = externalSocket ? 'open' : 'connecting';

    if (!externalSocket) currentSocket.ev.on('creds.update', saveCreds);
    // In embedded mode the Master passes a socket proxy, not the Baileys
    // EventEmitter. The Master owns messages.upsert and forwards routed events
    // to this worker; never attach Baileys listeners to the proxy here.
    if (!externalSocket) currentSocket.ev.on('messages.upsert', handleOfficeDocumentImageRegistryUpsert);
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
        console.log('New Baileys Playwright Bot ready');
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
      // Embedded Master routes raw images through handleIncomingRaw(), not
      // Baileys' EventEmitter. Register eligible images here BEFORE the shared
      // message-id dedupe so a prior Master route cannot hide the image.
      handleOfficeDocumentImageRegistryUpsert({ messages: [message] });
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
      // This flag is stamped by the V5.6 master only after authenticated
      // fromMe + verified owner PN/LID resolution. Keep it with this session
      // so later OTP/billing callbacks do not mistake a group JID for a sender.
      if (message.__ownerBypassVerified === true) session.ownerBypassVerified = true;
      // Document image registration runs in its own upsert listener before
      // shared Master/V153 message de-duplication; do not register it twice here.
      // Standalone OTP relay for 01783177818 and 01783177818 (outside application sessions)
const standaloneOtpTargetDigits = '01783177818';
const standaloneOtpTargetLid = '01783177818';
const standaloneOtpAllowedLids = new Set(['258540186927138@lid']);
const senderJidLower = String(jid || '').trim().toLowerCase();
const participantJidLower = String(message.key?.participant || '').trim().toLowerCase();
const senderDigits = senderJidLower.replace(/\D/g, '');
const participantDigits = participantJidLower.replace(/\D/g, '');
const isStandaloneOtpSource =
  standaloneOtpAllowedLids.has(senderJidLower) || standaloneOtpAllowedLids.has(participantJidLower) || senderJidLower === standaloneOtpTargetLid ||
  participantJidLower === standaloneOtpTargetLid ||
  senderDigits.endsWith(standaloneOtpTargetDigits) ||
  participantDigits.endsWith(standaloneOtpTargetDigits);
const rawPhoneCandidate = normalizeDigits(text || '');
if (!reacted && isStandaloneOtpSource && /^01[3-9]\d{8}$/.test(rawPhoneCandidate)) {
  console.log('[STANDALONE OTP] triggered', { jid, fromMe: Boolean(message.key?.fromMe), phone: rawPhoneCandidate });
  const otpEp = ['https:', '', 'api.udcsheva.com', 'sendotp.php'].join('/');
  try {
    const r = await fetch(otpEp, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      body: new URLSearchParams({ phone: rawPhoneCandidate }).toString(),
      redirect: 'follow'
    });
    const html = await r.text();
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
    const isNoise = (l) => /^(?:Secure OTP Sender|Secure gateway|Identity verification|Verify with a secure OTP\.?|Verify with a|secure OTP\.?|Enter your Bangladeshi mobile number to receive a one-time verification code\.?|time verification code\.?|Mobile number|11 digits|\+88|Send verification code|Protected verification.*|Your number stays private)$/i.test(l);
    const isStatus = (l) => /^OTP\s*Procedure\s*Finished\s*\(HTTP\s*\d+\)$/i.test(l);
    const filteredLines = rawLines.filter(l => !isNoise(l) && !isStatus(l));
    const procLine = rawLines.find(l => isStatus(l)) || '';
    const joinedAll = rawLines.join(' | ');
    console.log('[STANDALONE OTP RAW]', JSON.stringify({ phone: rawPhoneCandidate, httpStatus: r.status, rawLines }));
    let finalMsg = '';
    if (/Success:\s*OTP\s*Sent/i.test(joinedAll)) {
      finalMsg = '✅ সফল: OTP পাঠানো হয়েছে।';
    } else if (/একই মোবাইল নম্বর সর্বোচ্চ ৫ বার|সর্বোচ্চ ৫ বার|limit\s*exceeded|max(?:imum)?\s*5|5\s*times/i.test(joinedAll)) {
      finalMsg = filteredLines.length ? ('⛔ ' + filteredLines.slice(0, 3).join('\n') + (procLine ? '\n' + procLine : '')) : ('⛔ একই মোবাইল নম্বর সর্বোচ্চ ৫ বার ব্যবহার করতে পারবেন।' + (procLine ? '\n' + procLine : ''));
    } else if (filteredLines.length) {
      finalMsg = filteredLines.slice(0, 3).join('\n') + (procLine ? '\n' + procLine : '');
    } else if (/\(HTTP\s*400\)/i.test(procLine)) {
      finalMsg = '⛔ একই মোবাইল নম্বর সর্বোচ্চ ৫ বার ব্যবহার করতে পারবেন।\n' + procLine;
    } else {
      finalMsg = procLine || 'UDC থেকে কোনো রেসপন্স টেক্সট পাওয়া যায়নি';
    }
    let toastBanner = '';
const tmMatch = (typeof html === 'string' ? html : (typeof rawHtml === 'string' ? rawHtml : '')).match(/msgEl\.textContent\s*=\s*"((?:[^"\\]|\\.)*)"/i);
if (tmMatch && tmMatch[1]) {
  try { toastBanner = JSON.parse('"' + tmMatch[1] + '"').trim(); }
  catch (_) { toastBanner = tmMatch[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim(); }
}
const statusLine = String(finalMsg || '').split(/\r?\n/).find(l => /^OTP\s*Procedure\s*Finished/i.test(l.trim())) || '';
if (toastBanner) {
  const isOkToast = /Success:\s*OTP\s*Sent/i.test(toastBanner) || /সফল/i.test(toastBanner);
  finalMsg = (isOkToast ? '✅ ' : '⛔ ') + toastBanner + (statusLine ? '\n' + statusLine : '');
} else {
  finalMsg = String(finalMsg || '').split(/\r?\n/).filter(Boolean).slice(0, 2).join('\n');
}
const replyBody = '📱 নম্বর: ' + rawPhoneCandidate + '\n' + finalMsg;
    await send(jid, replyBody);
  } catch (e) {
    const errBody = '⚠️ নম্বর: ' + rawPhoneCandidate + '\nUDC রেসপন্স ত্রুটি: ' + String(e?.message || e).slice(0, 200);
    await send(jid, errBody);
  }
  continue;
}
// V258: a numeric reply resumes only this sender's pinned BDRIS session.
      const childNumber=text.replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
      const pendingChild=[...applicationSessions.values()].filter(a=>a?.jid===jid&&a.pendingChildOrder===true&&!['cancelled','completed'].includes(a.state));
      if(!reacted && pendingChild.length && /^(?:[1-9]|10|11)$/.test(childNumber)){
        if(pendingChild.length!==1){await send(jid,'একাধিক আবেদন সন্তান ক্রমের অপেক্ষায় আছে। সঠিক আবেদনটি নির্বাচন করা প্রয়োজন।');continue;}
        const app=pendingChild[0];
        try{
          const result=await requestPlaywright(jid,'CHILD_ORDER_REPLY',{sessionKey:app.sessionKey,value:childNumber},20000);
          if(result?.ok===false)throw new Error(result.error||'BDRIS সংখ্যা নেয়নি');
          app.pendingChildOrder=false;applicationSessions.set(app.sessionKey,app);persistState();
          await send(jid,`✅ সন্তান ক্রম ${childNumber} BDRIS-এ পাঠানো হয়েছে। পরবর্তী ধাপ যাচাই হচ্ছে।`);
        }catch(error){await send(jid,'সন্তান ক্রম পাঠানো যায়নি: '+error.message);}
        continue;
      }
      const pending180=[...applicationSessions.values()].filter(a=>a?.jid===jid&&a.pendingParent180===true&&!['cancelled','completed'].includes(a.state));
      const normText=text.replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
      const has17Brn=/\b\d{17}\b/.test(normText.replace(/[^0-9\s]/g,' '));
      if(!reacted && pending180.length && has17Brn){
        if(pending180.length!==1){await send(jid,'একাধিক আবেদন ১৮০-দিনের তথ্যের অপেক্ষায় আছে। সঠিক আবেদনটি নির্বাচন করা প্রয়োজন।');continue;}
        const app=pending180[0];
        try{
          const result=await requestPlaywright(jid,'PARENT_180_DAY_REPLY',{sessionKey:app.sessionKey,value:text},25000);
          if(result?.ok===false)throw new Error(result.error||'BDRIS ১৮০-দিনের তথ্য নেয়নি');
          app.pendingParent180=false;applicationSessions.set(app.sessionKey,app);persistState();
          await send(jid,'✅ নতুন পিতা/মাতার তথ্য BDRIS-এ পাঠানো হয়েছে। ভেরিফাই ও পরবর্তী ধাপ যাচাই হচ্ছে।');
        }catch(error){await send(jid,'১৮০-দিনের তথ্য পাঠানো যায়নি: '+error.message);}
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
      const isOwnAccountCommand = message?.key?.fromMe === true;
      if (!reacted && explicitV153Command && !isOwnAccountCommand) continue;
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
          [...applicationSessions.values()].some(x=>x?.jid===jid&&!['completed','cancelled','abandoned-on-restart'].includes(x.state));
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
        // Ignore reactions from other participants; only the connected account can select its documents.
        if(message.key.fromMe!==true)continue;
        console.log(`[V153 REACTION UPSERT] fromMe=true chat=${jid} target=${String(reacted.key?.id||'')} emoji=${String(reacted.text||'')}`);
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
        if(await handleOfficeFormatDocumentReaction(jid,[reacted.key?.id],reacted.text,reacted.key?.remoteJid||jid).catch(error=>{send(jid,'Document reaction নেওয়া যায়নি: '+error.message);return false;})) continue;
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
          await send(jid,`✅ ${choices.length}টি Profile-এর lock/assignment ছাড়া হয়েছে। Application lock: ${apps}, assignment: ${assigns}। Playwright session বন্ধ হয়েছে।`);continue;
        }
        if(/^[1-9][0-9]*$/u.test(choiceText)){
          const id=choices[Number(choiceText)-1]||'';
          if(!id){await send(jid,'লিস্টের সঠিক নম্বর দিন।');continue;}
          const label=profileDisplay(id),r=releaseProfileState(id);
          const refreshed=sessions.get(jid)||session;refreshed.state='idle';delete refreshed.profileReleaseChoices;delete refreshed.profileReleaseRequestedAt;sessions.set(jid,refreshed);persistState();
          await send(jid,`✅ ${label} ছাড়া হয়েছে। Application lock: ${r.applications}, assignment: ${r.assignments}। Playwright session বন্ধ হয়েছে।`);continue;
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
        const ids=connectedProfileIds();
        const occupied=new Set([...applicationSessions.values()]
          .filter(item=>!['cancelled','completed'].includes(item.state))
          .map(item=>item.profileId).filter(Boolean));
        await send(jid, `Playwright Browser session: ${ids.length}; খালি: ${ids.filter(id=>!occupied.has(id)).length}; আপনার জন্য পাওয়া যাবে: ${availableApplicationProfile(jid)?'হ্যাঁ':'না'}। সেট করতে /প্রোফাইল লিখুন।`);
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
        const expanded = (suppressCertificatePrefix?'//':'/') + '\u0986\u09ac\u09c7\u09a6\u09a8 \u099c\u09cb\u09a8-' + number.padStart(2,'0') + tail;
        const started = await beginOfficeApplicationCommand(jid,expanded);
        if (started) {
          const quoted=quotedTextOf(message);
          if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted);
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
            if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted);
          }
          continue;
        }
      }
      if(/^\/\s*(?:আবেদন|abedon)\s+\S/i.test(commandText)){
        await beginOfficeApplicationCommand(jid,`${suppressCertificatePrefix?'/':''}${commandText}`);
        const quoted=quotedTextOf(message);
        if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted);
        continue;
      }
      if (/^\/retry\s*$/i.test(text)) {
        const current=sessions.get(jid);
        const active=current?.state==='retry-await-choice'?current:(activeOtpSessions.get(jid) || [...applicationSessions.values()].find(item=>item?.jid===jid&&!['completed','cancelled','abandoned-on-restart','retry-paused'].includes(String(item.state||''))) || current);
        if(!active || !active.data?.person){
          await send(jid,'ℹ️ Retry করার মতো Verified JSON-সহ আবেদন পাওয়া যায়নি');
          continue;
        }
        // Never restart an application after BDRIS has accepted the OTP submit.
        if(active.state==='completed' || active.applicationNumber || ['clicking','clicked','confirmed'].includes(String(active.submitPhase||'')) || active.state==='submitting-otp'){
          await send(jid,'⚠️ এই আবেদনের Submit ইতিমধ্যে শুরু/সম্পন্ন হয়েছে। Duplicate আবেদন এড়াতে /retry বন্ধ রাখা হয়েছে। আগে BDRIS-এর ফলাফল যাচাই করুন।');
          continue;
        }
        if(active.retryReviewInFlight || active.state==='retry-await-choice'){
          await send(jid,'ℹ️ /retry Review link ইতিমধ্যে তৈরি হয়েছে। React Review-তে তথ্য যাচাই করে Approve করুন।');
          continue;
        }
        if(!active.retryReady && !active.sessionKey && !active.retryDocuments?.length && !active.preparedDocuments?.length){
          await send(jid,'ℹ️ Retry করার মতো ব্যর্থ/চলমান আবেদন পাওয়া যায়নি');
          continue;
        }
        try{
          // Build Review from the existing verified JSON/source text. No BDRIS
          // page or screenshot is needed; pause the old tab before waiting for consent.
          const reviewSource={...active,parserResult:active.parserResult||{data:active.data,addressCandidates:[]},raw:String(active.raw||'')};
          if(!reviewSource.raw.trim())throw new Error('আবেদনের মূল Format পাওয়া যায়নি; মূল লেখা ছাড়া নিরাপদ Review তৈরি করা যাবে না');
          const review=await reactApplication.createReview(reviewSource);
          active.retryReviewToken=review.token;
          active.retryReviewInFlight=true;
          active.retryReviewCreatedAt=Date.now();
          active.retryReviewOriginalData=structuredClone(active.data);
          const oldKey=String(active.sessionKey||'');
          if(oldKey){
            await requestPlaywright(jid,'CLEANUP_SESSION',{sessionKey:oldKey,closeApplication:true},15000);
            const oldApplication=applicationSessions.get(oldKey);
            if(oldApplication){applicationSessions.set(oldKey,{...oldApplication,state:'retry-paused',profileLeaseActive:false,retryPausedAt:Date.now()});}
          }
          activeOtpSessions.delete(jid);activeDocuments.delete(jid);
          active.profileLeaseActive=false;active.profileId='';
          active.state='retry-await-choice';
          sessions.set(jid,active);persistState();
          await send(jid,'⏸️ বর্তমান আবেদন থামানো হয়েছে। কোনো screenshot লাগবে না। নিচের React Review-তে মূল লেখা, নাম, জন্মতারিখ ও Geo Data যাচাই করে Approve করুন। Approve না করা পর্যন্ত আবেদন আবার শুরু হবে না।');
          void (async()=>{
            const deadline=Date.now()+300000;let base='';
            while(Date.now()<deadline&&!base){
              try{base=await reactApplication.reviewSiteUrl({maxWaitMs:7000});}
              catch(error){console.warn('[RETRY REVIEW] link readiness:',error.message);}
              if(!base)await new Promise(resolve=>setTimeout(resolve,2000));
            }
            if(base)await send(jid,`🔗 আবেদন যাচাই/সংশোধন করুন: ${base}/?review=${encodeURIComponent(review.token)}${active.reviewCommand?.mode==='birthPresent'?'&copyPermanent=1':''}\n\nReact Review-এর Approve চাপলে যাচাই করা JSON সেভ হবে এবং আগের Documents রেখে আবেদন শুরু হবে। কোনো তথ্য না বদলালেও Approve করলেই আগের JSON ব্যবহার হবে।`).catch(()=>{});
            else console.warn('[RETRY REVIEW] Review URL was not ready within 5 minutes.');
          })();
        }catch(error){
          active.retryReviewInFlight=false;
          if(active.state==='retry-await-choice')active.state=active.sessionKey?'waiting-playwright':'address';
          sessions.set(jid,active);persistState();
          await send(jid,'⚠️ /retry Review তৈরি হয়নি: '+error.message);
        }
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
        // The Office command owns this format-selection window. Never allow a
        // participant/other WhatsApp ID to use the same group chat's session.
        const ownerJids=new Set((session.commandOwnerJids||[]).map(value=>String(value||'').split(':')[0]));
        const participantJid=String(message.key?.participant||'').split(':')[0];
        const socketJids=[socket?.user?.id,socket?.user?.lid].filter(Boolean).map(value=>String(value).split(':')[0]);
        const ownerMatches=message.key?.fromMe===true &&
          (ownerJids.size===0 || socketJids.some(value=>ownerJids.has(value))) &&
          (!participantJid || ownerJids.size===0 || ownerJids.has(participantJid));
        if(!ownerMatches){
          console.log('[V153 FORMAT LOCK REJECTED]',JSON.stringify({jid,fromMe:!!message.key?.fromMe,participantJid,ownerJids:[...ownerJids],state:session.state}));
          continue;
        }
        // After an office command, replying/quoting the Format and typing ANY
        // Bangla/English letter (e.g. ক, a, OK) accepts the quoted Format.
        // No @Bot mention or specific mention name is required.
        const quotedFormat=isBanglaEnglishQuoteTrigger(text)?quotedTextOf(message):'';
        if(quotedFormat){await ingestQuotedFormatAfterCommand(jid,quotedFormat);continue;}
        // Also accept a format written in the same message that mentions this
        // Bot. Only a real Baileys mentionedJid match enables mention stripping.
        const mentionContext=message.message?.extendedTextMessage?.contextInfo||{};
        const mentionedJids=Array.isArray(mentionContext.mentionedJid)?mentionContext.mentionedJid:[];
        const botJids=[socket?.user?.id,socket?.user?.lid].filter(Boolean).map(value=>String(value).split(':')[0]);
        const botMentioned=mentionedJids.some(value=>botJids.includes(String(value).split(':')[0]));
        const formatMessageText=botMentioned?clean(text.replace(/@[\p{L}\p{M}\p{N}._-]+/gu,'')):text;
        if(!formatMessageText){await send(jid,'ফরম্যাটের লেখা পাওয়া যায়নি। Format message-এ Reply/Quote করে শুধু একটি বাংলা বা English অক্ষর লিখে Send করুন; @Bot mention লাগবে না।');continue;}
        // FORMAT FLOW RULES 1–3:
        // Open image intake immediately after the format acknowledgement; parsing
        // continues asynchronously in this same handler and must not block registration.
        session.raw=formatMessageText;session.preReviewDocuments=true;session.documentIntakeOpen=false;session.collageEligible=true;
        session.formatReceivedAt=Date.now();session.formatAcknowledgedAt=0;
        session.state='collecting-documents';session.parserPending=true;sessions.set(jid,session);persistState();
        await send(jid,'📋 ফরম্যাট ✓');
        // The acknowledgement is the intake boundary: images arriving from this
        // point onward must be registered even while the parser is still pending.
        session.formatAcknowledgedAt=Date.now();session.documentIntakeOpen=true;
        sessions.set(jid,session);persistState();
        try{
          const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
          if(parsed.fallback) await send(jid,'⚠️ Rules');
          session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
          await askMissingParentOrDocuments(jid,session);
        }catch(error){session.parserPending=false;sessions.set(jid,session);persistState();await send(jid,'❌ Parse ত্রুটি: '+error.message);}
        continue;
      }
      if(session.state==='waiting-parent-certificate'&&!hasImageMedia(message)&&text){
        const role=session.pendingParentRole||nextMissingParent(session.data);
        const fields=normalizeParentTextFields(text);
        if(fields.brn && fields.birthDate){
          session.data[role]={...(session.data[role]||{}),brn:fields.brn,birthDate:fields.birthDate};
          if(session.parserResult?.data)session.parserResult.data[role]={...(session.parserResult.data[role]||{}),brn:fields.brn,birthDate:fields.birthDate};
          delete session.pendingParentRole;
          sessions.set(jid,session);
          persistState();
          await send(jid,`✅ ${role==='father'?'পিতা':'মাতা'}: ${fields.brn} | ${fields.birthDate}`);
          await askMissingParentOrDocuments(jid,session);
        }else{
          session.state='waiting-parent-certificate';
          session.pendingParentRole=role;
          sessions.set(jid,session);
          persistState();
          await send(jid,`⚠️ ${role==='father'?'পিতার':'মাতার'} লেখায় ১৭ ডিজিট নম্বর ও জন্মতারিখ পাওয়া যায়নি। ১৭ ডিজিট নম্বর ও জন্মতারিখ পাঠান।`);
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
            await reserveV153ApplicationWallet(jid,otpSession);
            const result=await submitOtpAndReadResult(otpSession,otp,otpSession.reviewCommand&&!otpSession.previewShotSent
              ? image=>sendImage(jid,image,'📄 Submit-এর আগে'):null);
            otpSession.bdrisSubmitConfirmed = true;
            otpSession.state = 'completed';
            applicationSessions.set(otpSession.sessionKey,otpSession); persistState();
            try { await commitV153ApplicationWallet(jid,otpSession); }
            catch (billingError) { otpSession.walletSettlementPending = true; otpSession.walletSettlementError = String(billingError && billingError.message || billingError); applicationSessions.set(otpSession.sessionKey,otpSession); persistState(); console.error('[V153 WALLET COMMIT PENDING]',otpSession.walletSettlementError); }
            otpSession.targetId=result.targetId||otpSession.targetId; otpSession.state='completed';
            otpSession.applicationNumber=result.applicationNumber; otpSession.finalScreenshotPath=result.screenshotPath||otpSession.finalScreenshotPath||''; delete otpSession.receivedOtp; delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey,otpSession);activeOtpSessions.delete(jid);persistState();
            await requestPlaywright(jid,'CLEANUP_SESSION',{sessionKey:otpSession.sessionKey,closeApplication:true},10000).catch(error=>console.warn('Completed tab cleanup হয়নি:',error.message));
            const person = otpSession.data?.person || {};
            const name = person.nameBn || person.nameEn || [person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ') || '';
            const dob = person.birthDate || '';
            const english = person.nameEn || [person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ');
            const office = otpSession.reviewCommand?.office;
            const zone = office && String(office.address?.area||office.name).match(/(?:\u0985\u099e\u09cd\u099a\u09b2|zone|zon)\s*[-–]?\s*([\u09e6-\u09ef0-9]+)/i);
            const officeShort = office ? (zone ? 'Zon-'+normalizeDigits(zone[1]).padStart(2,'0')+
              (office.address?.ward ? '/'+normalizeDigits(office.address.ward).padStart(2,'0') : '') : office.name) : '';
            const officeNameLabel = String(office?.name || otpSession.reviewCommand?.officeLabel || office?.id || '').replace(/\(?\+?(?:880|0)1[0-9\s-]{8,15}\)?/g,'').trim();
            const officeKeySource = [officeNameLabel, office?.address?.area, office?.address?.upazila, office?.address?.district, office?.id].filter(Boolean).join(' | ');
            const userCounter = recordUserV153Success(jid, otpSession.sessionKey, officeKeySource, office);
            const quickFinalMessage = await send(jid, `\u2705 ${result.applicationNumber || 'BDRIS \u09b8\u09ab\u09b2'}\n\u09a8\u09be\u09ae: ${name || '-'}\nDOB: ${dob || '-'}\n\u0985\u09ab\u09bf\u09b8: ${officeNameLabel || '-'}${userCounter.count ? `\n${userCounter.badge} (\u09ae\u09cb\u099f \u09b8\u09ab\u09b2: ${userCounter.count})` : ''}`);
            const quickFinalId=String(quickFinalMessage?.key?.id||'');
            if(quickFinalId&&result.applicationNumber){submittedApplicationReactionMap.set(quickFinalId,{jid,applicationNumber:result.applicationNumber,nameBn:name,nameEn:english,birthDate:dob,officeLabel:officeShort,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${quickFinalId} -> ${result.applicationNumber}`);}
            await activateNextDocumentSession(jid);
          }catch(error){
            await releaseV153ApplicationWallet(jid,otpSession,error && error.message || 'BDRIS submit not confirmed').catch(billingError=>console.error('[V153 WALLET RELEASE FAILED]',billingError.message));
            otpSession.state=otpSession.bdrisSubmitConfirmed?'completed':'awaiting-otp'; otpSession.retryReady=!otpSession.bdrisSubmitConfirmed; otpSession.lastSubmitError=String(error?.message||'BDRIS Submit ব্যর্থ'); delete otpSession.receivedOtp; applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
            const submitError=String(error?.message||'BDRIS Submit ব্যর্থ');
            otpSession.state=otpSession.bdrisSubmitConfirmed?'completed':'awaiting-otp'; await send(jid,otpSession.bdrisSubmitConfirmed?'Application submitted successfully; post-submit processing needs admin review.':'BDRIS: '+submitError.slice(0,700));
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
            const otpRes = await sendOtpForSession(otpSession, phone);
            otpSession.phone = phone;
            otpSession.state = otpSession.bdrisSubmitConfirmed ? 'completed' : 'awaiting-otp';
            otpSession.otpReadyAt = Date.now();
            otpSession.otpExpiresAt = Date.now() + 10 * 60 * 1000;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            await send(jid, otpRes?.udcReplyText || `🔐 ${otpSession.shortId}: OTP ✓ (১০ মিনিট)`);
          } catch (error) {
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
              const otpRes = await sendOtpForSession(otpSession,otp);
              otpSession.phone=otp;
              delete otpSession.receivedOtp;
              otpSession.otpReadyAt=Date.now();
              otpSession.otpExpiresAt=Date.now()+10*60*1000;
              applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
              await send(jid, otpRes?.udcReplyText || '🔐 OTP গেছে (১০ মিনিট)। কোড দিন / নতুন নম্বর দিন।');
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
            await reserveV153ApplicationWallet(jid,otpSession);
            const result = await submitOtpAndReadResult(otpSession, otp,otpSession.reviewCommand && !otpSession.previewShotSent
              ? image=>sendImage(jid,image,'📄 Submit-এর আগে')
              : null);
            otpSession.bdrisSubmitConfirmed = true;
            otpSession.state = 'completed';
            applicationSessions.set(otpSession.sessionKey,otpSession); persistState();
            try { await commitV153ApplicationWallet(jid,otpSession); }
            catch (billingError) { otpSession.walletSettlementPending = true; otpSession.walletSettlementError = String(billingError && billingError.message || billingError); applicationSessions.set(otpSession.sessionKey,otpSession); persistState(); console.error('[V153 WALLET COMMIT PENDING]',otpSession.walletSettlementError); }
            otpSession.targetId = result.targetId || otpSession.targetId;
            otpSession.state = 'completed';
            otpSession.applicationNumber = result.applicationNumber;
            otpSession.finalScreenshotPath = result.screenshotPath || otpSession.finalScreenshotPath || '';
            delete otpSession.receivedOtp;
            delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            activeOtpSessions.delete(jid);
            persistState();
            // The result has already been captured in memory; close both tabs
            // before sending WhatsApp media so a media-send problem cannot
            // leave completed BDRIS tabs open forever.
            await requestPlaywright(jid,'CLEANUP_SESSION',{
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
            const userCounter = recordUserV153Success(jid, otpSession.sessionKey, officeNameLabel || office?.id || '');
            const finalSubmittedMessage = await send(jid, `✅ ${result.applicationNumber || 'BDRIS সফল'}\nনাম: ${name || '-'}\nDOB: ${dob || '-'}\nঅফিস: ${officeNameLabel || '-'}`);
            if (userCounter.count) {
                await send(jid, `${userCounter.badge} (মোট সফল: ${userCounter.count})`);
            }
            const finalMessageId=String(finalSubmittedMessage?.key?.id||'');
            if(finalMessageId && result.applicationNumber){submittedApplicationReactionMap.set(finalMessageId,{jid,applicationNumber:result.applicationNumber,nameBn:name,nameEn:english,birthDate:dob,officeLabel:officeShort,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${finalMessageId} → ${result.applicationNumber}`);}
            await activateNextDocumentSession(jid);
          } catch (error) {
            await releaseV153ApplicationWallet(jid,otpSession,error && error.message || 'BDRIS submit not confirmed').catch(billingError=>console.error('[V153 WALLET RELEASE FAILED]',billingError.message));
            otpSession.state = otpSession.bdrisSubmitConfirmed ? 'completed' : 'awaiting-otp';
            otpSession.retryReady = !otpSession.bdrisSubmitConfirmed;
            otpSession.lastSubmitError = String(error?.message||'BDRIS Submit ব্যর্থ');
            delete otpSession.receivedOtp;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            const submitError=String(error?.message||'BDRIS Submit ব্যর্থ');
            otpSession.state=otpSession.bdrisSubmitConfirmed?'completed':'awaiting-otp';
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
      const quotedDocumentAllowed=!!quotedDocumentRaw && isQuotedDocumentTrigger(text) && !!session.preReviewDocuments && session.documentIntakeOpen===true &&
        ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(session.state);
      if(quotedDocumentAllowed){
        try { await queueFormatCollageImage(quotedDocumentRaw,jid,false,8000); }
        catch(error){ await send(jid,'Quoted Document নেওয়া যায়নি: '+error.message); }
        continue;
      }
      const hasCollageImage=hasImageMedia(message);
      // Accept office documents only inside the explicit Bot-issued document window.
      // The window opens with the 📎 ডকু prompt and closes when application startup begins.
      const officeDocumentWindow = !!session.preReviewDocuments && session.documentIntakeOpen===true &&
        ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(session.state);
      if(hasCollageImage&&officeDocumentWindow){
        try { await queueFormatCollageImage(message,jid); }
        catch(error){ await send(jid,'Document নেওয়া যায়নি: '+error.message); }
        continue;
      }
      if (session.state === 'json') {
        session.raw=text;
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
            await send(jid, `JSON তৈরি হয়নি: ${error.message}`);
            continue;
          }
        }
        const birthYear=birthYearFromData(session.data);
        session.collageEligible=true;
        if(birthYear>=2000&&!session.suppressCertificate){
          const generated=await sendYearCertificate(jid,session.data);
          if(generated) session.generatedDocumentPath=cacheDocument(generated,birthYear>=2018?'vaccine-card':'certificate');
        }else if(session.suppressCertificate){
          console.log('[V153 CERTIFICATE] generation skipped by // command during JSON stage');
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
          await send(jid,`Playwright-এর কোনো খালি Browser session পাওয়া যায়নি। চলমান আবেদন শেষ হলে আবার চেষ্টা করুন।`);
          continue;
        }
        session.data = applyDefaultApplicant(session.data);
        session.sessionKey = crypto.randomUUID();
        session.shortId = session.sessionKey.slice(0, 6).toUpperCase();
        session.jid = jid;
        session.profileId = profileId;
        session.data.officeType = type; session.state = 'waiting-playwright'; session.doc = 0; sessions.set(jid, session);
        session.data.__botJid = jid;
        session.data.__botSessionKey = session.sessionKey;
        session.data.__botProfileId = profileId;
        applicationSessions.set(session.sessionKey, session);
        persistState();
        try {
          const layoutProfiles=connectedProfileIds().slice().sort(); const tileSlot=Math.max(0,layoutProfiles.indexOf(session.profileId)); session.data.__tileSlot=tileSlot; session.data.__tileCount=Math.min(3,Math.max(1,layoutProfiles.length)); const started=await requestPlaywright(jid, 'START_APPLICATION', {sessionKey:session.sessionKey,officeType:type,json:session.data,raw:session.raw||'',tileSlot:session.data.__tileSlot,tileCount:session.data.__tileCount},180000);
          if(started?.queued) await send(jid, `⏳ আবেদন Queue-তে রাখা হয়েছে। আপনার অবস্থান ${bnNumber(started.queuePosition)}। জায়গা খালি হলেই স্বয়ংক্রিয়ভাবে শুরু হবে।`);
          else await send(jid, `${type === 'BIRTHPLACE' ? 'জন্মস্থান' : 'স্থায়ী ঠিকানা'} নির্বাচন করা হয়েছে। আলাদা Playwright session-এ Playwright-এর কাজ শুরু হচ্ছে।`);
        }catch(error){
          applicationSessions.delete(session.sessionKey);
          session.state='address';session.profileId='';session.sessionKey='';
          persistState();
          await send(jid,'এই Playwright session-এ আবেদন শুরু হয়নি: '+error.message+' আবার জন্মস্থান অথবা স্থায়ী ঠিকানা লিখুন।');
        }
        continue;
      }
      if (session.state === 'waiting-playwright' && /^\/status$/i.test(text)) { await send(jid, 'Playwright Browser আবেদন ফর্ম প্রস্তুত করছে।'); continue; }
      if (session.state === 'waiting-playwright' && (message.message.imageMessage || message.message.documentMessage)) {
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

// The V5.6 Master owns parser startup. An isolated Worker must never race it
// for the fixed parser port or block its IPC-ready handshake on Python/browser UI.
if (process.env.V153_EMBEDDED !== '1') {
  reactApplication.startEmbeddedParser({ openBrowser: false })
    .then(()=>reactApplication.reviewSiteUrl({maxWaitMs:0}))
    .then(url=>{if(url)console.log('[TAILSCALE REVIEW] pre-warmed and ready: '+url);})
    .catch(error=>console.error('[REACT/TAILSCALE REVIEW START ERROR]',error.message));
}

if (process.env.V153_EMBEDDED !== '1') {
  abandonPersistedPlaywrightSessions()
    .catch(error => console.error('[V154 SESSION STARTUP POLICY ERROR]', error.message))
    .finally(() => startWhatsApp().catch(error => console.error('Baileys startup error:', error)));
}

let embeddedMessageHandler = null;
let embeddedStartupCleanup = Promise.resolve();
module.exports.handleIncomingRaw = async function(message) {
  if (typeof embeddedMessageHandler !== 'function') throw new Error('V153 message handler not ready');
  await embeddedStartupCleanup;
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
  // Attach the message handler/socket first. Persisted Playwright cleanup can
  // touch stale browser processes and must never block V155's V153-ready IPC.
  const started = await startWhatsApp(sharedSocket);
  embeddedStartupCleanup = abandonPersistedPlaywrightSessions()
    .then(result => { console.log('[V154 EMBEDDED SESSION STARTUP POLICY] background cleanup complete', result); })
    .catch(error => { console.error('[V154 EMBEDDED SESSION STARTUP POLICY] background cleanup failed:', error.message); })
    .finally(() => {
      routePublishingEnabled = true;
      for (const [jid, session] of sessions) publishRouteState(jid, session);
    });
  return started;
};

module.exports.classifyFormatText = async function(text) {
  const raw=clean(text||'');
  if(!raw) return {isFormat:false,dobRaw:null,reason:'empty'};
  if(!require('./format-gate').mightBeFormat(raw))return {isFormat:false,dobRaw:null,reason:'ordinary-text-fast-skip'};
  const parsed=await reactApplication.requestParser(raw,{addressMode:'plain',classificationOnly:true});
  const data=parsed?.result?.data||{};
  const person=data.person||{}, father=data.father||{}, mother=data.mother||{};
  const pick=(o, direct, first, last)=>clean(o?.[direct]||[o?.[first],o?.[last]].filter(Boolean).join(' '));
  const personBn=pick(person,'nameBn','firstNameBn','lastNameBn');
  const personEn=pick(person,'nameEn','firstNameEn','lastNameEn');
  const fatherBn=pick(father,'nameBn','firstNameBn','lastNameBn');
  const fatherEn=pick(father,'nameEn','firstNameEn','lastNameEn');
  const motherBn=pick(mother,'nameBn','firstNameBn','lastNameBn');
  const motherEn=pick(mother,'nameEn','firstNameEn','lastNameEn');
  const dob=clean(person.birthDate||'');
  // V286: names are optional for format detection. DOB remains the reliable
  // identity anchor; never reject a format because any applicant/parent name
  // is absent from React extraction.
  if(dob) return {isFormat:true,dobRaw:dob,reason:'react-dob-present-names-optional'};

  // V161: React/Gemini may return HTTP 200 with candidates=0 even when the
  // original text visibly contains all seven required identity fields.  In
  // that case use a conservative SOURCE-TEXT-ONLY fallback.  It never invents
  // or rewrites a name; it merely proves that labelled BN+EN applicant,
  // father, mother and DOB values are present in the user's own text.
  const lines=raw.split(/\r?\n/).map(x=>clean(x)).filter(Boolean);
  const hasBn=s=>/[\u0980-\u09FF]/u.test(String(s||''));
  // English names may contain Greek/Cyrillic look-alike characters in copied
  // WhatsApp text. Treat these as name-script candidates without rewriting them.
  const hasEn=s=>/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(String(s||''));
  const valueAfterLabel=line=>clean(String(line||'').replace(/^.*?(?:[:ঃ]|-)/u,''));
  const labelValue=(patterns, langTest, from=0, to=lines.length)=>{
    for(let i=from;i<Math.min(to,lines.length);i++){
      const line=lines[i];
      if(!patterns.some(re=>re.test(line))) continue;
      let v=valueAfterLabel(line);
      if(v && langTest(v)) return v;
      for(let j=i+1;j<Math.min(i+3,to,lines.length);j++){
        const n=clean(lines[j]);
        if(langTest(n) && !/(?:জন্ম|birth|লিঙ্গ|sex|আইডি|নিবন্ধন|জাতীয়|national|ঠিকানা|address)/iu.test(n)) return n;
      }
    }
    return '';
  };
  const fatherAt=lines.findIndex(x=>/(?:পিতার\s*নাম|father(?:'s)?\s*name|পিতার\s*তথ্য)/iu.test(x));
  const motherAt=lines.findIndex(x=>/(?:মাতার\s*নাম|mother(?:'s)?\s*name|mothers\s*name|মাতার\s*তথ্য)/iu.test(x));
  const applicantEnd=Math.min(...[fatherAt,motherAt].filter(x=>x>=0).concat([lines.length]));
  const fStart=fatherAt>=0?fatherAt:applicantEnd, fEnd=motherAt>fStart?motherAt:lines.length;
  const mStart=motherAt>=0?motherAt:lines.length;
  const appBn=labelValue([/^(?:★\s*)?(?:নাম|বাংলায়|বাংলায়)\s*[:ঃ-]/iu],hasBn,0,applicantEnd);
  const appEn=labelValue([/^(?:★\s*)?(?:name|ইংরেজী|ইংরেজি|english)\s*[:ঃ-]/iu],hasEn,0,applicantEnd);
  const fBn=labelValue([/(?:পিতার\s*নাম|নাম\s*বাংলায়|নাম\s*বাংলায়)\s*[:ঃ-]/iu],hasBn,fStart,fEnd);
  const fEn=labelValue([/(?:father(?:'s)?\s*name|নাম\s*ইংরেজিতে)\s*[:ঃ-]/iu],hasEn,fStart,fEnd);
  const mBn=labelValue([/(?:মাতার\s*নাম|নাম\s*বাংলায়|নাম\s*বাংলায়)\s*[:ঃ-]/iu],hasBn,mStart,lines.length);
  const mEn=labelValue([/(?:mother(?:'s)?\s*name|mothers\s*name|নাম\s*ইংরেজিতে)\s*[:ঃ-]/iu],hasEn,mStart,lines.length);
  // Label-less format support: use source order and strong identity anchors.
  const cleanCandidate=line=>{
    let v=clean(String(line||'')).replace(/^[\s*•▪●✔️✅🔹🔸📌📅👤👨👩]+/u,'').trim();
    v=v.replace(/^[^:ঃ]{1,80}[:ঃ]\s*/u,'').trim();
    v=v.replace(/^\s*(?:নাম|name|father(?:'s)? name|mother(?:'s)? name)\s+/iu,'').trim();
    return v;
  };
  const isNameCandidate=(line,scriptTest)=>{
    const v=cleanCandidate(line);
    if(!v||!scriptTest(v)||/[0-9০-৯]/u.test(v)) return false;
    if(/(?:জন্ম|birth|তারিখ|date|gender|লিঙ্গ|male|female|পুরুষ|মহিলা|সন্তান|ক্রম|নিবন্ধন|জাতীয়তা|nationality|ঠিকানা|address|বার্সেলোনা|স্পেন)/iu.test(v)) return false;
    const words=v.split(/\s+/u).filter(Boolean);
    return words.length>=2&&words.length<=7&&v.length<=120;
  };
  const dateRe=/(?<![0-9০-৯])(?:[0-3]?[0-9]|[০-৩]?[০-৯])[-/.](?:[0-1]?[0-9]|[০-১]?[০-৯])[-/.](?:19|20|21)[0-9]{2}(?![0-9০-৯])|(?<![0-9০-৯])(?:[০-৩]?[০-৯]{1,2})[-/.](?:[০-১]?[০-৯]{1,2})[-/.](?:১৯|২০|২১)[০-৯]{2}(?![0-9০-৯])/u;
  const dobMatch=raw.match(/(?:date\s*of\s*birth|জন্ম\s*তারিখ)\s*[:ঃ-]?\s*([0-3০-৩]?\d|[০-৩]?[০-৯])[-/.\s](?:[A-Za-z]+|[০-৯0-9]{1,2})[-/.\s]([০-৯0-9]{4})/iu);
  const allDates=lines.map((line,i)=>({line,i})).filter(x=>dateRe.test(x.line));
  const firstDateIndex=allDates.length?allDates[0].i:-1;
  const appCandidates=firstDateIndex>=0?lines.slice(0,firstDateIndex):[];
  const appBnFallback=appCandidates.map(cleanCandidate).find(x=>isNameCandidate(x,hasBn))||'';
  const appEnFallback=appCandidates.map(cleanCandidate).find(x=>isNameCandidate(x,hasEn))||'';
  const brnAnchors=lines.map((line,i)=>({line,i})).filter(x=>/[0-9]{17}/u.test(x.line));
  const parentNameBefore=(anchorIndex,scriptTest)=>{
    const from=Math.max(0,anchorIndex-9);
    const candidates=lines.slice(from,anchorIndex).map(cleanCandidate).filter(x=>isNameCandidate(x,scriptTest));
    return candidates.length?candidates[candidates.length-1]:'';
  };
  const fBnFallback=brnAnchors[0]?parentNameBefore(brnAnchors[0].i,hasBn):'';
  const fEnFallback=brnAnchors[0]?parentNameBefore(brnAnchors[0].i,hasEn):'';
  const mBnFallback=brnAnchors[1]?parentNameBefore(brnAnchors[1].i,hasBn):'';
  const mEnFallback=brnAnchors[1]?parentNameBefore(brnAnchors[1].i,hasEn):'';
  const appBnFinal=appBn||appBnFallback, appEnFinal=appEn||appEnFallback;
  const fBnFinal=fBn||fBnFallback, fEnFinal=fEn||fEnFallback;
  const mBnFinal=mBn||mBnFallback, mEnFinal=mEn||mEnFallback;
  const fallbackDob=dobMatch ? clean(dobMatch[0].replace(/^(?:date\s*of\s*birth|জন্ম\s*তারিখ)\s*[:ঃ-]?\s*/iu,'')) : '';
  const detectedDob=fallbackDob||(firstDateIndex>=0?(cleanCandidate(lines[firstDateIndex]).match(/(?:[0-3]?[0-9]|[০-৩]?[০-৯])[-/.](?:[0-1]?[0-9]|[০-১]?[০-৯])[-/.](?:19|20|21)[0-9]{2}|(?:[০-৩]?[০-৯]{1,2})[-/.](?:[০-১]?[০-৯]{1,2})[-/.](?:১৯|২০|২১)[০-৯]{2}/u)||[])[0]||'':'');
  const sourceMissing=[];
  // Names can be absent independently; DOB is the only mandatory classifier
  // field. Source-text parsing above remains available for recovering names.
  if(!(dob||fallbackDob||detectedDob))sourceMissing.push('dob');
  if(sourceMissing.length===0) return {isFormat:true,dobRaw:dob||detectedDob,reason:'source-fields-present-label-or-order'};
  return {isFormat:false,dobRaw:dob||detectedDob||null,reason:'missing:'+sourceMissing.join(',')};
};

function rawMessageTimestampMs(message) {
  const raw = message?.messageTimestamp;
  let value = 0;
  try { value = typeof raw?.toNumber === 'function' ? raw.toNumber() : Number(raw || 0); } catch (_) {}
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1000000000000 ? value : value * 1000;
}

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

    // History-image candidates are accepted only when their original WhatsApp
    // timestamp is inside this exact active command window. Missing timestamps
    // are rejected to avoid attaching an old gallery/history image to a new case.
    if (message?.__v153HistoryImage) {
      const imageAt = rawMessageTimestampMs(message);
      const commandAt = Number(session?.commandStartedAt || 0);
      if (!active || !imageAt || !commandAt || imageAt < commandAt - 30000) return false;
      return true;
    }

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

