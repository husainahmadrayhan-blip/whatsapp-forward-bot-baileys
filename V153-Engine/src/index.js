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
            !/^à¦†à¦ªà¦¨à¦¾à¦°[-\s]|^your[-_\s]/i.test(value)) {
          process.env[key] = value;
          used++;
        }
      }
      console.log('Bot settings checked: ' + path.join('Bot', filename) + ' (nonempty settings used: ' + used + ')');
    } catch (error) { console.warn(filename + ' à¦ªà§œà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: ' + error.message); }
  }
}
// Local-only policy: public tunnel URL settings are deliberately blank at runtime.
for (const key of ['PUBLIC_URL', 'PUBLIC_REVIEW_URL', 'TUNNEL_URL']) process.env[key] = '';
console.log('[PUBLIC TUNNELS] Cloudflare/localhost.run disabled. Tailscale Funnel serves token Review and password-protected Full React Parser.');
console.log('Local React parser: auto-discovery enabled (V=58); React JSON does NOT require Chrome CDP 9222.');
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
// Office command menu: message-id -> exact existing /à¦†à¦¬à§‡à¦¦à¦¨ command.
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
        Promise.resolve(send(application.jid, `${bad ? 'âŒ BDRIS Error' : 'ðŸ“© BDRIS Status'}: ${detail}`))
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
  console.error(`[VERIFY ${ts}] [${stage}] âŒ ${message}${suffix}`);
}
const TESSERACT_PATH = String(process.env.TESSERACT_PATH || '').trim();

// Windows may briefly block replacing an existing JSON file (EPERM/EACCES).
// A failed state save must not crash the HTTP bridge or disconnect profiles.
let stateSaveCounter = 0;
let stateSaveLastWarning = 0;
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
      // Persisted application rows are loaded for audit/state cleanup only.
      // V155 startup policy abandons every previous application; no Page or
      // BrowserContext is recovered after a Bot restart.
      value.profileLeaseActive = false;
      value.recoveryPending = false;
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
  } catch (error) { console.warn('Saved Bot state load à¦¹à§Ÿà¦¨à¦¿:', error.message); }
}
loadState();

async function abandonPersistedPlaywrightSessions() {
  // Do not attempt BrowserContext/Page recovery after Bot restart.
  // Old applications remain in the audit registry, but are terminal and cannot
  // receive OTP/Submit actions. A fresh command creates a fresh application.
  try {
    const discarded = await playwrightManager.discardExistingSessions();
    console.log(`[V154 SESSION] previous BrowserContexts discarded=${discarded.discarded} host=${discarded.host}`);
  } catch (error) {
    console.warn('[V154 SESSION] old BrowserContext cleanup skipped:', error.message);
  }
  const active = [...applicationSessions.values()].filter(item =>
    item && item.sessionKey &&
    !['completed','cancelled','abandoned-on-restart'].includes(String(item.state || ''))
  );
  const abandonedAt = Date.now();
  let abandoned = 0;
  for (const application of active) {
    const key = String(application.sessionKey);
    application.profileLeaseActive = false;
    application.recoveryPending = false;
    application.state = 'abandoned-on-restart';
    application.abandonedAt = abandonedAt;
    application.abandonReason = 'Bot restarted; previous Playwright session is not restored by design';
    application.lastRecoveryError = '';
    application.retryReady = false;
    applicationSessions.set(key, application);

    const jid = application.jid;
    if (jid) {
      const workflow = sessions.get(jid);
      if (workflow && String(workflow.sessionKey || '') === key) {
        sessions.set(jid, {
          state: 'idle',
          abandonedPreviousSessionKey: key,
          abandonedPreviousAt: abandonedAt
        });
      }
      activeDocuments.delete(jid);
      activeOtpSessions.delete(jid);
      readyQueues.delete(jid);
    }
    abandoned++;
    console.log(`[V154 SESSION] abandoned old application ${key}; fresh application commands are enabled`);
  }
  persistState();
  console.log(`[V154 SESSION] startup policy: restore disabled, abandoned=${abandoned}; new Playwright sessions will start on new application commands`);
  return { abandoned };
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
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}`, 'à¦¸à§à¦¥à¦¾à§Ÿà§€ + à¦¬à¦°à§à¦¤à¦®à¦¾à¦¨ à¦ à¦¿à¦•à¦¾à¦¨à¦¾'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/à§©`, 'à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨ + à¦¸à§à¦¥à¦¾à§Ÿà§€ + à¦¬à¦°à§à¦¤à¦®à¦¾à¦¨ â€” à§© à¦ à¦¿à¦•à¦¾à¦¨à¦¾'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/'`, 'à¦ªà§à¦°à§‹à¦¨à§‹ apostrophe à¦¨à¦¿à§Ÿà¦® (DOB à¦…à¦¨à§à¦¯à¦¾à§Ÿà§€ à¦¨à¦¿à¦œ/à¦ªà¦¿à¦¤à¦¾)'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/'F`, 'à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®à§‡ apostrophe'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/'M`, 'à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®à§‡ apostrophe'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/à¦¹à¦¾à¦‡à¦¡`, 'à§¨à§¦à§§à§©+ à¦¹à¦²à§‡ à¦¨à¦¿à¦œà§‡à¦° à¦¨à¦¾à¦®à§‡ hidden suffix'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/à¦¹à¦¾à¦‡à¦¡F`, 'à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦®à§‡ hidden suffix'],
    [`/à¦†à¦¬à§‡à¦¦à¦¨ ${n}/à¦¹à¦¾à¦‡à¦¡M`, 'à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦®à§‡ hidden suffix']
  ];
}

async function beginOfficeApplicationCommand(jid, commandText) {
  let command;
  try { command=reactApplication.parseCommand(commandText); }
  catch(error){ await send(jid,'à¦…à¦«à¦¿à¦¸ à¦•à¦®à¦¾à¦¨à§à¦¡ à¦¬à§‹à¦à¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message); return false; }
  if(!command?.office){
    console.log('â­ï¸ NOT AN OFFICE APPLICATION COMMAND â†’', String(commandText||'').slice(0,120));
    return false;
  }
  const cancelledCount=await cancelCurrentWorkflow(jid);
  const next={state:'react-format',reviewCommand:command,suppressCertificate:command.suppressCertificate===true,commandAuthorized:true,authorizedJid:jid,commandStartedAt:Date.now()};sessions.set(jid,next);persistState();
  console.log(`[V153 COMMAND] office=${command.office.name} suppressCertificate=${next.suppressCertificate} raw=${String(commandText||'').slice(0,120)}`);
  await send(jid,(cancelledCount?'à¦†à¦—à§‡à¦° à¦…à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ à¦†à¦¬à§‡à¦¦à¦¨ à¦¬à¦¾à¦¤à¦¿à¦² à¦¹à§Ÿà§‡à¦›à§‡à¥¤ ':'')+
    `ðŸ¢ ${command.office.name} âœ“ à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ à¦¦à¦¿à¦¨à¥¤`);
  return true;
}

async function showOfficeCommandMenu(jid, rawOfficeName) {
  let office;
  try { office=reactApplication.findOffice(rawOfficeName); }
  catch(error){ return false; }
  await send(jid,`ðŸ¢ ${office.name}\nà¦à¦‡ à¦…à¦«à¦¿à¦¸à§‡à¦° à¦¯à§‡à¦•à§‹à¦¨à§‹ command-à¦à¦° message-à¦ â¤ï¸/ðŸ‘/ðŸ˜‚ à¦¬à¦¾ à¦¯à§‡à¦•à§‹à¦¨à§‹ emoji reaction à¦¦à¦¿à¦¨à¥¤ Reaction à¦¦à¦¿à¦²à§‡à¦‡ à¦¸à§‡à¦‡ command à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤`);
  for (const [cmd,desc] of officeMenuVariants(office)) {
    // Validate against the real parser before exposing it.
    try { reactApplication.parseCommand(cmd); } catch (_) { continue; }
    const sent=await send(jid,`${cmd}\nâ†³ ${desc}`);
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
  const stage=String(message.stage||'à¦«à¦°à§à¦®').slice(0,80);
  const detail=String(message.message||'BDRIS à¦ªà¦°à¦¬à¦°à§à¦¤à§€ à¦§à¦¾à¦ªà§‡ à¦¯à§‡à¦¤à§‡ à¦¦à§‡à§Ÿà¦¨à¦¿').replace(/\s+/g,' ').slice(0,600);
  if(/CHILD_ORDER_INPUT_REQUIRED/.test(detail)){
    if(application.pendingChildOrder && Date.now()-Number(application.childOrderRequestedAt||0)<2500)return;
    application.pendingChildOrder=true;
    application.childOrderRequestedAt=Date.now();
    applicationSessions.set(application.sessionKey,application);persistState();
    Promise.resolve(send(application.jid,`âš ï¸ BDRIS à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦®à§‡à¦° à¦¸à¦®à¦¸à§à¦¯à¦¾: ${detail.replace(/CHILD_ORDER_INPUT_REQUIRED:\s*/,'')}\n\nà¦à¦‡ à¦†à¦¬à§‡à¦¦à¦¨à§‡à¦° à¦œà¦¨à§à¦¯ à§§â€“à§§à§§ à¦à¦° à¦®à¦§à§à¦¯à§‡ à¦¸à¦ à¦¿à¦• à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦® à¦¶à§à¦§à§ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦²à¦¿à¦–à§‡ à¦ªà¦¾à¦ à¦¾à¦¨à¥¤ à¦†à¦¬à§‡à¦¦à¦¨ à¦¬à¦¾à¦¤à¦¿à¦² à¦¹à§Ÿà¦¨à¦¿à¥¤`)).catch(console.warn);
    return;
  }
  if(application.lastStageError?.stage===stage&&application.lastStageError?.detail===detail&&Date.now()-application.lastStageError.at<30000)return;
  application.lastStageError={stage,detail,at:Date.now()};
  application.retryReady=true;application.lastSubmitError=`${stage}: ${detail}`;
  applicationSessions.set(application.sessionKey,application);persistState();
  Promise.resolve(send(application.jid,`BDRIS ${stage} à¦§à¦¾à¦ªà§‡ à¦¥à§‡à¦®à§‡à¦›à§‡: ${detail}`)).catch(error=>console.warn('Stage error WhatsApp:',error.message));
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
function normalizeOfficeToken(v){return String(v||'').toLowerCase().replace(/[à§¦-à§¯]/g,d=>'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d)).replace(/[\s_â€“â€”-]+/g,'').replace(/à¦…à¦žà§à¦šà¦²|zone|zon|à¦œà§‹à¦¨|à¦œà§à¦¨|à¦œà¦¨/g,'')}
function officeZoneNumber(v){
  const text=String(v||'').replace(/[à§¦-à§¯]/g,d=>'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d));
  const m=text.match(/(?:ZON|ZONE|à¦…à¦žà§à¦šà¦²|à¦œà§‹à¦¨|à¦œà§à¦¨)\s*[_â€“â€”-]?\s*0*(\d{1,2})(?!\d)/i);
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
    String(value).replace(/[à§¦-à§¯]/g, digit => 'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(digit))
  );
  return values.some(value =>
    /(?:^|[^a-z0-9])(?:zone?|zon|à¦…à¦žà§à¦šà¦²|à¦œà§‹à¦¨|à¦œà¦¨|à¦œà§à¦¨)\s*[-_\/ ]?\s*0?1(?![0-9])/iu.test(value) ||
    /(?:^|[^a-z0-9])(?:zone?|zon|à¦…à¦žà§à¦šà¦²|à¦œà§‹à¦¨|à¦œà¦¨|à¦œà§à¦¨)\s*[-_\/ ]?\s*0?7(?![0-9])/iu.test(value)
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
  const north=/à¦‰à¦¤à§à¦¤à¦°|à¦‰à¦“à¦°|à¦‰à¦¤à¦°|north|nort\b|northern|dncc|à¦¢à¦¾à¦•à¦¾\s*à¦‰à¦¤à§à¦¤à¦°/i.test(wantedText);
  const south=/à¦¦à¦•à§à¦·à¦¿à¦£|à¦¦à¦•à§à¦–à¦¿à¦¨|south|dscc|à¦¢à¦¾à¦•à¦¾\s*à¦¦à¦•à§à¦·à¦¿à¦£/i.test(wantedText);
  const zone10=candidates.some(x=>officeZoneNumber(x)===10);
  const ward=String(wanted.address?.ward||'').replace(/[à§¦-à§¯]/g,d=>'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d)).trim();
  if(zone10 && (north || south || ward==='61' || !north)){
    const direction=north&&!south?'north':'south';
    const directed=valid.filter(row=>{
      const rid=String(row.id||'').toUpperCase();
      const rname=String(row.name||'');
      if(direction==='north')return /^(?:NORTH|NORTH_ZON_10)$/.test(rid)||/à¦‰à¦¤à§à¦¤à¦°|north/i.test(rname);
      return /^(?:ZON_10|ZON_10_SOUTH)$/.test(rid)||/à¦¦à¦•à§à¦·à¦¿à¦£|south/i.test(rname);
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
async function persistParsedFormatMapping(jid,session){
  // V153 claims active workflows before the native format handler. Persist here
  // after parsing, using only the applicant DOB and original application chat.
  if(!session?.data?.person?.birthDate){console.warn('[V336 FORMAT DOB MISSING]',jid);await send(jid,'âš ï¸ à¦†à¦¬à§‡à¦¦à¦¨à¦•à¦¾à¦°à§€à¦° DOB à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿; à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œà§‡ à¦¸à§‡à¦­ à¦¹à§Ÿà¦¨à¦¿à¥¤');return false;}
  const signature=crypto.createHash('sha256').update(JSON.stringify([session.raw||'',session.data.person.birthDate])).digest('hex').slice(0,16);
  if(session.formatMappingSignature===signature)return true;
  try{
    if(typeof formatMatchRegistrar!=='function')throw new Error('Format database bridge à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤ à¦¨à§Ÿ');
    session.formatMappingCreatedAt=session.formatMappingCreatedAt||Date.now();
    const record=await formatMatchRegistrar({customerJid:jid,birthDate:session.data.person.birthDate,raw:session.raw||'',createdAt:session.formatMappingCreatedAt,formatSerial:'V153-'+signature});
    if(record?.recordType!=='format')throw new Error('Format database à¦¸à§‡à¦­ à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦¹à§Ÿà¦¨à¦¿');
    session.formatMappingSignature=signature;persistState();
    console.log('[V336 V153 FORMAT MAPPING SAVED]',jid,record.birthDate);
    await send(jid,'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ à¦“ DOB à¦¸à§‡à¦­ à¦¹à§Ÿà§‡à¦›à§‡ âœ…');
    return true;
  }catch(error){
    console.warn('[V336 FORMAT MAPPING FAILED]',jid,error.message);
    await send(jid,'âš ï¸ à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° DOB à¦¸à§‡à¦­ à¦¹à§Ÿà¦¨à¦¿: '+error.message);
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
    if(submittedReactionInFlight.has(id)){console.log(`[REACTION DUPLICATE BLOCKED] ${row.applicationNumber} â†’ ${id}`);return true;}
    submittedReactionInFlight.add(id);
    try{
      const office=resolveReactionOffice({...row.session,officeLabel:row.officeLabel,officeName:row.officeName,officeId:row.officeId});
      if(!office)throw new Error('à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¿à¦¤ Office à¦¶à¦¨à¦¾à¦•à§à¦¤ à¦¹à§Ÿà¦¨à¦¿ à¦…à¦¥à¦¬à¦¾ à¦à¦•à¦¾à¦§à¦¿à¦• à¦­à¦¿à¦¨à§à¦¨ Office à¦®à¦¿à¦²à§‡ à¦—à§‡à¦›à§‡; CMD-à¦à¦° [V301 OFFICE MATCH STAGES] à¦¦à§‡à¦–à§à¦¨à¥¤');
      const target=(String(office.number).replace(/\D/g,'').replace(/^0/,'880'))+'@s.whatsapp.net';
      const person=row.session?.data?.person||{};
      const name=row.nameBn||person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ')||'';
      const english=row.nameEn||person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')||'';
      const dob=row.birthDate||person.birthDate||'';
      const officeLabel=String(row.officeLabel||office.name||office.id||'').replace(/\(?\+?(?:880|0)1[0-9\s-]{8,15}\)?/g,'').trim();
      const details=[
        `à¦†à¦¬à§‡à¦¦à¦¨ à¦¨à¦®à§à¦¬à¦°: ${row.applicationNumber}`,
        `à¦¨à¦¾à¦®: ${name||'à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿'}`,
        `English name: ${english||'à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿'}`,
        `à¦…à¦«à¦¿à¦¸: ${officeLabel||'à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿'}`,
        `à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦–: ${dob||'à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿'}`
      ].join('\n');
      // Persist each successful send before the next network operation. On a retry,
      // reuse the recorded office target and skip confirmed sends.
      if(row.deliveryTarget && row.deliveryTarget!==target && (row.detailsMessageId || Object.keys(row.sentDocumentIds||{}).length))
        throw new Error('à¦†à¦—à§‡à¦° à¦†à¦‚à¦¶à¦¿à¦• à¦¡à§‡à¦²à¦¿à¦­à¦¾à¦°à¦¿à¦° Office à¦¬à¦¦à¦²à§‡à¦›à§‡; à¦­à§à¦² à¦…à¦«à¦¿à¦¸à§‡ à¦¡à§à¦ªà§à¦²à¦¿à¦•à§‡à¦Ÿ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¬à¦¨à§à¦§ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡');
      row.deliveryTarget=target;row.deliveryStatus='sending';persistState();
      if(!row.detailsMessageId){
        const textResult=await socket.sendMessage(target,{text:details});
        if(!textResult?.key?.id)throw new Error('Office-à¦ à¦†à¦¬à§‡à¦¦à¦¨ à¦¤à¦¥à§à¦¯ send confirmation à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
        console.log(`[REACTION DOCUMENT POLICY] ${office.id||office.name} â†’ TEXT ONLY; blocked=${row.blockedDocumentCount}`);
      }
      if (!textOnlyOffice) for(const [index,file] of [...new Set(row.documents||[])].entries()){
        if(row.sentDocumentIds[String(index)]){sent++;continue;}
        if(!file||!fs.existsSync(file))throw new Error(`Document ${index+1} à¦«à¦¾à¦‡à¦² à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿; à¦ªà§à¦¨à¦°à¦¾à§Ÿ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨`);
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
        if(!mediaResult?.key?.id)throw new Error(`Document ${index+1} send confirmation à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿`);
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
        await send(row.jid||jid,`âœ… ${office.name||office.id}: à¦¶à§à¦§à§ à¦†à¦¬à§‡à¦¦à¦¨ à¦¤à¦¥à§à¦¯ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Document à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà¦¨à¦¿${blocked?` (${blocked}à¦Ÿà¦¿ à¦†à¦Ÿà¦•à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡)`:''}à¥¤`);
      }else{
        await send(row.jid||jid,`âœ… ${office.name||office.id}: à¦†à¦¬à§‡à¦¦à¦¨ à¦¤à¦¥à§à¦¯ + ${sent}à¦Ÿà¦¿ Document à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤`);
      }
      console.log(`[REACTION OFFICE HANDOFF] ${row.applicationNumber} â†’ ${office.id||office.name} â†’ docs=${sent} â†’ textOnly=${textOnlyOffice}`);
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
    const targetIds=reactionTargetIds(entry);
    console.log('[V294 REACTION EVENT]',JSON.stringify({jid,targetChat,targetIds,emoji:entry.reaction.text}));
    if(await handleSubmittedApplicationReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Application Office reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleOfficeCommandReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'Office command reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleOfficeFormatDocumentReaction(jid,targetIds,entry.reaction.text,targetChat).catch(error=>{send(jid,'Document reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message).catch(console.warn);return false;}))continue;
    if(await handleGenderReaction(jid,targetIds,entry.reaction.text).catch(error=>{send(jid,'à¦²à¦¿à¦™à§à¦— reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message).catch(console.warn);return false;}))continue;
    await handleReviewReaction(jid,targetIds[0]||'',entry.reaction.text).catch(error=>send(jid,'Reaction-à¦à¦° à¦ªà¦°à§‡ Document à¦§à¦¾à¦ª à¦¶à§à¦°à§ à¦¹à§Ÿà¦¨à¦¿: '+error.message).catch(console.warn));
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
    await send(jid,`âœ… à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¿à¦¤: ${row.command}`);
    await beginOfficeApplicationCommand(jid,row.command);
    return true;
  }
  return false;
}
async function handleOfficeFormatDocumentReaction(jid,targetIds,reactionText,targetChat=jid){
  if(!String(reactionText||'').trim())return false;
  const ids=(Array.isArray(targetIds)?targetIds:[targetIds]).filter(Boolean).map(String);
  for(const id of ids){
    const chat=String(targetChat||jid||'');
    const key=officeFormatDocumentReactionKey(chat,id);
    let row=officeFormatDocumentReactionMap.get(key);
    const consumedAt=officeFormatDocumentReactionConsumed.get(key);
    if(!row && consumedAt && Date.now()-consumedAt<10*60*1000)return true;
    if(!row)continue;

    // Bind by the original image's chat/message pair, not by the reactor's JID.
    const originalChat=String(row.jid||row.message?.key?.remoteJid||'');
    if(chat && originalChat && chat!==originalChat)continue;
    const session=sessions.get(originalChat);
    const valid=session&&session.commandAuthorized===true&&
      String(session.authorizedJid||'')===String(row.authorizedJid||originalChat)&&
      Number(session.commandStartedAt||0)===Number(row.commandStartedAt||0)&&
      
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
      await send(originalChat,'âœ… Document reaction à¦—à§à¦°à¦¹à¦£ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤').catch(()=>{});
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
// FORMAT FLOW RULES 1â€“3 also apply to a quoted Format accepted by a command.
async function ingestQuotedFormatAfterCommand(jid, raw){
  const text=clean(raw||''); if(!text)return false;
  const session=sessions.get(jid); if(!session||session.state!=='react-format')return false;
  const verdict=await module.exports.classifyFormatText(text);
  if(!verdict.isFormat){await send(jid,'à¦à¦‡ quoted message-à¦Ÿà¦¿ Format condition à¦ªà§‚à¦°à¦£ à¦•à¦°à§‡à¦¨à¦¿: '+verdict.reason);return false;}
  session.raw=text; session.preReviewDocuments=true; session.collageEligible=true;
  session.state='collecting-documents'; session.parserPending=true; session.formatDob=verdict.dobRaw||''; sessions.set(jid,session);persistState();
  await send(jid,'âœ… à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Document à¦ªà¦¾à¦ à¦¾à¦¨à¥¤');
  try{
    const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
    if(parsed.fallback) await send(jid,'âš ï¸ API à¦¨à§‡à¦‡ â€¢ Local Rules');
    session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
    await persistParsedFormatMapping(jid,session);
    await askMissingParentOrDocuments(jid,session);
  }catch(error){session.parserPending=false;sessions.set(jid,session);persistState();await send(jid,'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ parse à¦¹à§Ÿà¦¨à¦¿: '+error.message);}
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
      throw new Error('Chrome executable à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ CHROME_PATH à¦¸à§‡à¦Ÿ à¦•à¦°à§à¦¨à¥¤');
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
  if(!executablePath) throw new Error('Review screenshot à¦¨à¦¿à¦¤à§‡ Chrome à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿; CHROME_PATH à¦¦à¦¿à¦¨');
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const data=session?.data||{}, person=data.person||{}, father=data.father||{}, mother=data.mother||{};
  const raw=String(session?.raw||'').trim();
  const full=(a,b)=>[a,b].map(x=>String(x||'').trim()).filter(Boolean).join(' ');
  const line=(label,value)=>`<div class="line"><b>${esc(label)}</b><span>${esc(value||'â€”')}</span></div>`;
  const addrText=a=>[a?.houseRoadBn,a?.villageBn,a?.postOfficeBn,a?.union,a?.upazila,a?.district,a?.division,a?.ward?('à¦“à§Ÿà¦¾à¦°à§à¦¡ - '+a.ward):''].filter(Boolean).join(', ');
  const addrEn=a=>[a?.houseRoadEn,a?.villageEn,a?.postOfficeEn,a?.postCode].filter(Boolean).join(', ');
  const addr=(title,a)=>`<section class="address"><h3>${esc(title)}</h3><p>${esc(addrText(a)||'â€”')}</p><p class="en">${esc(addrEn(a)||'')}</p></section>`;

  // Mark only exact values already present in the original format. Never alter/guess source text.
  const markValues=[
    full(person.firstNameBn,person.lastNameBn), full(person.firstNameEn,person.lastNameEn),
    person.firstNameBn,person.lastNameBn,person.firstNameEn,person.lastNameEn,
    person.birthDate,person.gender,
    father.nameBn,father.nameEn,mother.nameBn,mother.nameEn
  ].map(v=>String(v||'').trim()).filter(v=>v.length>1).sort((a,b)=>b.length-a.length);
  const uniq=[...new Set(markValues)];
  const highlightedRaw=(()=>{
    if(!raw) return 'â€”';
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
  </style></head><body><main class="page"><header class="nameHead"><h1>à¦¬à¦¾à¦‚à¦²à¦¾ à¦¨à¦¾à¦®: ${esc(full(person.firstNameBn,person.lastNameBn)||'â€”')}</h1><h2>English name: ${esc(full(person.firstNameEn,person.lastNameEn)||'â€”')}</h2></header><div class="body"><p class="notice">à¦†à¦¬à§‡à¦¦à¦¨à¦ªà¦¤à§à¦°à¦Ÿà¦¿ à¦¸à¦¾à¦¬à¦®à¦¿à¦Ÿ à¦•à¦°à¦¾à¦° à¦ªà§‚à¦°à§à¦¬à§‡ à¦®à§‚à¦² à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° à¦¸à¦™à§à¦—à§‡ à¦¸à¦•à¦² à¦¤à¦¥à§à¦¯ à¦®à¦¿à¦²à¦¿à§Ÿà§‡ à¦¨à¦¿à¦¨à¥¤</p><div class="reviewLayout"><aside class="sourcePanel"><div class="sourceTitle">à¦®à§‚à¦² à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ</div><div class="raw">${highlightedRaw}</div></aside><div class="reviewRight"><section class="panel"><div class="title">à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨à¦¾à¦§à§€à¦¨ à¦¬à§à¦¯à¦•à§à¦¤à¦¿à¦° à¦ªà¦°à¦¿à¦šà¦¿à¦¤à¦¿</div><div class="grid">${line('à¦¨à¦¾à¦®à§‡à¦° à¦ªà§à¦°à¦¥à¦® à¦…à¦‚à¦¶ à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ',person.firstNameBn)}${line('à¦¨à¦¾à¦®à§‡à¦° à¦¶à§‡à¦· à¦…à¦‚à¦¶ à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ',person.lastNameBn)}${line('à¦¨à¦¾à¦®à§‡à¦° à¦ªà§à¦°à¦¥à¦® à¦…à¦‚à¦¶ à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡',person.firstNameEn)}${line('à¦¨à¦¾à¦®à§‡à¦° à¦¶à§‡à¦· à¦…à¦‚à¦¶ à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡',person.lastNameEn)}${line('à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦– (à¦–à§à¦°à¦¿.)',person.birthDate)}${line('à¦ªà¦¿à¦¤à¦¾ à¦“ à¦®à¦¾à¦¤à¦¾à¦° à¦•à¦¤à¦¤à¦® à¦¸à¦¨à§à¦¤à¦¾à¦¨',person.childOrder)}${line('à¦²à¦¿à¦™à§à¦—',person.gender)}</div></section><div class="addresses">${addr('à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦ à¦¿à¦•à¦¾à¦¨à¦¾',data.birthPlace)}${addr('à¦¸à§à¦¥à¦¾à§Ÿà§€ à¦ à¦¿à¦•à¦¾à¦¨à¦¾',data.permanentAddress)}${addr('à¦¬à¦°à§à¦¤à¦®à¦¾à¦¨ à¦ à¦¿à¦•à¦¾à¦¨à¦¾',data.presentAddress)}</div><div class="parents"><section class="panel"><div class="title">à¦ªà¦¿à¦¤à¦¾à¦° à¦¤à¦¥à§à¦¯</div><div class="grid" style="grid-template-columns:1fr">${line('à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦® à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ',father.nameBn)}${line('à¦ªà¦¿à¦¤à¦¾à¦° à¦¨à¦¾à¦® à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡',father.nameEn)}${line('à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦°',father.brn)}${line('à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–',father.birthDate)}${line('à¦ªà¦¿à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',father.nationality)}</div></section><section class="panel"><div class="title">à¦®à¦¾à¦¤à¦¾à¦° à¦¤à¦¥à§à¦¯</div><div class="grid" style="grid-template-columns:1fr">${line('à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦® à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ',mother.nameBn)}${line('à¦®à¦¾à¦¤à¦¾à¦° à¦¨à¦¾à¦® à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡',mother.nameEn)}${line('à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦°',mother.brn)}${line('à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¨à§à¦® à¦¤à¦¾à¦°à¦¿à¦–',mother.birthDate)}${line('à¦®à¦¾à¦¤à¦¾à¦° à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾',mother.nationality)}</div></section></div></div></div></div><div class="footer">BDRIS Application Review â€¢ Bot generated preview</div></main><script>document.fonts.ready.then(()=>document.body.classList.add('ready')).catch(()=>document.body.classList.add('ready'));setTimeout(()=>document.body.classList.add('ready'),700)</script></body></html>`;
  const browser=await puppeteer.launch({executablePath,headless:true,args:['--no-first-run','--disable-background-networking','--disable-dev-shm-usage']});
  try{const page=await browser.newPage();await page.setViewport({width:1500,height:1000,deviceScaleFactor:1});await page.setContent(html,{waitUntil:'domcontentloaded',timeout:15000});await page.waitForSelector('body.ready .page',{timeout:5000}).catch(()=>{});const target=await page.$('.page');if(!target)throw new Error('Review screenshot layout à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿');return await screenshotVisibleElement(page,target,{type:'jpeg',quality:92},'review-preview');}finally{await browser.close().catch(()=>{});}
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
    <text x="34" y="59" font-family="Nirmala UI, Noto Sans Bengali, sans-serif" font-size="${bnSize}" font-weight="700" fill="#111827">à¦¬à¦¾à¦‚à¦²à¦¾ à¦¨à¦¾à¦®: ${xmlEscape(nameBn||'à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿')}</text>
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
      if (typeof parseAndGenerate !== 'function') throw new Error('Template parser à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
      document.getElementById('raw-data-bn').value = JSON.stringify(record);
      parseAndGenerate();
      const dob = document.getElementById('manual-dob').value;
      if (!dob || !document.querySelector(selector)) throw new Error('à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦– à¦¬à¦¾ template à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
      return dob;
    }, data, english ? '#english-printable-area' : '#printable-area');
    if (birthYearFromData({person:{birthDate:selected}}) !== year)
      throw new Error('Template-à¦à¦° à¦œà¦¨à§à¦®à¦¸à¦¾à¦² à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° à¦œà¦¨à§à¦®à¦¸à¦¾à¦²à§‡à¦° à¦¸à¦™à§à¦—à§‡ à¦®à§‡à¦²à§‡à¦¨à¦¿');
    const printSelector = english ? '#english-printable-area' : '#printable-area';
    // Reproduce the template's Print button output, not its two-column preview.
    // Keeping only a cloned A4 sheet prevents the other card, preview title,
    // overflow crop and responsive scale from entering the WhatsApp image.
    await page.evaluate(selector => {
      const source=document.querySelector(selector);
      if(!source) throw new Error('Print page à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
    await sendImage(jid, image, english ? `à¦Ÿà¦¿à¦•à¦¾ à¦•à¦¾à¦°à§à¦¡ â€¢ à¦œà¦¨à§à¦®à¦¸à¦¾à¦² ${year}` : `à¦ªà§à¦°à¦¤à§à¦¯à§Ÿà¦¨à¦ªà¦¤à§à¦° â€¢ à¦œà¦¨à§à¦®à¦¸à¦¾à¦² ${year}`);
    return image;
  } catch (error) {
    console.error('Certificate image error:', error);
    await send(jid, 'à¦ªà§à¦°à¦¤à§à¦¯à§Ÿà¦¨/à¦Ÿà¦¿à¦•à¦¾ à¦•à¦¾à¦°à§à¦¡à§‡à¦° à¦›à¦¬à¦¿ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¯à¦¾à§Ÿà¦¨à¦¿: ' + error.message);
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
  if(!count) throw new Error('Collage-à¦à¦° à¦›à¦¬à¦¿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
      await sendImage(jid,collage,`âœ… à¦¡à¦•à§ ${queue.buffers.length} à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤à¥¤`);
    }else{
      await send(jid,'âœ… à¦¡à¦•à§ à§§ à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤à¥¤');
    }
    if(session.preReviewDocuments){
      // react-format is parsed before documents so 2013+ missing parent certificates can
      // be requested first. Reuse that exact result here; do not erase Gemini Vision parent fields.
      if(!session.parserResult){
        const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
        if(parsed.fallback) await send(jid,'âš ï¸ API à¦¨à§‡à¦‡ â€¢ Local Rules');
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
        throw new Error('Bot-à¦à¦° à¦ªà§à¦°à¦¤à§à¦¯à§Ÿà¦¨/à¦Ÿà¦¿à¦•à¦¾ à¦•à¦¾à¦°à§à¦¡ à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿');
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
          const prompt=await send(jid,`ðŸŒ à¦¬à¦¿à¦¦à§‡à¦¶à¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨ à¦¶à¦¨à¦¾à¦•à§à¦¤: ${foreign.label.replace(' â€” à¦¬à¦¿à¦¦à§‡à¦¶à¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨','')} (à¦®à¦¿à¦² ${foreign.matchScore}%)à¥¤ à¦¦à§‡à¦¶à¦Ÿà¦¿ à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¨ à¦•à¦°à¦¤à§‡ à¦à¦‡ à¦®à§‡à¦¸à§‡à¦œà§‡ à¦¯à§‡à¦•à§‹à¦¨à§‹ à¦‡à¦®à§‹à¦œà¦¿ Reaction à¦¦à¦¿à¦¨à¥¤`);
          session.pendingForeignCountryMessageId=String(prompt?.key?.id||'');
          sessions.set(jid,session);persistState();
          console.log('[V153 FOREIGN COUNTRY PROMPT]',JSON.stringify({jid,countryId:foreign.address.country,label:foreign.label,score:foreign.matchScore,target:session.pendingForeignCountryMessageId}));
          return;
        }
      }
      if(session.reviewCommand?.mode!=='all'&&!candidates.length&&!session.data?.birthPlace?.district){
        session.state='birthplace-district-required';sessions.set(jid,session);persistState();
        await send(jid,'âš ï¸ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦œà§‡à¦²à¦¾/à¦¦à§‡à¦¶ à¦²à¦¿à¦–à§à¦¨à¥¤ Review-à¦¤à§‡ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§à¦¨à¥¤');
        return;
      }
      if(session.reviewCommand?.mode!=='all'&&candidates.length>1){
        session.state='choose-district';sessions.set(jid,session);persistState();
        await send(jid,'à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦•à§‹à¦¨ à¦œà§‡à¦²à¦¾ à¦¨à§‡à¦¬?\n'+candidates.map((c,i)=>`${i+1}. ${c.label||c.address?.district}`).join('\n')+'\nà¦¶à§à¦§à§ à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨à¥¤');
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
      await send(jid,'à¦†à¦¬à§‡à¦¦à¦¨à¦Ÿà¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨ à¦¨à¦¾à¦•à¦¿ à¦¸à§à¦¥à¦¾à§Ÿà§€ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦¦à¦¿à§Ÿà§‡ à¦•à¦°à¦¬à§‡à¦¨?');
    }
  } catch(error) {
    console.error('Document/React review failed:',error);
    await send(jid,(session?.preReviewDocuments?'Document-à¦à¦° à¦ªà¦° React à¦¯à¦¾à¦šà¦¾à¦‡ à¦¹à§Ÿà¦¨à¦¿: ':'Document collage à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: ')+error.message);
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
  const bn={'à§¦':'0','à§§':'1','à§¨':'2','à§©':'3','à§ª':'4','à§«':'5','à§¬':'6','à§­':'7','à§®':'8','à§¯':'9'};
  return String(value||'').replace(/[à§¦-à§¯]/g,d=>bn[d]);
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
  const brnLabel = /(birth\s*registration\s*(?:no|number|#)?|registration\s*(?:no|number)|brn|à¦œà¦¨à§à¦®\s*à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨\s*(?:à¦¨à¦‚|à¦¨à¦®à§à¦¬à¦°)?|à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨\s*(?:à¦¨à¦‚|à¦¨à¦®à§à¦¬à¦°)?)/i;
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
    /(date\s*of\s*birth|birth\s*date|\bdob\b|à¦œà¦¨à§à¦®\s*à¦¤à¦¾à¦°à¦¿à¦–|à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦–)/i.test(line);
  const isBlockedDateLabel=line=>
    /(date\s*of\s*registration|registration\s*date|issue\s*date|issuance|à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨\s*à¦¤à¦¾à¦°à¦¿à¦–|à¦‡à¦¸à§à¦¯à§)/i.test(line);
  const isBrnLabel=line=>
    /(birth\s*registration|registration\s*(?:no|number)|\bbrn\b|à¦œà¦¨à§à¦®\s*à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨|à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨\s*(?:à¦¨à¦‚|à¦¨à¦®à§à¦¬à¦°))/i.test(line);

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
    if(!executable)return reject(new Error('Tesseract OCR à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ TESSERACT_PATH à¦¸à§‡à¦Ÿ à¦•à¦°à§à¦¨ à¦¬à¦¾ Tesseract-OCR install à¦•à¦°à§à¦¨à¥¤'));

    // First pass keeps normal English field labels. The previous numeric-only
    // whitelist removed "Birth Registration Number" and "Date of Birth", which
    // made field-aware BRN/DOB pairing impossible.
    const args=[imagePath,outputBase,'-l','eng','--psm','6',...extraArgs];
    const child=spawn(executable,args,{windowsHide:true,stdio:['ignore','ignore','pipe']});
    let stderr='';
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('OCR timeout à¦¹à§Ÿà§‡à¦›à§‡'));},VERIFY_OCR_TIMEOUT_MS);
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
    verifyError('TABS','Verify tabs à¦–à§‹à¦²à¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿',error?.message||String(error));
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
    verifyTerm('OCR',`#${index} OCR à¦¶à§à¦°à§`);
    const extracted=await ocrVerificationImageFile(filePath,key);
    record.ocrCandidates={brn:extracted.brnCandidates||[],dob:extracted.dobCandidates||[]};
    const pairs=Array.isArray(extracted.pairs)?extracted.pairs:[];
    verifyTerm('OCR',`#${index} OCR à¦¶à§‡à¦·`,`BRN candidates=${record.ocrCandidates.brn.length}; DOB candidates=${record.ocrCandidates.dob.length}; valid pairs=${pairs.length}`);
    if(record.ocrCandidates.brn.length) verifyTerm('OCR',`#${index} BRN candidates`,record.ocrCandidates.brn.join(', '));
    if(record.ocrCandidates.dob.length) verifyTerm('OCR',`#${index} DOB candidates`,record.ocrCandidates.dob.join(', '));
    if(!pairs.length)throw new Error('OCR à¦¥à§‡à¦•à§‡ BRN + DOB-à¦à¦° à¦¸à¦ à¦¿à¦• pair à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
          lastError='HTTP 200 à¦¹à¦²à§‡à¦“ person data à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿';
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
    if(record.status!=='VERIFIED')throw new Error(lastError||'à¦•à§‹à¦¨à§‹ BRN + DOB pair verify à¦¹à§Ÿà¦¨à¦¿');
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
    await send(jid,`ðŸ”Ž ${items.length}à¦Ÿà¦¿ Image verify à¦¶à§à¦°à§ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ ${VERIFY_CONCURRENCY}à¦Ÿà¦¿ worker à¦à¦•à¦¸à¦¾à¦¥à§‡ OCR/Verification à¦•à¦°à¦›à§‡à¥¤ Terminal-à¦ à¦ªà§à¦°à¦¤à¦¿à¦Ÿà¦¿ à¦§à¦¾à¦ª à¦¦à§‡à¦–à¦¾ à¦¯à¦¾à¦¬à§‡à¥¤`);
    const results=await runVerifyWorkers(items,jid);
    const ok=results.filter(x=>x?.status==='VERIFIED').length;
    const failed=results.length-ok;
    verifyTerm('BATCH',`Verify batch SUMMARY`, `total=${results.length}; success=${ok}; failed=${failed}`);
    for(const r of results){ if(r?.status!=='VERIFIED') verifyError('SUMMARY',`#${r?.index||'?'} ${r?.sourceImage||''}`,r?.error||'unknown failure'); }
    // Do not send thousands of WhatsApp messages. Persist every record locally
    // and send only periodic progress plus a final summary.
    for(let i=VERIFY_PROGRESS_EVERY;i<=results.length;i+=VERIFY_PROGRESS_EVERY){
      const done=results.slice(0,i),doneOk=done.filter(x=>x?.status==='VERIFIED').length;
      await send(jid,`â³ Verify progress: ${i}/${results.length}\nà¦¸à¦«à¦²: ${doneOk}\nà¦¬à§à¦¯à¦°à§à¦¥: ${i-doneOk}`);
    }
    const batchFile=path.join(VERIFY_RESULTS_DIR,`batch-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
    fs.writeFileSync(batchFile,JSON.stringify({jid,createdAt:new Date().toISOString(),count:results.length,success:ok,failed,results},null,2),'utf8');
    // Also write a compact CSV-like JSONL index for very large batches.
    const jsonlFile=path.join(VERIFY_RESULTS_DIR,`batch-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jsonl`);
    fs.writeFileSync(jsonlFile,results.map(x=>JSON.stringify(x)).join('\n')+'\n','utf8');
    await send(jid,`ðŸ Verify batch à¦¶à§‡à¦·à¥¤\nà¦®à§‹à¦Ÿ: ${results.length}\nà¦¸à¦«à¦²: ${ok}\nà¦¬à§à¦¯à¦°à§à¦¥: ${failed}\nJSON: ${path.basename(batchFile)}\nJSONL: ${path.basename(jsonlFile)}`);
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
  if(queue.items.length>=VERIFY_MAX_IMAGES){await send(jid,`à¦à¦• batch-à¦ à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š ${VERIFY_MAX_IMAGES}à¦Ÿà¦¿ image à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à¦¬à§‡à¥¤`);return;}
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
  if(count===1 || count%VERIFY_PROGRESS_EVERY===0) await send(jid,`ðŸ“¥ Verify Image ${count}/${VERIFY_MAX_IMAGES} à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦°à¦“ image à¦ªà¦¾à¦ à¦¾à¦¤à§‡ à¦ªà¦¾à¦°à§‡à¦¨à¥¤`);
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
    await send(jid,'à¦à¦‡ Document à¦†à¦—à§‡ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡â€”duplicate à¦¬à¦¾à¦¦ à¦¦à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡.');return;
  }
  if(mediaId&&queue.mediaIds.includes(mediaId)){await send(jid,'à¦à¦‡ Document à¦†à¦—à§‡ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡â€”duplicate à¦¬à¦¾à¦¦ à¦¦à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤');return;}
  if(queue.buffers.length>=6){
    await send(jid,'à¦à¦•à¦Ÿà¦¿ collage-à¦ à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š à§¬à¦Ÿà¦¿ à¦›à¦¬à¦¿ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à¦¬à§‡à¥¤');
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
    ? `ðŸ“Ž à¦¡à¦•à§ ${queue.buffers.length}/6 âœ“`
    : `ðŸ“Ž à¦¡à¦•à§ ${queue.buffers.length}/6 âœ“`);
  const caption=message.message?.imageMessage?.caption||message.message?.documentMessage?.caption||'';
  const role=parentRoleFromCaption(caption);
  if(role){
    try {
      const extracted=await ocrVerificationImageFile(imagePath,`parent-${role}`);
      const fields=parseParentCertificateText(extracted.text);
      if(!fields){
        await send(jid,`âš ï¸ ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦›à¦¬à¦¿à¦¤à§‡ à¦¨à¦¿à¦°à§à¦­à¦°à¦¯à§‹à¦—à§à¦¯ à§§à§­ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° BRN à¦“ à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦– à¦à¦•à¦¸à¦™à§à¦—à§‡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ JSON à¦¬à¦¦à¦²à¦¾à¦¨à§‹ à¦¹à§Ÿà¦¨à¦¿à¥¤ à¦ªà¦°à¦¿à¦·à§à¦•à¦¾à¦° à¦›à¦¬à¦¿ à¦ªà¦¾à¦ à¦¾à¦¨, à¦…à¦¥à¦¬à¦¾ à¦®à§‚à¦² JSON-à¦ à¦¤à¦¥à§à¦¯ à¦¸à¦‚à¦¶à§‹à¦§à¦¨ à¦•à¦°à§à¦¨à¥¤`);
      }else{
        const session=sessions.get(jid);
        if(session?.state==='collecting-documents'){
          if(!session.data)session.pendingParentCertificates??={};
          if(session.data)session.data[role]={...(session.data[role]||{}),brn:fields.brn,birthDate:fields.birthDate};
          else session.pendingParentCertificates[role]=fields;
          sessions.set(jid,session);
          persistState();
          await send(jid,`âœ… ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ ${session.data?'JSON-à¦ à¦¬à¦¸à§‡à¦›à§‡':'React à¦¯à¦¾à¦šà¦¾à¦‡à§Ÿà§‡à¦° à¦œà¦¨à§à¦¯ à¦°à¦¾à¦–à¦¾ à¦¹à§Ÿà§‡à¦›à§‡'}: ${role}.brn = ${fields.brn}, ${role}.birthDate = ${fields.birthDate}à¥¤ à¦®à§‚à¦² à¦›à¦¬à¦¿à¦° à¦¸à¦™à§à¦—à§‡ à¦®à¦¿à¦²à¦¿à§Ÿà§‡ à¦¨à¦¿à¦¨à¥¤`);
        }
      }
    }catch(error){
      await send(jid,`âš ï¸ ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦›à¦¬à¦¿à¦° OCR à¦¹à§Ÿà¦¨à¦¿: ${error.message}à¥¤ JSON à¦¬à¦¦à¦²à¦¾à¦¨à§‹ à¦¹à§Ÿà¦¨à¦¿à¥¤`);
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
      const key=part.toLowerCase().replace(/[^a-z0-9à§¦-à§¯à§¦-à§¯]+/g,' ').replace(/\s+/g,' ').trim();
      if(seen.has(key))return false;seen.add(key);return true;
    }).join(', ');
  };
  for(const key of ['birthEn','permanentEn','presentEn'])out[key]=canonicalizeEnglish(out[key]);
  const dictionary=[
    ['à¦¢à¦¾à¦•à¦¾ à¦¦à¦•à§à¦·à¦¿à¦£ à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨','Dhaka South City Corporation'],
    ['à¦¢à¦¾à¦•à¦¾ à¦‰à¦¤à§à¦¤à¦° à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨','Dhaka North City Corporation'],
    ['à¦¬à¦°à¦¿à¦¶à¦¾à¦² à¦¬à¦¿à¦­à¦¾à¦—','Barishal Division'],['à¦¢à¦¾à¦•à¦¾ à¦¬à¦¿à¦­à¦¾à¦—','Dhaka Division'],
    ['à¦šà¦Ÿà§à¦Ÿà¦—à§à¦°à¦¾à¦® à¦¬à¦¿à¦­à¦¾à¦—','Chattogram Division'],['à¦–à§à¦²à¦¨à¦¾ à¦¬à¦¿à¦­à¦¾à¦—','Khulna Division'],
    ['à¦°à¦¾à¦œà¦¶à¦¾à¦¹à§€ à¦¬à¦¿à¦­à¦¾à¦—','Rajshahi Division'],['à¦°à¦‚à¦ªà§à¦° à¦¬à¦¿à¦­à¦¾à¦—','Rangpur Division'],
    ['à¦¸à¦¿à¦²à§‡à¦Ÿ à¦¬à¦¿à¦­à¦¾à¦—','Sylhet Division'],['à¦®à§Ÿà¦®à¦¨à¦¸à¦¿à¦‚à¦¹ à¦¬à¦¿à¦­à¦¾à¦—','Mymensingh Division'],
    ['à¦ªà¦Ÿà§à§Ÿà¦¾à¦–à¦¾à¦²à§€','Patuakhali'],['à¦®à¦¿à¦°à§à¦œà¦¾à¦—à¦žà§à¦œ','Mirzaganj'],
    ['à¦¨à§Ÿà¦¾à¦ªà¦¾à§œà¦¾','Nayapara'],['à¦¦à¦¨à¦¿à§Ÿà¦¾','Dania'],['à¦¢à¦¾à¦•à¦¾','Dhaka'],
    ['à¦¬à¦°à¦¿à¦¶à¦¾à¦²','Barishal'],['à¦…à¦žà§à¦šà¦²','Zone'],['à¦“à§Ÿà¦¾à¦°à§à¦¡','Ward'],
    ['à¦¬à¦¿à¦­à¦¾à¦—','Division'],['à¦œà§‡à¦²à¦¾','District'],['à¦‰à¦ªà¦œà§‡à¦²à¦¾','Upazila'],
    ['à¦¸à¦¿à¦Ÿà¦¿ à¦•à¦°à§à¦ªà§‹à¦°à§‡à¦¶à¦¨','City Corporation']
  ];
  const digit=s=>String(s).replace(/[à§¦-à§¯]/g,c=>String('à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(c)));
  // Transliteration fallback for place names absent from the dictionary. It is
  // approximate; never use it to overwrite an official English spelling.
  const vowels={'à¦¾':'a','à¦¿':'i','à§€':'i','à§':'u','à§‚':'u','à§ƒ':'ri','à§‡':'e','à§ˆ':'oi','à§‹':'o','à§Œ':'ou'};
  const letters={'à¦…':'O','à¦†':'A','à¦‡':'I','à¦ˆ':'I','à¦‰':'U','à¦Š':'U','à¦':'E','à¦':'Oi','à¦“':'O','à¦”':'Ou','à¦•':'k','à¦–':'kh','à¦—':'g','à¦˜':'gh','à¦™':'ng','à¦š':'ch','à¦›':'chh','à¦œ':'j','à¦':'jh','à¦ž':'n','à¦Ÿ':'t','à¦ ':'th','à¦¡':'d','à¦¢':'dh','à¦£':'n','à¦¤':'t','à¦¥':'th','à¦¦':'d','à¦§':'dh','à¦¨':'n','à¦ª':'p','à¦«':'f','à¦¬':'b','à¦­':'bh','à¦®':'m','à¦¯':'j','à§Ÿ':'y','à¦°':'r','à¦²':'l','à¦¶':'sh','à¦·':'sh','à¦¸':'s','à¦¹':'h','à§œ':'r','à§':'rh','à¦‚':'ng','à¦ƒ':'h','à¦':'n'};
  function transliterate(value){
    let v=digit(value).trim();
    for(const [bn,en] of dictionary)v=v.split(bn).join(en);
    let result='';
    for(let i=0;i<v.length;i++){
      const c=v[i];
      if(c==='à§'){continue;}
      if(vowels[c]){result=result.replace(/a$/,'')+vowels[c];continue;}
      if(letters[c]){result+=letters[c]+(v[i+1]==='à§'||vowels[v[i+1]]?'':'a');continue;}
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
  const bnDigits=v=>String(v).replace(/[0-9]/g,c=>'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'[Number(c)]);
  const bnParts=split(a.birthBn).filter(x=>!/(?:^|\s)à¦¬à¦¿à¦­à¦¾à¦—\s*$/.test(x));
  // Source JSON may contain the Bangla post office omitted from BDRIS's
  // flattened address text. Only use it if it was actually provided.
  const postBn=String(birth.postOfficeBn||'').trim();
  const postEn=String(birth.postOfficeEn||'').trim();
  const normalized=x=>String(x).replace(/[\s\-â€“â€”]+/g,'').toLowerCase();
  if(postBn && !bnParts.some(x=>normalized(x)===normalized(postBn))){
    const wardIndex=bnParts.findIndex(x=>/^à¦“à§Ÿà¦¾à¦°à§à¦¡\s*[-â€“:]?/i.test(x));
    bnParts.splice(wardIndex<0?Math.min(1,bnParts.length):wardIndex,0,postBn);
  }
  const bn=bnParts.map(x=>bnDigits(x)).join(', ');
  const completed=completeBdrisAddressEnglish({birthBn:a.birthBn,birthEn:a.birthEn}).birthEn;
  let enParts=split(completed).filter(x=>!(/\bdivision\s*$/i.test(x)||/à¦¬à¦¿à¦­à¦¾à¦—\s*$/.test(x)));
  if(postEn&&!enParts.some(x=>normalized(x)===normalized(postEn))){
    const wardIndex=enParts.findIndex(x=>/^ward\s*[-â€“:]?/i.test(x));
    enParts.splice(wardIndex<0?Math.min(1,enParts.length):wardIndex,0,postEn);
  }
  // Preserve BDRIS's English spellings. Only remove duplicate exact tokens.
  const seen=new Set();enParts=enParts.filter(x=>{const k=normalized(x);if(seen.has(k))return false;seen.add(k);return true;});
  return {bn,en:enParts.join(', ')};
}
function birthPlaceMessage(addresses,session){
  const a=formatBirthplaceForDelivery(addresses,session);
  const lines=[];
  if(a.bn)lines.push('à¦¬à¦¾à¦‚à¦²à¦¾: '+a.bn);
  if(a.en)lines.push('English: '+a.en);
  return lines.length?lines.join('\n'):'ðŸ“ BDRIS submit page-à¦ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤';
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
async function askMissingParentOrDocuments(jid,session){
  const role=nextMissingParent(session.data);
  if(role){session.state='waiting-parent-certificate';session.pendingParentRole=role;sessions.set(jid,session);persistState();
    await send(jid,`${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à§§à§­ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨ à¦¨à¦®à§à¦¬à¦°/à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦– à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡ à¦¨à§‡à¦‡à¥¤ à¦à¦–à¦¨ ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦œà¦¨à§à¦® à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨à§‡à¦° à¦ªà¦°à¦¿à¦·à§à¦•à¦¾à¦° à¦›à¦¬à¦¿ à¦ªà¦¾à¦ à¦¾à¦¨à¥¤ Gemini à¦¶à§à¦§à§ BRN + DOB à¦ªà§œà¦¬à§‡; à¦…à¦¨à§à¦®à¦¾à¦¨ à¦•à¦°à¦¬à§‡ à¦¨à¦¾à¥¤`);return true;}
  session.state='collecting-documents';sessions.set(jid,session);persistState();
  await send(jid,'ðŸ“Ž à¦¡à¦•à§ (à§¬à¦Ÿà¦¿)');return false;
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
  if (!result?.previewOpened) throw new Error('Playwright Preview page à¦–à§‹à¦²à§‡à¦¨à¦¿');
  const shot = result.screenshot ? Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/, ''), 'base64') : Buffer.alloc(0);
  if (!shot.length) throw new Error('BDRIS Preview à¦–à§à¦²à§‡à¦›à§‡ à¦•à¦¿à¦¨à§à¦¤à§ final screenshot à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: ' + (result.screenshotError || 'Playwright capture à¦¬à§à¦¯à¦°à§à¦¥'));
  if (result.screenshotPath && session) { session.previewScreenshotPath = result.screenshotPath; applicationSessions.set(sessionKey, session); persistState(); }
  const sent = await sendImage(jid, shot, 'BDRIS à¦¶à§‡à¦· à¦ªà§‡à¦œ â€¢ OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹à¦° à¦†à¦—à§‡à¦° à¦ªà§‚à¦°à§à¦£ à¦†à¦¬à§‡à¦¦à¦¨ à¦¤à¦¥à§à¦¯');
  if (!sent?.key?.id) throw new Error('BDRIS Preview screenshot WhatsApp-à¦ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦¹à§Ÿà¦¨à¦¿');
  console.log('[BDRIS PREVIEW] Playwright final screenshot sent before OTP request');
  return {targetId:'', shotSent:true};
}

const normalizeDigits = value => String(value || '').replace(/[à§¦-à§¯]/g, d => 'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d)).replace(/\D/g, '');

function shortOtpError(error){
  const message=String(error?.message||'');
  console.warn('[OTP SEND ERROR]',message);
  if(error?.code==='OTP_LIMIT'||/OTP_LIMIT|limit|exceed|à¦¸à§€à¦®à¦¾|à¦²à¦¿à¦®à¦¿à¦Ÿ|à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š|à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦¤à§‡ à¦ªà¦¾à¦°à¦¬à§‡à¦¨/i.test(message))return `âŒ BDRIS OTP Limit: ${message.replace(/^.*?OTP_LIMIT\s*/,'').slice(0,260)}`;
  if(/à¦®à§‡à¦¯à¦¼à¦¾à¦¦ à¦¶à§‡à¦· à¦¹à¦¯à¦¼à¦¨à¦¿|à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦· à¦¹à§Ÿà¦¨à¦¿|à¦®à§‡à¦¯à¦¼à¦¾à¦¦ à¦¶à§‡à¦· à¦¹à§Ÿà¦¨à¦¿|not expired/i.test(message))return 'ðŸ” à¦†à¦—à§‡à¦° OTP à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à§à¦¨à¥¤';
  if(/timeout|timed out/i.test(message))return 'âš ï¸ OTP API à¦¸à¦¾à§œà¦¾ à¦ªà§‡à¦¤à§‡ à¦¦à§‡à¦°à¦¿ à¦¹à¦šà§à¦›à§‡à¥¤ SMS à¦ªà§‡à§Ÿà§‡à¦›à§‡à¦¨ à¦•à¦¿ à¦¨à¦¾ à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦•à¦°à§à¦¨; à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦¨à¦¾ à¦¹à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦ªà¦¾à¦ à¦¾à¦¬à§‡à¦¨ à¦¨à¦¾à¥¤';
  return `âš ï¸ OTP request à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¯à¦¾à§Ÿà¦¨à¦¿: ${message.slice(0,450)}`;
}

async function sendOtpForSession(session, phone) {
  const source=session.otpKeeperData||session.data||{};
  const applicant=source.applicant||session.data?.applicant||{};
  const otpContext={
    relation:applicant.relation||'SELF',
    applicantName:applicant.name||source.person?.nameEn||[source.person?.firstNameEn,source.person?.lastNameEn].filter(Boolean).join(' '),
    applicantBrn:applicant.brn||'', applicantDob:applicant.dob||'',
    officeAddressType:source.officeType||session.data?.officeType||'BIRTHPLACE',
    personNameBn:source.person?.nameBn||[source.person?.firstNameBn,source.person?.lastNameBn].filter(Boolean).join(' '),
    personNameEn:source.person?.nameEn||[source.person?.firstNameEn,source.person?.lastNameEn].filter(Boolean).join(' '),
    fatherNameEn:source.father?.nameEn||'', motherNameEn:source.mother?.nameEn||''
  };
  const result=await requestPlaywright(session.jid,'SEND_OTP',{
    sessionKey:session.sessionKey, phone, otpContext,
    csrfTokenMode:session.manualOtpKeeperActive===true
  },45000);
  if(!result?.ok){
    const detail=String(result?.message||result?.responseText||'OTP response à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿').slice(0,500);
    const error=new Error(session.manualOtpKeeperActive?`[BDRIS_CSRF_OTP] ${detail}`:`[UDC_OTP_RESPONSE] ${detail}`);
    if(result?.httpStatus)error.httpStatus=result.httpStatus;
    if(result?.code)error.code=result.code;
    throw error;
  }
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
  const result = await requestPlaywright(session.jid, 'SUBMIT_OTP', {sessionKey:session.sessionKey, otp, phone:session.phone}, 45000);
  const screenshot = result.screenshot ? Buffer.from(String(result.screenshot).replace(/^data:image\/png;base64,/,''), 'base64') : Buffer.alloc(0);
  return {applicationNumber:result.applicationNumber||'', serverMessage:result.serverMessage||'BDRIS à¦†à¦¬à§‡à¦¦à¦¨ à¦—à§à¦°à¦¹à¦£ à¦•à¦°à§‡à¦›à§‡', status:result.status||'success', addresses:result.addresses||{}, screenshot, screenshotPath:result.screenshotPath||'', screenshotError:result.screenshotError||'', preSubmitSent, targetId:''};
}

function officeType(text) {
  const v = clean(text).toLowerCase().replace(/\s+/g, '');
  if (/à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨|à¦œà¦¨à§à¦®|birthplace|birth/.test(v)) return 'BIRTHPLACE';
  if (/à¦¸à§à¦¥à¦¾à§Ÿà§€|à¦¸à§à¦¥à¦¾à¦¯à¦¼à§€|permanent/.test(v)) return 'PERMANENT';
  return '';
}

async function startManualOtpKeeper(jid){
  const candidates=[...applicationSessions.values()]
    .filter(x=>x&&x.jid===jid&&!['completed','cancelled','abandoned-on-restart'].includes(x.state))
    .sort((a,b)=>(b.otpReadyAt||b.createdAt||0)-(a.otpReadyAt||a.createdAt||0));
  const session=candidates.find(x=>x.state==='preview-error')||candidates[0];
  if(!session){await send(jid,'/Otp Keper à¦šà¦¾à¦²à¦¾à¦¨à§‹à¦° à¦®à¦¤à§‹ à¦•à§‹à¦¨à§‹ pending à¦†à¦¬à§‡à¦¦à¦¨ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤');return;}
  await requestPlaywright(jid,'CREATE_MANUAL_OTP_KEEPER',{sessionKey:session.sessionKey},60000);
  delete session.otpKeeperData;
  session.manualOtpKeeperActive=true;
  session.phone='';
  session.state='awaiting-phone';
  session.otpReadyAt=Date.now();
  activeOtpSessions.set(jid,session);
  applicationSessions.set(session.sessionKey,session);
  persistState();
  await send(jid,'ðŸ” à¦•à§‹à¦¡ à¦ªà¦¾à¦ à¦¾à¦¤à§‡ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');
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
  if ((session.doc || 0) >= 2) throw new Error('à§¨à¦Ÿà¦¿ Document à¦‡à¦¤à§‹à¦®à¦§à§à¦¯à§‡ upload à¦¹à§Ÿà§‡à¦›à§‡à¥¤');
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
    else await send(jid, `ðŸ“Ž à¦†à¦¬à§‡à¦¦à¦¨ ${session.shortId}: à¦šà¦¿à¦•à¦¿à§Žà¦¸à¦¾ Document à¦ªà¦¾à¦ à¦¾à¦¨à¥¤`);
  } else {
    console.log(`[DOCUMENT UPLOAD] ${session.shortId}: à¦šà¦¿à¦•à¦¿à§Žà¦¸à¦¾ Document uploaded; opening Preview`);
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
      console.log(`[OTP READY] ${session.shortId || session.sessionKey} â†’ ${jid} â†’ awaiting-phone`);
      try{
        await send(jid, `ðŸ” OTP à¦—à§‡à¦›à§‡à¥¤ à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨à¥¤`);
        console.log(`[OTP PROMPT SENT] ${session.shortId || session.sessionKey} â†’ ${jid}`);
      }catch(promptError){
        console.warn(`[OTP PROMPT SEND FAILED] ${session.shortId || session.sessionKey}: ${promptError.message}`);
      }
    } catch (e) {
      session.state = 'preview-error';session.retryReady=true;session.lastSubmitError=String(e?.message||e);
      applicationSessions.set(session.sessionKey, session);
      persistState();
      await send(jid, 'Preview/OTP page à¦–à§‹à¦²à¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: ' + e.message);
    }
  }
}

async function queueDocument(message, session, jid) {
  if (uploadLocks.get(jid)) throw new Error('à¦†à¦—à§‡à¦° Document à¦à¦–à¦¨à§‹ upload à¦¹à¦šà§à¦›à§‡à¥¤ à¦•à¦¿à¦›à§à¦•à§à¦·à¦£ à¦…à¦ªà§‡à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨à¥¤');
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
  if(!documents.length||documents.length>2) throw new Error('Retry/Auto upload-à¦à¦° à¦œà¦¨à§à¦¯ à§§â€“à§¨à¦Ÿà¦¿ prepared Document à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨');
  uploadLocks.set(jid,true);
  session.preparedUploadStarted=true;
  applicationSessions.set(session.sessionKey,session);
  persistState();
  try{
    for(let index=session.doc||0;index<documents.length;index++){
      const item=documents[index];
      if(!item?.file||!fs.existsSync(item.file)) throw new Error(`Prepared Document ${index+1} file à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿`);
      await uploadDocumentBuffer(fs.readFileSync(item.file),item.name||`prepared-document-${index+1}.jpg`,session,jid,true);
    }
    session.reactionDocumentFiles=[...new Set(documents.map(item=>item.file).filter(Boolean))];
    if(documents.length===1) await send(jid,'ðŸ“Ž à¦¦à§à¦¬à¦¿à¦¤à§€à§Ÿ à¦¡à¦•à§ à¦¦à¦¿à¦¨');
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
        await send(jid, session.lastStageError?.detail && Date.now()-session.lastStageError.at<120000 ? `BDRIS ${session.lastStageError.stage} à¦§à¦¾à¦ªà§‡ à¦¥à§‡à¦®à§‡à¦›à§‡: ${session.lastStageError.detail}` : 'Document upload à¦¬à§à¦¯à¦°à§à¦¥: '+error.message);
      });
    }else{
      await send(jid, `à¦†à¦¬à§‡à¦¦à¦¨ ${session.shortId}: à¦¸à¦¬ à¦¤à¦¥à§à¦¯ à¦ªà§‚à¦°à¦£ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦ªà¦¿à¦¤à¦¾/à¦®à¦¾à¦¤à¦¾ Document à¦ªà¦¾à¦ à¦¾à¦¨à¥¤`);
    }
    return;
  }
  readyQueues.set(jid, queue);
  persistState();
}

async function startReviewedApplication(jid,session) {
  if(!session.reviewApproved){await send(jid,'à¦†à¦—à§‡ WhatsApp review à¦›à¦¬à¦¿à¦¤à§‡ reaction à¦¦à¦¿à¦¨ à¦…à¦¥à¦¬à¦¾ React à¦²à¦¿à¦‚à¦•à§‡ à¦¤à¦¥à§à¦¯ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§‡ à¦¸à¦®à§à¦®à¦¤à¦¿ à¦¦à¦¿à¦¨à¥¤');return;}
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
      ? `à¦†à¦ªà¦¨à¦¾à¦° à¦¨à¦¿à¦°à§à¦§à¦¾à¦°à¦¿à¦¤ ${profileDisplay(assigned)} à¦à¦–à¦¨ ${ids.includes(assigned)?'à¦¬à§à¦¯à¦¸à§à¦¤':'offline'}à¥¤`
      : `â³ à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦–à¦¾à¦²à¦¿ à¦¨à§‡à¦‡ (à¦¸à¦‚à¦¯à§à¦•à§à¦¤ ${ids.length}, à¦¬à§à¦¯à¦¸à§à¦¤ ${ids.filter(id=>occupied.has(id)).length})à¥¤`)
      +' à¦†à¦¬à§‡à¦¦à¦¨ à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿà¥¤ /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦¦à¦¿à¦¨; à¦¤à¦¾à¦°à¦ªà¦° Review-à¦¤à§‡ à¦¨à¦¤à§à¦¨ Reaction à¦¦à¦¿à¦¨à¥¤');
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
      await send(jid, `â³ à¦†à¦¬à§‡à¦¦à¦¨ Queue-à¦¤à§‡ à¦°à¦¾à¦–à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦ªà¦¨à¦¾à¦° à¦…à¦¬à¦¸à§à¦¥à¦¾à¦¨ ${bnNumber(started.queuePosition)}à¥¤ à¦†à¦—à§‡à¦° à¦†à¦¬à§‡à¦¦à¦¨à¦—à§à¦²à§‹à¦° à¦œà¦¾à§Ÿà¦—à¦¾ à¦–à¦¾à¦²à¦¿ à¦¹à¦²à§‡à¦‡ à¦¸à§à¦¬à§Ÿà¦‚à¦•à§à¦°à¦¿à§Ÿà¦­à¦¾à¦¬à§‡ à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤`);
    }
  }catch(error){
    console.error(`[V153 START REVIEWED] failed id=${session.shortId||'n/a'}:`, error?.stack || error?.message || error);
    applicationSessions.delete(session.sessionKey);
    session.state='address';session.profileLeaseActive=false;session.profileId='';session.sessionKey='';session.retryReady=true;session.lastSubmitError=String(error?.message||error);sessions.set(jid,session);persistState();
    await send(jid,'à¦†à¦¬à§‡à¦¦à¦¨ à¦«à¦¿à¦² à¦¶à§à¦°à§ à¦¹à§Ÿà¦¨à¦¿: '+error.message+'à¥¤ à¦†à¦¬à¦¾à¦° /start-reviewed à¦²à¦¿à¦–à§à¦¨à¥¤');
  }
}

async function finishReactReview(jid,session){
  // V136: if gender is missing, send TWO separate WhatsApp choice messages.
  // The reaction emoji itself is irrelevant; the reacted message ID selects the gender.
  const currentGender=String(session.parserResult?.data?.person?.gender||'').trim().toUpperCase();
  if(!['MALE','FEMALE','THIRD_GENDER'].includes(currentGender)){
    const maleMessage=await send(jid,'ðŸ‘¨ à¦ªà§à¦°à§à¦·');
    const femaleMessage=await send(jid,'ðŸ‘© à¦®à¦¹à¦¿à¦²à¦¾');
    if(!maleMessage?.key?.id || !femaleMessage?.key?.id) throw new Error('à¦²à¦¿à¦™à§à¦— à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¨ message ID à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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

  const sent=await sendImage(jid,image,`ðŸ“‹ ${session.reviewCommand.office.name} â€¢ ðŸ‘`);
  if(!sent?.key?.id) throw new Error('Review à¦›à¦¬à¦¿à¦° WhatsApp message ID à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
      await send(jid,`ðŸ”— à¦¤à¦¥à§à¦¯ à¦¯à¦¾à¦šà¦¾à¦‡/à¦¸à¦‚à¦¶à§‹à¦§à¦¨: ${reviewBase}/?review=${encodeURIComponent(review.token)}${session.reviewCommand?.mode==='birthPresent'?'&copyPermanent=1':''}
à¦¸à¦®à§à¦®à¦¤à¦¿à¦¤à§‡ à¦Ÿà¦¿à¦• à¦¦à¦¿à¦²à§‡ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤`).catch(()=>{});
    }else{
      console.warn('[TAILSCALE REVIEW] HTTPS URL was not ready within 5 minutes; local review remains available. Check Tailscale login/Funnel permissions.');
    }
  })();
}

async function restartReviewedApplication(jid,session,reason='retry'){
  if(!session?.data?.person)throw new Error('à¦†à¦¬à§‡à¦¦à¦¨à§‡à¦° JSON à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
  await send(jid,reason==='retry-no-edit'?'ðŸ”„ à¦•à§‹à¦¨à§‹ à¦¸à¦‚à¦¶à§‹à¦§à¦¨ à¦•à¦°à¦¾ à¦¹à§Ÿà¦¨à¦¿à¥¤ à¦†à¦—à§‡à¦° à¦šà¦²à¦®à¦¾à¦¨ à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦¬à¦¨à§à¦§ à¦•à¦°à§‡ à¦à¦•à¦‡ JSON à¦“ Documents à¦¦à¦¿à§Ÿà§‡ à¦¨à¦¤à§à¦¨ à¦•à¦°à§‡ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡à¥¤':'ðŸ” à¦†à¦—à§‡à¦° Verified JSON à¦“ Documents à¦¦à¦¿à§Ÿà§‡ à¦†à¦¬à¦¾à¦° à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡à¥¤').catch(()=>{});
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
  await send(jid,`âœ… à¦²à¦¿à¦™à§à¦—: ${gender==='MALE'?'à¦ªà§à¦°à§à¦·':'à¦®à¦¹à¦¿à¦²à¦¾'}`).catch(()=>{});
  session.state='react-format';
  sessions.set(jid,session);persistState();
  await finishReactReview(jid,session);
  return true;
}

// V153 three-address command guard: review edits must never replace the office's
// original birthplace/permanent/present selection for /à¦†à¦¬à§‡à¦¦à¦¨ OFFICE/à§©.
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
        await send(jid,'âš ï¸ à¦à¦–à¦¨à¦“ à¦•à§‹à¦¨à§‹ à¦–à¦¾à¦²à¦¿ à¦“ à¦¸à¦‚à¦¯à§à¦•à§à¦¤ Profile à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦¦à¦¿à§Ÿà§‡ Profile à¦¸à§‡à¦Ÿ à¦•à¦°à§‡ à¦†à¦¬à¦¾à¦° à¦¨à¦¤à§à¦¨ Reaction à¦¦à¦¿à¦¨à¥¤');
      }else{
        await send(jid,'âœ… à¦¨à¦¤à§à¦¨ Reaction à¦ªà¦¾à¦“à§Ÿà¦¾ à¦—à§‡à¦›à§‡à¥¤ à¦‰à¦ªà¦²à¦¬à§à¦§ Profile-à¦ à¦†à¦¬à§‡à¦¦à¦¨ à¦ªà¦¾à¦ à¦¾à¦¨à§‹à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦¹à¦šà§à¦›à§‡â€¦');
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
        else throw new Error('Review status à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+String(current?.status||'unknown'));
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
        throw new Error('Approved Review à¦¥à§‡à¦•à§‡ à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ JSON à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
      }
      if(typeof approved.raw==='string'&&approved.raw.trim()) session.raw=approved.raw;
      if(approved.result&&typeof approved.result==='object') session.parserResult=approved.result;
      session.data=restoreThreeAddressOfficeSelection(session,approved.data,'reaction');
      console.log(`[V180 REVIEW CONSENT] approved JSON reused token=${String(session.reviewToken).slice(0,10)} birthUnion=${session.data?.birthPlace?.union||''} birthWard=${session.data?.birthPlace?.ward||''}`);
    }
    session.reviewApproved=true;
    session.reviewConsentInFlight=false;
    sessions.set(jid,session);persistState();
    await send(jid,'âœ… à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡â€¦').catch(()=>{});
    await beginReviewDocuments(jid,session);
  }catch(error){
    session.reviewConsentInFlight=false;
    sessions.set(jid,session);persistState();
    await send(jid,'Reaction à¦¸à¦®à§à¦®à¦¤à¦¿ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message).catch(()=>{});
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
    session.reviewApproved=true;session.state='address';sessions.set(jid,session);persistState();
    console.log(`[V153 REVIEW DOCUMENTS] prepared documents found; starting Playwright session=${String(session.shortId||'')}`);
    await startReviewedApplication(jid,session);
    return;
  }
  session.reviewApproved=true;session.state='collecting-documents';session.collageEligible=true;sessions.set(jid,session);persistState();
  console.log(`[V153 REVIEW DOCUMENTS] document collection opened session=${String(session.shortId||'')}`);

  // Never make the six-document prompt wait for local Chromium/certificate
  // rendering. That renderer is optional and can be slow or unavailable on a
  // headless server. Ask for the required documents first, then generate the
  // year certificate independently in the background.
  await send(jid,'ðŸ“Ž à¦¡à¦•à§ (à§¬à¦Ÿà¦¿)');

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
    if(!data?.person||!data?.birthPlace||!data?.permanentAddress||!data?.presentAddress)throw new Error('React à¦¥à§‡à¦•à§‡ à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ JSON à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
      await send(jid,'âœ… à¦¸à¦‚à¦¶à§‹à¦§à¦¿à¦¤ à¦¤à¦¥à§à¦¯ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦—à§‡à¦›à§‡à¥¤ à¦†à¦—à§‡à¦° Documents à¦°à§‡à¦–à§‡ à¦¸à¦‚à¦¶à§‹à¦§à¦¿à¦¤ JSON à¦¦à¦¿à§Ÿà§‡ à¦à¦•à¦‡ à¦†à¦¬à§‡à¦¦à¦¨ à¦†à¦¬à¦¾à¦° à¦ªà§‚à¦°à¦£ à¦¹à¦šà§à¦›à§‡à¥¤');
      await restartReviewedApplication(jid,session,'retry-edited');
    }else{
      await send(jid,'âœ… à¦¸à¦‚à¦¶à§‹à¦§à¦¿à¦¤ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡à¥¤');
      await beginReviewDocuments(jid,session);
    }
   }catch(error){
      const msg=String(error?.message||error||'');
      console.warn('React review status:',msg);
      if(/à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦·|à¦²à¦¿à¦‚à¦• à¦­à§à¦²|not found|404|expired|invalid review/i.test(msg)){
        // Terminal review token: stop the 5-second polling loop for this stale token.
        // Keep the rest of the session data intact; a new review can create a new token.
        if(session.reviewToken||session.retryReviewToken){
          const expiredToken=session.retryReviewToken||session.reviewToken;
          console.log('ðŸ§¹ EXPIRED REACT REVIEW TOKEN CLEARED â†’', String(expiredToken).slice(0,10)+'â€¦');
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
function bnNumber(n){return String(n).replace(/\d/g,d=>'à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'[Number(d)]);}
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
  if(existing && !normalizeProfileEmail(existing) && !/^Playwright session(?:\s*\(|$)/iu.test(existing) && !/^à¦°à¦¾à§Ÿà¦¹à¦¾à¦¨\s*[à§¦-à§¯\d]+$/u.test(existing)) return existing;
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
  if(/^(?:à¦¬à¦¾à¦¦|à¦®à§à¦›à§à¦¨|remove|off)$/i.test(arg)){
    const candidates=[...new Set([
      ...ids,
      ...[...userProfileAssignments.values()],
      ...[...applicationSessions.values()].filter(x=>x?.profileLeaseActive===true||!['cancelled','completed'].includes(String(x?.state||''))).map(x=>x?.profileId).filter(Boolean)
    ])].filter(Boolean);
    if(!candidates.length){await send(jid,'à¦¬à¦¾à¦¦ à¦¦à§‡à¦“à§Ÿà¦¾à¦° à¦®à¦¤à§‹ à¦•à§‹à¦¨à§‹ Profile lock/assignment à¦¨à§‡à¦‡à¥¤');return;}
    const st=sessions.get(jid)||{state:'idle'};
    st.state='profile-release-choice';st.profileReleaseChoices=candidates;st.profileReleaseRequestedAt=Date.now();
    sessions.set(jid,st);persistState();
    const lines=candidates.map((id,i)=>{
      const owner=profileOwner(id);
      const busy=occupiedProfileIds().has(id);
      const status=busy?'à¦†à¦¬à§‡à¦¦à¦¨ à¦šà¦²à¦›à§‡':owner?(owner===jid?'à¦†à¦ªà¦¨à¦¾à¦° à¦œà¦¨à§à¦¯ à¦¸à§‡à¦Ÿ':'à¦…à¦¨à§à¦¯ user-à¦à¦° à¦œà¦¨à§à¦¯ à¦¸à§‡à¦Ÿ'):'lock/assignment à¦†à¦›à§‡';
      return `${i+1}. ${profileDisplay(id)}`;
    }).join('\n');
    await send(jid,`ðŸ§¹ à¦•à§‹à¦¨ Profile-à¦à¦° lock/à¦†à¦¬à§‡à¦¦à¦¨ à¦¬à¦¾à¦¤à¦¿à¦² à¦•à¦°à¦¬à§‡à¦¨?\n\n${lines}\n\nà¦¬à¦¾à¦¦ à¦¦à¦¿à¦¤à§‡ à¦¶à§à¦§à§ à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨ (à¦¯à§‡à¦®à¦¨ 1)à¥¤\nà¦¸à¦¬à¦—à§à¦²à§‹ à¦›à¦¾à§œà¦¤à§‡: à¦¸à¦¬\nà¦¬à¦¾à¦¤à¦¿à¦² à¦•à¦°à¦¤à§‡: cancel`);return;
  }
  if(!ids.length){await send(jid,'Playwright Browser session pool à¦šà¦¾à¦²à§ à¦¨à§‡à¦‡à¥¤ PLAYWRIGHT_MAX_SESSIONS à¦¸à§‡à¦Ÿà¦¿à¦‚ à¦ªà¦°à§€à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨à¥¤');return;}
  const listing=()=>ids.map((id,i)=>`${i+1}. ${profileDisplay(id)}`).join('\n');
  if(!arg){
    const st=sessions.get(jid)||{state:'idle'}; if(st.state!=='profile-await-new-reaction')st.state='profile-choice'; sessions.set(jid,st); persistState();
    await send(jid,(current?`à¦†à¦ªà¦¨à¦¾à¦° profile: ${profileDisplay(current)}à¥¤ ${ids.includes(current)?'à¦¸à¦‚à¦¯à§à¦•à§à¦¤ à¦†à¦›à§‡à¥¤':'à¦à¦–à¦¨ à¦¸à¦‚à¦¯à§à¦•à§à¦¤ à¦¨à§‡à¦‡à¥¤'}\n\n`:'')+`${listing()}\nà¦ªà¦°à¦¿à¦¬à¦°à§à¦¤à¦¨ à¦•à¦°à¦¤à§‡ à¦¶à§à¦§à§ à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨ (à¦¯à§‡à¦®à¦¨ 3)à¥¤ à¦–à§à¦²à§‡ à¦¦à¦¿à¦¤à§‡: /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦¬à¦¾à¦¦à¥¤`);return;
  }
  let selected='',label='';
  {
    const match=arg.match(/^(\d+)(?:\s+(.{1,32}))?$/u);
    if(match){selected=ids[Number(match[1])-1]||'';label=(match[2]||'').trim();}
    else selected=ids.find(id=>profileDisplay(id).toLocaleLowerCase()===arg.toLocaleLowerCase())||'';
  }
  if(!selected){await send(jid,`à¦à¦•à¦Ÿà¦¿ à¦–à¦¾à¦²à¦¿ profile à¦¬à§‡à¦›à§‡ à¦¨à¦¿à¦¨: /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² 1 à¦…à¦¥à¦¬à¦¾ à¦¨à¦¾à¦®à¦¸à¦¹ /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² 1 A\n${listing()}`);return;}
  if(profileOwner(selected)&&profileOwner(selected)!==jid){await send(jid,'à¦à¦‡ profile à¦…à¦¨à§à¦¯ user-à¦à¦° à¦œà¦¨à§à¦¯ à¦¸à§‡à¦Ÿ à¦•à¦°à¦¾ à¦†à¦›à§‡à¥¤ à¦…à¦¨à§à¦¯ à¦¨à¦®à§à¦¬à¦° à¦¬à¦¾à¦›à§à¦¨à¥¤');return;}
  if(occupied.has(selected)&&current!==selected){await send(jid,'à¦à¦‡ profile-à¦ à¦†à¦¬à§‡à¦¦à¦¨ à¦šà¦²à¦®à¦¾à¦¨à¥¤ à¦–à¦¾à¦²à¦¿ profile à¦¬à¦¾à¦›à§à¦¨à¥¤');return;}
  if(current&&current!==selected&&[...applicationSessions.values()].some(item=>item.jid===jid&&item.profileId===current&&!['cancelled','completed'].includes(item.state))){
    await send(jid,'à¦†à¦ªà¦¨à¦¾à¦° à¦¬à¦°à§à¦¤à¦®à¦¾à¦¨ à¦†à¦¬à§‡à¦¦à¦¨ à¦šà¦²à¦®à¦¾à¦¨à¥¤ à¦¸à§‡à¦Ÿà¦¿ à¦¶à§‡à¦· à¦¹à¦“à§Ÿà¦¾à¦° à¦ªà¦°à§‡ profile à¦¬à¦¦à¦²à¦¾à¦¨à¥¤');return;
  }
  if(label){
    if([...label].length>32||/[^\p{L}\p{N} _.-]/u.test(label)){await send(jid,'Profile à¦¨à¦¾à¦® à§§â€“à§©à§¨ à¦…à¦•à§à¦·à¦°à§‡à¦° à¦¸à¦¾à¦§à¦¾à¦°à¦£ à¦¨à¦¾à¦® à¦¦à¦¿à¦¨à¥¤');return;}
    if(ids.some(id=>id!==selected&&profileDisplayNames.get(id)?.toLocaleLowerCase()===label.toLocaleLowerCase())){await send(jid,'à¦à¦‡ à¦¨à¦¾à¦®à§‡ à¦…à¦¨à§à¦¯ profile à¦†à¦›à§‡à¥¤ à¦†à¦²à¦¾à¦¦à¦¾ à¦¨à¦¾à¦® à¦¦à¦¿à¦¨à¥¤');return;}
    profileDisplayNames.set(selected,label);
  }
  userProfileAssignments.set(jid,selected);
  const st=sessions.get(jid); if(st?.state==='profile-choice'){st.state='idle';sessions.set(jid,st);}
  persistState();
  await send(jid,`à¦†à¦ªà¦¨à¦¾à¦° à¦œà¦¨à§à¦¯ ${profileDisplay(selected)} à¦¸à§à¦¥à¦¾à§Ÿà§€à¦­à¦¾à¦¬à§‡ à¦¸à§‡à¦Ÿ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦ªà¦°à§‡à¦° /à¦†à¦¬à§‡à¦¦à¦¨ à¦à¦‡ Playwright session-à¦ à¦šà¦²à¦¬à§‡à¥¤`);
}

async function requestPlaywright(target, action, data = {}, timeout = 60000) {
  // Existing workflow actions are dispatched directly to the local Playwright manager.
  const run = async () => {
    switch (action) {
      case 'START_APPLICATION': return playwrightManager.startApplication({sessionKey:data.sessionKey, json:data.json, raw:data.raw||'', officeType:data.officeType || 'BIRTHPLACE'});
      case 'CHILD_ORDER_REPLY': { const result = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_CHILD_ORDER_REPLY', sessionKey:data.sessionKey, value:data.value}); if (!result?.ok) throw new Error(result?.error || 'à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦® à¦—à§à¦°à¦¹à¦£ à¦¹à§Ÿà¦¨à¦¿'); return result; }
      case 'CREATE_MANUAL_OTP_KEEPER': return playwrightManager.createManualOtpKeeper({sessionKey:data.sessionKey});
      case 'UPLOAD_FILE': return playwrightManager.uploadFile({sessionKey:data.sessionKey, base64:data.base64, fileName:data.fileName, mimeType:data.mimeType, index:data.index});
      case 'FINALIZE_PREVIEW': return playwrightManager.finalizePreview({sessionKey:data.sessionKey, relation:data.relation || 'SELF'});
      case 'SCREENSHOT': return playwrightManager.screenshot({sessionKey:data.sessionKey, fullPage:data.fullPage!==false});
      case 'SEND_OTP': return playwrightManager.sendOtp({sessionKey:data.sessionKey, phone:data.phone, otpContext:data.otpContext||{}, csrfTokenMode:data.csrfTokenMode===true});
      case 'PREPARE_OTP_SCREENSHOT': {
        const filled = await playwrightManager.dispatch(data.sessionKey, {type:'BDRIS_ACTION', action:'SUBMIT_OTP', value:data.otp, otp:data.otp, phone:data.phone});
        if (!filled?.ok) throw new Error(filled?.error || 'OTP à¦¬à¦¸à¦¾à¦¨à§‹ à¦¯à¦¾à§Ÿà¦¨à¦¿');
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
<h1>Bot OTP Box</h1><div class="sub">à¦à¦–à¦¾à¦¨à§‡ à¦•à¦¿à¦›à§ à¦²à¦¿à¦–à¦¤à§‡ à¦¬à¦¾ à¦šà¦¾à¦ªà¦¤à§‡ à¦¹à¦¬à§‡ à¦¨à¦¾à¥¤ Bot WhatsApp à¦¥à§‡à¦•à§‡ à¦¤à¦¥à§à¦¯ à¦¨à¦¿à§Ÿà§‡ à¦¨à¦¿à¦œà§‡ à¦°à¦¾à¦–à¦¬à§‡à¥¤</div>
<div id="current" class="current">à¦šà¦²à¦®à¦¾à¦¨ à¦†à¦¬à§‡à¦¦à¦¨ à¦–à§‹à¦à¦œà¦¾ à¦¹à¦šà§à¦›à§‡â€¦</div>
<div class="box">à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦°<div id="phone" class="value">â€”</div></div>
<div class="box">User-à¦à¦° OTP<div id="otp" class="value">â€”</div></div>
<div id="status" class="status">à¦…à¦ªà§‡à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨â€¦</div>
<div class="meta">à¦à¦‡ page à¦¶à§à¦§à§ mobile/OTP à¦—à§à¦°à¦¹à¦£à§‡à¦° boxà¥¤ OTP-à¦à¦° à¦•à¦¾à¦œ à¦®à§‚à¦² isolated Playwright session-à¦à¦‡ à¦šà¦²à¦¬à§‡; à¦†à¦²à¦¾à¦¦à¦¾ Keeper tab à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿ à¦¨à¦¾à¥¤</div></div></div>
<script>
const $=id=>document.getElementById(id), status=(text,ok)=>{const n=$('status');n.textContent=text;n.className='status '+(ok===true?'ok':ok===false?'bad':'')};
async function loadCurrent(){try{const r=await fetch('/api/otp/current');const j=await r.json();if(!j.session){$('current').textContent='à¦à¦–à¦¨ OTP-à¦à¦° à¦•à¦¾à¦œ à¦šà¦²à¦›à§‡ à¦¨à¦¾à¥¤';$('phone').textContent='â€”';$('otp').textContent='â€”';status('à¦¦à§à¦‡à¦Ÿà¦¿ Document upload à¦¶à§‡à¦· à¦¹à¦²à§‡ Bot à¦à¦‡ box à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦¬à§‡à¥¤');return}const s=j.session;$('current').textContent='à¦†à¦¬à§‡à¦¦à¦¨ '+s.shortId+' â€” '+(s.name||'à¦¨à¦¾à¦® à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');$('phone').textContent=s.phone||'User-à¦à¦° à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦°à§‡à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ';$('otp').textContent=s.receivedOtp||'User-à¦à¦° OTP-à¦à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ';if(s.state==='submitting-otp')status('OTP à¦ªà¦¾à¦“à§Ÿà¦¾ à¦—à§‡à¦›à§‡à¥¤ Bot à¦†à¦—à§‡à¦° BDRIS last page-à¦ Submit à¦•à¦°à¦›à§‡â€¦',true);else if(s.state==='awaiting-otp')status('OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Bot WhatsApp-à¦ User-à¦à¦° OTP-à¦à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ à¦†à¦›à§‡à¥¤');else status('Bot WhatsApp-à¦ User-à¦à¦° à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦°à§‡à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ à¦†à¦›à§‡à¥¤')}catch(e){status('Bot-à¦à¦° à¦¸à¦™à§à¦—à§‡ à¦¸à¦‚à¦¯à§‹à¦— à¦¹à§Ÿà¦¨à¦¿: '+e.message,false)}}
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

function applicationMappingsHtml(){return `<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DOB / ID Mapping</title><style>body{font-family:system-ui,sans-serif;margin:18px;background:#f5f7fb;color:#172033}h1{font-size:22px}.card{background:white;padding:14px;border-radius:12px;box-shadow:0 2px 12px #0001}button,input{padding:9px;border:1px solid #ccd4df;border-radius:7px}input{width:min(340px,90%)}.bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:9px;border-bottom:1px solid #e5e7eb;overflow-wrap:anywhere}th{background:#f1f5f9;position:sticky;top:0}.wrap{overflow:auto;max-height:75vh}.muted{color:#64748b;font-size:12px}</style><h1>ðŸ“š DOB / ID Mapping List</h1><p class="muted">à¦²à§‹à¦•à¦¾à¦² à¦¬à¦Ÿ à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦¸à§‡à¦° à¦†à¦¬à§‡à¦¦à¦¨, DOB, BRN/ID, Customer ID à¦à¦¬à¦‚ stateà¥¤</p><div class="card"><div class="bar"><input id="q" placeholder="ID / DOB / customer à¦–à§à¦à¦œà§à¦¨"><button onclick="loadRows()">Refresh</button><span id="count"></span></div><div class="wrap"><table><thead><tr><th>à¦†à¦¬à§‡à¦¦à¦¨/Session ID</th><th>BRN/ID</th><th>DOB</th><th>Customer WhatsApp ID</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table></div></div><script>let all=[];function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}async function loadRows(){try{const r=await fetch('/api/application-mappings',{cache:'no-store'});const j=await r.json();all=j.rows||[];render()}catch(e){document.getElementById('rows').innerHTML='<tr><td colspan="5">à¦²à§‹à¦¡ à¦¹à§Ÿà¦¨à¦¿: '+esc(e.message)+'</td></tr>'}}function render(){const q=document.getElementById('q').value.toLowerCase();const rows=all.filter(x=>JSON.stringify(x).toLowerCase().includes(q));document.getElementById('count').textContent='à¦®à§‹à¦Ÿ '+rows.length+'à¦Ÿà¦¿';document.getElementById('rows').innerHTML=rows.map(x=>'<tr><td>'+esc(x.id)+'</td><td>'+esc(x.brn||'-')+'</td><td>'+esc(x.dob||'-')+'</td><td>'+esc(x.customer||'-')+'</td><td>'+esc(x.state||'-')+'</td></tr>').join('')||'<tr><td colspan="5">à¦•à§‹à¦¨à§‹ à¦°à§‡à¦•à¦°à§à¦¡ à¦¨à§‡à¦‡</td></tr>'}document.getElementById('q').addEventListener('input',render);loadRows();setInterval(loadRows,15000)</script></html>`}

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
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return res.end(JSON.stringify({ok:false,error:'Review token à¦¸à¦ à¦¿à¦• à¦¨à§Ÿ'}));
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
            await send(jid, session.lastStageError?.detail && Date.now()-session.lastStageError.at<120000 ? `BDRIS ${session.lastStageError.stage} à¦§à¦¾à¦ªà§‡ à¦¥à§‡à¦®à§‡à¦›à§‡: ${session.lastStageError.detail}` : 'Document upload à¦¬à§à¦¯à¦°à§à¦¥: '+error.message);
          });
        }else{
          const nextNo = (session.doc || 0) + 1;
          send(jid, `à¦†à¦¬à§‡à¦¦à¦¨ ${session.shortId}: Document page readyà¥¤ ${nextNo === 1 ? 'à¦ªà¦¿à¦¤à¦¾/à¦®à¦¾à¦¤à¦¾' : 'à¦šà¦¿à¦•à¦¿à§Žà¦¸à¦¾'} Document à¦ªà¦¾à¦ à¦¾à¦¨à¥¤`);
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
    console.error(`Port ${PORT} à¦…à¦¨à§à¦¯ program à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦›à§‡à¥¤ à¦¸à§‡à¦Ÿà¦¿ à¦¬à¦¨à§à¦§ à¦•à¦°à§‡ Bot à¦†à¦¬à¦¾à¦° à¦šà¦¾à¦²à¦¾à¦¨à¥¤`);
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
const dashboardToken = loadDashboardToken();
const dashboardPort = Number(process.env.DASHBOARD_PORT || 8792);
const dashboardOrigins = String(process.env.DASHBOARD_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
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
      console.error(`à¦à¦‡ Baileys auth session à¦‡à¦¤à¦¿à¦®à¦§à§à¦¯à§‡ à¦…à¦¨à§à¦¯ Bot process à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦›à§‡ (PID ${pid})à¥¤`);
      console.error('à¦¦à§à¦¬à¦¿à¦¤à§€à§Ÿ Bot à¦šà¦¾à¦²à¦¾à¦¨à§‹ à¦¹à§Ÿà¦¨à¦¿, à¦•à¦¾à¦°à¦£ à¦à¦¤à§‡ WhatsApp connection closed â†’ 440 (connectionReplaced) à¦¹à¦¤à§‡ à¦ªà¦¾à¦°à§‡à¥¤');
      return false;
    }

    try { fs.unlinkSync(AUTH_LOCK_FILE); }
    catch (removeError) {
      console.error('à¦ªà§à¦°à§‹à¦¨à§‹ WhatsApp lock à¦«à¦¾à¦‡à¦² à¦¸à¦°à¦¾à¦¨à§‹ à¦¯à¦¾à§Ÿà¦¨à¦¿:', removeError.message);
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
    // Embedded mode receives reactions from the master transport on EACH newly
    // created Baileys socket, including sockets created after reconnect.
    if (!externalSocket) currentSocket.ev.on('messages.reaction', handleIncomingReactionEntries);
    if (!externalSocket) currentSocket.ev.on('connection.update', update => {
      if (socket !== currentSocket || generation !== whatsappGeneration) return;

      if (update.qr) {
        console.log('WhatsApp QR scan à¦•à¦°à§à¦¨:');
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
          console.error('WhatsApp connection closed â†’ 440 (connectionReplaced).');
          console.error('à¦à¦‡ auth session à¦…à¦¨à§à¦¯ Baileys socket/process à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦›à§‡ à¦•à¦¿ à¦¨à¦¾ à¦ªà¦°à§€à¦•à§à¦·à¦¾ à¦•à¦°à§à¦¨à¥¤ Bot auto-reconnect à¦•à¦°à¦¬à§‡ à¦¨à¦¾à¥¤');
          return;
        }

        if (isLoggedOut) {
          console.error('WhatsApp logged out. à¦†à¦¬à¦¾à¦° QR scan à¦•à¦°à¦¤à§‡ à¦¹à¦¬à§‡à¥¤');
          return;
        }

        console.warn(`WhatsApp connection closed (code ${statusCode || 'unknown'}). 3s à¦ªà¦°à§‡ reconnect à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦¹à¦¬à§‡à¥¤`);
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
      // Register every incoming image (not just document-message attachments),
      // including view-once/ephemeral-wrapped images, after an office command
      // has opened this format/document intake. Ordinary chat reactions remain inert.
      if(!reacted && hasImageMedia(message) && session.commandAuthorized===true &&
         String(session.authorizedJid||'')===String(jid) && 
         ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(String(session.state||''))){
        const documentMessageId=String(message.key?.id||'');
        if(documentMessageId){
          const registryKey=officeFormatDocumentReactionKey(jid,documentMessageId);
          officeFormatDocumentReactionMap.set(registryKey,{
            jid, message, messageId:documentMessageId,
            authorizedJid:String(session.authorizedJid||jid),
            commandStartedAt:Number(session.commandStartedAt||0),
            createdAt:Date.now()
          });
          const expiry=Date.now()-24*60*60*1000;
          for(const [key,row] of officeFormatDocumentReactionMap)if(Number(row.createdAt||0)<expiry)officeFormatDocumentReactionMap.delete(key);
        }
      }
      // V258: a numeric reply resumes only this sender's pinned BDRIS session.
      const childNumber=text.replace(/[à§¦-à§¯]/g,d=>String('à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(d))).trim();
      const pendingChild=[...applicationSessions.values()].filter(a=>a?.jid===jid&&a.pendingChildOrder===true&&!['cancelled','completed'].includes(a.state));
      if(!reacted && pendingChild.length && /^(?:[1-9]|10|11)$/.test(childNumber)){
        if(pendingChild.length!==1){await send(jid,'à¦à¦•à¦¾à¦§à¦¿à¦• à¦†à¦¬à§‡à¦¦à¦¨ à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦®à§‡à¦° à¦…à¦ªà§‡à¦•à§à¦·à¦¾à§Ÿ à¦†à¦›à§‡à¥¤ à¦¸à¦ à¦¿à¦• à¦†à¦¬à§‡à¦¦à¦¨à¦Ÿà¦¿ à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¨ à¦•à¦°à¦¾ à¦ªà§à¦°à§Ÿà§‹à¦œà¦¨à¥¤');continue;}
        const app=pendingChild[0];
        try{
          const result=await requestPlaywright(jid,'CHILD_ORDER_REPLY',{sessionKey:app.sessionKey,value:childNumber},20000);
          if(result?.ok===false)throw new Error(result.error||'BDRIS à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦¨à§‡à§Ÿà¦¨à¦¿');
          app.pendingChildOrder=false;applicationSessions.set(app.sessionKey,app);persistState();
          await send(jid,`âœ… à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦® ${childNumber} BDRIS-à¦ à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦ªà¦°à¦¬à¦°à§à¦¤à§€ à¦§à¦¾à¦ª à¦¯à¦¾à¦šà¦¾à¦‡ à¦¹à¦šà§à¦›à§‡à¥¤`);
        }catch(error){await send(jid,'à¦¸à¦¨à§à¦¤à¦¾à¦¨ à¦•à§à¦°à¦® à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message);}
        continue;
      }
      // V290: the inner V153 authorization gate must recognize the same office
      // shortcuts that the MAIN ROUTER already routes here. Otherwise /à§¯/ and
      // /à§¯/à§© are silently dropped before the numericOfficeShortcut handler.
      const numericOfficeInput=/^\/\s*[à§¦-à§¯0-9]{1,2}(?=\s*(?:\/|$))/u.test(text);
      let namedOfficeInput=false;
      if(!numericOfficeInput && /^\/[^\s]+/u.test(text)) {
        const officePart=text.slice(1).split('/')[0].trim();
        try { reactApplication.findOffice(officePart); namedOfficeInput=true; } catch (_) {}
      }
      const explicitV153Command=/^\/(?:à¦†à¦¬à§‡à¦¦à¦¨|abedon|cancel|retry|à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²|profiles|verify|verify-done|start-reviewed|otp\s*(?:keper|keeper))(?:\s|$)/iu.test(text) || numericOfficeInput || namedOfficeInput;
      const authAge=Date.now()-Number(session?.commandStartedAt||0);
      const exactAuthorized=session?.commandAuthorized===true &&
        String(session.authorizedJid||'')===String(jid) &&
        Number(session.commandStartedAt||0)>0 &&
        authAge>=0 && authAge<=6*60*60*1000 &&
        !['idle','completed','cancelled','failed','error','preview-error'].includes(String(session.state||'idle'));
      // Non-command traffic must never revive/continue a legacy or another-ID session.
      // Reactions are handled below because office/review reaction is itself an explicit user action.
      // V171: bare replies such as `3` after `/à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦¬à¦¾à¦¦` or `/à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²`
      // are explicit continuations of the profile menu. They must pass this gate
      // even though they are not slash commands and do not carry application authority.
      // V214: /Cancel must always be accepted, including idle /à¦†à¦¬à§‡à¦¦à¦¨ and pending office menus.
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
        await send(jid,hadPending?'â›” /à¦†à¦¬à§‡à¦¦à¦¨ à¦¬à¦¾à¦¤à¦¿à¦² à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦—à§‡à¦° à¦•à¦®à¦¾à¦¨à§à¦¡, Review à¦“ Reaction à¦†à¦° à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦•à¦°à¦¬à§‡ à¦¨à¦¾à¥¤':'âœ… /Cancel à¦—à§à¦°à¦¹à¦£ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦•à§‹à¦¨à§‹ à¦†à¦¬à§‡à¦¦à¦¨ à¦šà¦¾à¦²à§ à¦¨à§‡à¦‡à¥¤');
        // Do not make the cancellation acknowledgement wait for Chrome/CDP timeouts.
        cancelCurrentWorkflow(jid).catch(error=>console.warn('[V214 CANCEL CLEANUP]',error?.stack||error));
        continue;
      }
      const profileMenuContinuation=['profile-release-choice','profile-choice'].includes(String(session?.state||''));
      // V226: accept only an exact answer to an existing profile menu.
      // Preserve every original profile handler, lock-release rule and /Cancel flow.
      const profileMenuReply = !reacted && (
        (session?.state === 'profile-release-choice' && /^(?:[1-9][0-9]*|à¦¸à¦¬|cancel)$/iu.test(text.trim())) ||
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
          if(!foreign){countrySession.state='birthplace-district-required';sessions.set(jid,countrySession);persistState();await send(jid,'âš ï¸ à¦¦à§‡à¦¶à§‡à¦° à¦ªà§à¦°à¦¸à§à¦¤à¦¾à¦¬ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦¦à§‡à¦¶ à¦†à¦¬à¦¾à¦° à¦²à¦¿à¦–à§à¦¨à¥¤');continue;}
          countrySession.parserResult=countrySession.parserResult||{data:countrySession.data||{},addressCandidates:[]};
          countrySession.parserResult.addressCandidates=[foreign];
          countrySession.candidateIndex=0;
          countrySession.state='react-format';
          delete countrySession.pendingForeignCountryCandidate;
          delete countrySession.pendingForeignCountryMessageId;
          sessions.set(jid,countrySession);persistState();
          await send(jid,`âœ… ${foreign.label.replace(' â€” à¦¬à¦¿à¦¦à§‡à¦¶à¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨','')} à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¨ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Review-à¦¤à§‡ à¦¬à¦¾à¦•à¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§à¦¨à¥¤`);
          await finishReactReview(jid,countrySession);
          continue;
        }
        if(!submittedApplicationReactionMap.has(String(reacted.key?.id||'')))console.log('[REACTION APPLICATION ID NOT REGISTERED]',String(reacted.key?.id||''));
        if(await handleSubmittedApplicationReaction(jid,[reacted.key?.id].filter(Boolean),reacted.text).catch(error=>{send(jid,'Application Office reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message);return false;})) continue;
        if(await handleOfficeCommandReaction(jid,[reacted.key?.id],reacted.text).catch(error=>{send(jid,'Office command reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message);return false;})) continue;
        if(await handleOfficeFormatDocumentReaction(jid,[reacted.key?.id],reacted.text,reacted.key?.remoteJid||jid).catch(error=>{send(jid,'Document reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message);return false;})) continue;
        if(await handleGenderReaction(jid,reacted.key?.id,reacted.text).catch(error=>{send(jid,'à¦²à¦¿à¦™à§à¦— reaction à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message);return false;})) continue;
        await handleReviewReaction(jid,reacted.key?.id,reacted.text)
          .catch(error=>send(jid,'Reaction-à¦à¦° à¦ªà¦°à§‡ Document à¦§à¦¾à¦ª à¦¶à§à¦°à§ à¦¹à§Ÿà¦¨à¦¿: '+error.message));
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
        catch(error){await send(jid,'OTP Keeper à¦šà¦¾à¦²à§ à¦¹à§Ÿà¦¨à¦¿: '+error.message);}
        continue;
      }
      if (/^\/à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²(?:\s|$)/u.test(text)) {
        await handleProfileCommand(jid,text.replace(/^\/à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²/u,''));continue;
      }
      // V170: /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦¬à¦¾à¦¦ opens a release list. A bare number releases
      // exactly that profile's stale application lease + persistent assignment.
      if(session.state === 'profile-release-choice') {
        const choiceText=String(text||'').trim();
        if(/^cancel$/i.test(choiceText)){
          session.state='idle';delete session.profileReleaseChoices;delete session.profileReleaseRequestedAt;sessions.set(jid,session);persistState();
          await send(jid,'Profile lock à¦¬à¦¾à¦¤à¦¿à¦² à¦•à¦°à¦¾ à¦¹à§Ÿà¦¨à¦¿à¥¤');continue;
        }
        const choices=Array.isArray(session.profileReleaseChoices)?session.profileReleaseChoices:[];
        if(/^à¦¸à¦¬$/u.test(choiceText)){
          let apps=0,assigns=0;
          for(const id of choices){const r=releaseProfileState(id);apps+=r.applications;assigns+=r.assignments;}
          const refreshed=sessions.get(jid)||session;refreshed.state='idle';delete refreshed.profileReleaseChoices;delete refreshed.profileReleaseRequestedAt;sessions.set(jid,refreshed);persistState();
          await send(jid,`âœ… ${choices.length}à¦Ÿà¦¿ Profile-à¦à¦° lock/assignment à¦›à¦¾à§œà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Application lock: ${apps}, assignment: ${assigns}à¥¤ Playwright session à¦¬à¦¨à§à¦§ à¦¹à§Ÿà§‡à¦›à§‡à¥¤`);continue;
        }
        if(/^[1-9][0-9]*$/u.test(choiceText)){
          const id=choices[Number(choiceText)-1]||'';
          if(!id){await send(jid,'à¦²à¦¿à¦¸à§à¦Ÿà§‡à¦° à¦¸à¦ à¦¿à¦• à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');continue;}
          const label=profileDisplay(id),r=releaseProfileState(id);
          const refreshed=sessions.get(jid)||session;refreshed.state='idle';delete refreshed.profileReleaseChoices;delete refreshed.profileReleaseRequestedAt;sessions.set(jid,refreshed);persistState();
          await send(jid,`âœ… ${label} à¦›à¦¾à§œà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Application lock: ${r.applications}, assignment: ${r.assignments}à¥¤ Playwright session à¦¬à¦¨à§à¦§ à¦¹à§Ÿà§‡à¦›à§‡à¥¤`);continue;
        }
        await send(jid,'Profile à¦¬à¦¾à¦¦ à¦¦à¦¿à¦¤à§‡ à¦²à¦¿à¦¸à§à¦Ÿà§‡à¦° à¦¨à¦®à§à¦¬à¦°, à¦¸à¦¬, à¦…à¦¥à¦¬à¦¾ cancel à¦²à¦¿à¦–à§à¦¨à¥¤');continue;
      }
      // V149: after /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦², a bare list number selects that live profile.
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
        await send(jid, `Playwright Browser session: ${ids.length}; à¦–à¦¾à¦²à¦¿: ${ids.filter(id=>!occupied.has(id)).length}; à¦†à¦ªà¦¨à¦¾à¦° à¦œà¦¨à§à¦¯ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à¦¬à§‡: ${availableApplicationProfile(jid)?'à¦¹à§à¦¯à¦¾à¦':'à¦¨à¦¾'}à¥¤ à¦¸à§‡à¦Ÿ à¦•à¦°à¦¤à§‡ /à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦² à¦²à¦¿à¦–à§à¦¨à¥¤`);
        continue;
      }
      if (/^\/(verify|brc-verify|à¦­à§‡à¦°à¦¿à¦«à¦¾à¦‡)$/i.test(text)) {
        sessions.set(jid, { state: 'verify-images', commandAuthorized:true, authorizedJid:jid, commandStartedAt:Date.now() });
        persistState();
        await send(jid, `ðŸ“· à¦à¦–à¦¨ à¦¯à¦¤à¦—à§à¦²à§‹ BRC Image à¦ªà¦¾à¦ à¦¾à¦¤à§‡ à¦šà¦¾à¦¨ à¦ªà¦¾à¦ à¦¾à¦¨à¥¤ à§§à§¦/à§§à§¦à§¦ à¦¨à§Ÿ, à¦¬à§œ batch-à¦“ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à¦¬à§‡ (à¦¸à¦°à§à¦¬à§‹à¦šà§à¦š ${VERIFY_MAX_IMAGES})à¥¤ BRN + DOB OCR à¦¹à§Ÿà§‡ Verification Server-à¦ à¦¯à¦¾à¦¬à§‡à¥¤ à¦¶à§‡à¦·à§‡ /verify-done à¦ªà¦¾à¦ à¦¾à¦²à§‡ à¦¸à¦™à§à¦—à§‡ à¦¸à¦™à§à¦—à§‡ batch à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤`);
        continue;
      }
      if (/^\/verify-done$/i.test(text)) {
        if (sessions.get(jid)?.state !== 'verify-images') { await send(jid, 'à¦†à¦—à§‡ /verify à¦ªà¦¾à¦ à¦¾à¦¨à¥¤'); continue; }
        const timer=verifyBatchTimers.get(jid); if(timer) clearTimeout(timer);
        await finishVerifyBatch(jid);
        sessions.set(jid, { state: 'idle', commandAuthorized:false, authorizedJid:'' });
        persistState();
        continue;
      }
      if(hasImageMedia(message)&&session.state==='verify-images'){
        try { await queueVerifyImage(message,jid); }
        catch(error){ await send(jid,'Verify Image à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message); }
        continue;
      }
      if(/^\/start-reviewed$/i.test(text)&&session.reviewCommand&&session.state==='address'){
        await startReviewedApplication(jid,session);continue;
      }
      // V287: Shortcuts use the same V153 parser as full application commands.
      // /à§¯/à§© => office 09 + three addresses; /à§© => office 03 (not three addresses).
      // /à¦®à§à¦¹à¦¾à¦®à§à¦®à¦¦à¦ªà§à¦° and /à¦®à§‹à¦¹à¦¾à¦®à§à¦®à¦¦à¦ªà§à¦° are direct application commands.
      // Unknown slash commands are not consumed by this office shortcut.
      const suppressCertificatePrefix = /^\/\//.test(text);
      const commandText = suppressCertificatePrefix ? text.slice(1) : text;
      const numericOfficeShortcut = commandText.match(/^\/\s*([à§¦-à§¯0-9]{1,2})(?=\s*(?:\/|$))(.*)$/u);
      if (numericOfficeShortcut) {
        const number = numericOfficeShortcut[1].replace(/[à§¦-à§¯]/g,c=>String('à§¦à§§à§¨à§©à§ªà§«à§¬à§­à§®à§¯'.indexOf(c)));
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
      // configured presets/custom registry. Preserve /à§©, /', /à¦¹à¦¾à¦‡à¦¡ F modifiers.
      const namedOfficeShortcut = commandText.match(/^\/([^\/\s]+(?:\s+[^\/\s]+)*)(\s*\/.*)?$/u);
      if (namedOfficeShortcut && !/^(?:à¦†à¦¬à§‡à¦¦à¦¨|abedon|à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²|profiles|verify|verify-done|start-reviewed|Otp\s*Keper)$/iu.test(namedOfficeShortcut[1].trim())) {
        const officeName = namedOfficeShortcut[1].trim();
        const suffix = (namedOfficeShortcut[2]||'').trim();
        let knownOffice = false;
        try { reactApplication.findOffice(officeName); knownOffice=true; } catch (_) {}
        if (knownOffice) {
          const started=await beginOfficeApplicationCommand(jid,`${suppressCertificatePrefix?'//':'/'}à¦†à¦¬à§‡à¦¦à¦¨ ${officeName}${suffix}`);
          if (started) {
            const quoted=quotedTextOf(message);
            if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted);
          }
          continue;
        }
      }
      if(/^\/\s*(?:à¦†à¦¬à§‡à¦¦à¦¨|abedon)\s+\S/i.test(commandText)){
        await beginOfficeApplicationCommand(jid,`${suppressCertificatePrefix?'/':''}${commandText}`);
        const quoted=quotedTextOf(message);
        if(quoted) await ingestQuotedFormatAfterCommand(jid,quoted);
        continue;
      }
      if (/^\/retry\s*$/i.test(text)) {
        const current=sessions.get(jid);
        const active=current?.state==='retry-await-choice'?current:(activeOtpSessions.get(jid) || [...applicationSessions.values()].find(item=>item?.jid===jid&&!['completed','cancelled','abandoned-on-restart','retry-paused'].includes(String(item.state||''))) || current);
        if(!active || !active.data?.person){
          await send(jid,'â„¹ï¸ Retry à¦•à¦°à¦¾à¦° à¦®à¦¤à§‹ Verified JSON-à¦¸à¦¹ à¦†à¦¬à§‡à¦¦à¦¨ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
          continue;
        }
        // Never restart an application after BDRIS has accepted the OTP submit.
        if(active.state==='completed' || active.applicationNumber || ['clicking','clicked','confirmed'].includes(String(active.submitPhase||'')) || active.state==='submitting-otp'){
          await send(jid,'âš ï¸ à¦à¦‡ à¦†à¦¬à§‡à¦¦à¦¨à§‡à¦° Submit à¦‡à¦¤à¦¿à¦®à¦§à§à¦¯à§‡ à¦¶à§à¦°à§/à¦¸à¦®à§à¦ªà¦¨à§à¦¨ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Duplicate à¦†à¦¬à§‡à¦¦à¦¨ à¦à§œà¦¾à¦¤à§‡ /retry à¦¬à¦¨à§à¦§ à¦°à¦¾à¦–à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦—à§‡ BDRIS-à¦à¦° à¦«à¦²à¦¾à¦«à¦² à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§à¦¨à¥¤');
          continue;
        }
        if(active.retryReviewInFlight || active.state==='retry-await-choice'){
          await send(jid,'â„¹ï¸ /retry Review link à¦‡à¦¤à¦¿à¦®à¦§à§à¦¯à§‡ à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ React Review-à¦¤à§‡ à¦¤à¦¥à§à¦¯ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§‡ Approve à¦•à¦°à§à¦¨à¥¤');
          continue;
        }
        if(!active.retryReady && !active.sessionKey && !active.retryDocuments?.length && !active.preparedDocuments?.length){
          await send(jid,'â„¹ï¸ Retry à¦•à¦°à¦¾à¦° à¦®à¦¤à§‹ à¦¬à§à¦¯à¦°à§à¦¥/à¦šà¦²à¦®à¦¾à¦¨ à¦†à¦¬à§‡à¦¦à¦¨ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿');
          continue;
        }
        try{
          // Build Review from the existing verified JSON/source text. No BDRIS
          // page or screenshot is needed; pause the old tab before waiting for consent.
          const reviewSource={...active,parserResult:active.parserResult||{data:active.data,addressCandidates:[]},raw:String(active.raw||'')};
          if(!reviewSource.raw.trim())throw new Error('à¦†à¦¬à§‡à¦¦à¦¨à§‡à¦° à¦®à§‚à¦² Format à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿; à¦®à§‚à¦² à¦²à§‡à¦–à¦¾ à¦›à¦¾à§œà¦¾ à¦¨à¦¿à¦°à¦¾à¦ªà¦¦ Review à¦¤à§ˆà¦°à¦¿ à¦•à¦°à¦¾ à¦¯à¦¾à¦¬à§‡ à¦¨à¦¾');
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
          await send(jid,'â¸ï¸ à¦¬à¦°à§à¦¤à¦®à¦¾à¦¨ à¦†à¦¬à§‡à¦¦à¦¨ à¦¥à¦¾à¦®à¦¾à¦¨à§‹ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦•à§‹à¦¨à§‹ screenshot à¦²à¦¾à¦—à¦¬à§‡ à¦¨à¦¾à¥¤ à¦¨à¦¿à¦šà§‡à¦° React Review-à¦¤à§‡ à¦®à§‚à¦² à¦²à§‡à¦–à¦¾, à¦¨à¦¾à¦®, à¦œà¦¨à§à¦®à¦¤à¦¾à¦°à¦¿à¦– à¦“ Geo Data à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§‡ Approve à¦•à¦°à§à¦¨à¥¤ Approve à¦¨à¦¾ à¦•à¦°à¦¾ à¦ªà¦°à§à¦¯à¦¨à§à¦¤ à¦†à¦¬à§‡à¦¦à¦¨ à¦†à¦¬à¦¾à¦° à¦¶à§à¦°à§ à¦¹à¦¬à§‡ à¦¨à¦¾à¥¤');
          void (async()=>{
            const deadline=Date.now()+300000;let base='';
            while(Date.now()<deadline&&!base){
              try{base=await reactApplication.reviewSiteUrl({maxWaitMs:7000});}
              catch(error){console.warn('[RETRY REVIEW] link readiness:',error.message);}
              if(!base)await new Promise(resolve=>setTimeout(resolve,2000));
            }
            if(base)await send(jid,`ðŸ”— à¦†à¦¬à§‡à¦¦à¦¨ à¦¯à¦¾à¦šà¦¾à¦‡/à¦¸à¦‚à¦¶à§‹à¦§à¦¨ à¦•à¦°à§à¦¨: ${base}/?review=${encodeURIComponent(review.token)}${active.reviewCommand?.mode==='birthPresent'?'&copyPermanent=1':''}\n\nReact Review-à¦à¦° Approve à¦šà¦¾à¦ªà¦²à§‡ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à¦¾ JSON à¦¸à§‡à¦­ à¦¹à¦¬à§‡ à¦à¦¬à¦‚ à¦†à¦—à§‡à¦° Documents à¦°à§‡à¦–à§‡ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤ à¦•à§‹à¦¨à§‹ à¦¤à¦¥à§à¦¯ à¦¨à¦¾ à¦¬à¦¦à¦²à¦¾à¦²à§‡à¦“ Approve à¦•à¦°à¦²à§‡à¦‡ à¦†à¦—à§‡à¦° JSON à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦¹à¦¬à§‡à¥¤`).catch(()=>{});
            else console.warn('[RETRY REVIEW] Review URL was not ready within 5 minutes.');
          })();
        }catch(error){
          active.retryReviewInFlight=false;
          if(active.state==='retry-await-choice')active.state=active.sessionKey?'waiting-playwright':'address';
          sessions.set(jid,active);persistState();
          await send(jid,'âš ï¸ /retry Review à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: '+error.message);
        }
        continue;
      }
      if (/^\/(à¦†à¦¬à§‡à¦¦à¦¨|abedon)$/i.test(text)) {
        const cancelledCount = await cancelCurrentWorkflow(jid);
        sessions.set(jid, { state: 'json', commandAuthorized:true, authorizedJid:jid, commandStartedAt:Date.now() });
        persistState();
        await send(jid, cancelledCount
          ? 'à¦†à¦—à§‡à¦° à¦…à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ à¦†à¦¬à§‡à¦¦à¦¨ à¦¬à¦¾à¦¤à¦¿à¦² à¦“ à¦¤à¦¾à¦° BDRIS tab à¦¬à¦¨à§à¦§ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦à¦–à¦¨ JSON à¦…à¦¥à¦¬à¦¾ à¦¯à§‡à¦•à§‹à¦¨à§‹ format-à¦ à¦†à¦¬à§‡à¦¦à¦¨à¦•à¦¾à¦°à§€à¦° à¦¤à¦¥à§à¦¯ à¦ªà¦¾à¦ à¦¾à¦¨à¥¤'
          : 'JSON à¦…à¦¥à¦¬à¦¾ à¦¯à§‡à¦•à§‹à¦¨à§‹ format-à¦ à¦†à¦¬à§‡à¦¦à¦¨à¦•à¦¾à¦°à§€à¦° à¦¤à¦¥à§à¦¯ à¦ªà¦¾à¦ à¦¾à¦¨à¥¤');
        continue;
      }
      if(hasImageMedia(message)&&session.state==='json'&&!text){
        await send(jid,'à¦†à¦—à§‡ JSON à¦…à¦¥à¦¬à¦¾ format à¦ªà¦¾à¦ à¦¾à¦¨à¥¤ à¦¤à¦¥à§à¦¯ à¦¨à§‡à¦“à§Ÿà¦¾à¦° à¦ªà¦°à§‡ Bot Document à¦šà¦¾à¦‡à¦¬à§‡à¥¤');
        continue;
      }
      if(session.state==='react-format'&&text){
        // After an office command, replying/quoting the Format and typing ANY
        // Bangla/English letter (e.g. à¦•, a, OK) accepts the quoted Format.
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
        if(!formatMessageText){await send(jid,'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿà§‡à¦° à¦²à§‡à¦–à¦¾ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ Format message-à¦ Reply/Quote à¦•à¦°à§‡ à¦¶à§à¦§à§ à¦à¦•à¦Ÿà¦¿ à¦¬à¦¾à¦‚à¦²à¦¾ à¦¬à¦¾ English à¦…à¦•à§à¦·à¦° à¦²à¦¿à¦–à§‡ Send à¦•à¦°à§à¦¨; @Bot mention à¦²à¦¾à¦—à¦¬à§‡ à¦¨à¦¾à¥¤');continue;}
        // FORMAT FLOW RULES 1â€“3:
        // Keep the original WhatsApp text in session.raw, open document intake immediately,
        // and mark parserPending while requestParser works. Do not delay document reception.
        // V138 behaviour: the moment the format arrives, open the document intake.
        // Parsing may continue, but images sent immediately afterwards belong to this application.
        session.raw=formatMessageText;session.preReviewDocuments=true;session.collageEligible=true;
        session.state='collecting-documents';session.parserPending=true;sessions.set(jid,session);persistState();
        await send(jid,'ðŸ“‹ à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ âœ“');
        try{
          const parsed=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
          if(parsed.fallback) await send(jid,'âš ï¸ API à¦¨à§‡à¦‡ â€¢ Local Rules');
          session.parserResult=parsed.result;session.parserOrigin=parsed.origin;session.parserCookie=parsed.cookie;session.data=parsed.result.data;session.parserPending=false;sessions.set(jid,session);persistState();
          await persistParsedFormatMapping(jid,session);
          await askMissingParentOrDocuments(jid,session);
        }catch(error){session.parserPending=false;sessions.set(jid,session);persistState();await send(jid,'à¦«à¦°à¦®à§à¦¯à¦¾à¦Ÿ parse à¦¹à§Ÿà¦¨à¦¿: '+error.message);}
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
            await send(jid,`âœ… ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} BRN + DOB Gemini image à¦¥à§‡à¦•à§‡ à¦¨à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡: ${fields.brn} | ${fields.birthDate}`);
            await askMissingParentOrDocuments(jid,session);
          }else{
            session.parentVisionManualRole=role; sessions.set(jid,session);persistState();
            const missing=[!fields.brn?'BRN':'',!fields.birthDate?'DOB':''].filter(Boolean).join(' + ');
            await send(jid,`âš ï¸ ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦›à¦¬à¦¿à¦¤à§‡ ${missing} à¦¨à¦¿à¦°à§à¦­à¦°à¦¯à§‹à¦—à§à¦¯à¦­à¦¾à¦¬à§‡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦…à¦‚à¦¶ à¦°à¦¾à¦–à¦¾ à¦¹à§Ÿà§‡à¦›à§‡; à¦†à¦¬à¦¾à¦° à¦›à¦¬à¦¿ à¦²à¦¾à¦—à¦¬à§‡ à¦¨à¦¾à¥¤ Public Review link-à¦ à¦¶à§à¦§à§ missing à¦…à¦‚à¦¶ manually à¦ªà§‚à¦°à¦£ à¦•à¦°à§à¦¨à¥¤`);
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
          await send(jid,`âš ï¸ ${role==='father'?'à¦ªà¦¿à¦¤à¦¾à¦°':'à¦®à¦¾à¦¤à¦¾à¦°'} à¦›à¦¬à¦¿à¦° BRN/DOB à¦¨à¦¿à¦°à§à¦­à¦°à¦¯à§‹à¦—à§à¦¯à¦­à¦¾à¦¬à§‡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦†à¦¬à¦¾à¦° à¦›à¦¬à¦¿ à¦²à¦¾à¦—à¦¬à§‡ à¦¨à¦¾à¥¤ Public Review link-à¦ missing BRN/DOB manually à¦ªà§‚à¦°à¦£ à¦•à¦°à§à¦¨à¥¤`);
          try{ await finishReactReview(jid,session); }
          catch(reviewError){ await send(jid,'Public Review à¦–à§‹à¦²à¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+reviewError.message); }
        }
        continue;
      }
      if(session.state==='birthplace-district-required'&&text){
        try{
          const candidate=reactApplication.districtFallbackCandidate(text)||reactApplication.countryFallbackCandidate(text);
          if(!candidate){await send(jid,'à¦œà§‡à¦²à¦¾ à¦¬à¦¾ à¦¦à§‡à¦¶ à¦¶à¦¨à¦¾à¦•à§à¦¤ à¦¹à§Ÿà¦¨à¦¿à¥¤ à¦¬à¦¾à¦‚à¦²à¦¾à¦¦à§‡à¦¶à§‡à¦° à¦œà§‡à¦²à¦¾à¦° à¦¨à¦¾à¦® à¦…à¦¥à¦¬à¦¾ à¦¬à¦¿à¦¦à§‡à¦¶à¦¿ à¦¦à§‡à¦¶à§‡à¦° à¦¨à¦¾à¦® à¦²à¦¿à¦–à§à¦¨ (à¦¯à§‡à¦®à¦¨: à¦Ÿà¦¾à¦™à§à¦—à¦¾à¦‡à¦² / à¦‡à¦Ÿà¦¾à¦²à¦¿)à¥¤');continue;}
          session.parserResult.addressCandidates=[candidate];
          session.candidateIndex=0;
          session.state='react-format';sessions.set(jid,session);persistState();
          await send(jid,candidate.address.country!=='1'?`ðŸŒ ${candidate.label} à¦¶à¦¨à¦¾à¦•à§à¦¤ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦¬à¦¿à¦¦à§‡à¦¶à¦¿ à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨à§‡à¦° à¦¬à¦¾à¦•à¦¿ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ Review-à¦¤à§‡ à¦ªà§‚à¦°à¦£/à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§‡ à¦¸à¦®à§à¦®à¦¤à¦¿ à¦¦à¦¿à¦¨à¥¤`:`ðŸ“ ${candidate.address.district} à¦œà§‡à¦²à¦¾à¦° Geo hierarchy à¦¥à§‡à¦•à§‡ à¦ªà§à¦°à¦¸à§à¦¤à¦¾à¦¬à¦¿à¦¤ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ Review-à¦¤à§‡ à¦¯à¦¾à¦šà¦¾à¦‡ à¦•à¦°à§‡ à¦¸à¦®à§à¦®à¦¤à¦¿ à¦¦à¦¿à¦¨à¥¤`);
          await finishReactReview(jid,session);
        }catch(error){session.state='birthplace-district-required';sessions.set(jid,session);persistState();await send(jid,'à¦œà§‡à¦²à¦¾à¦° Review à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: '+error.message+'à¥¤ à¦†à¦¬à¦¾à¦° à¦œà§‡à¦²à¦¾à¦° à¦¨à¦¾à¦® à¦²à¦¿à¦–à§à¦¨à¥¤');}
        continue;
      }
      if(session.state==='choose-district'&&text){
        const candidates=session.parserResult?.addressCandidates||[];
        const number=Number(normalizeDigits(text));
        if(!Number.isInteger(number)||number<1||number>candidates.length){await send(jid,`à§§ à¦¥à§‡à¦•à§‡ ${candidates.length} à¦ªà¦°à§à¦¯à¦¨à§à¦¤ à¦à¦•à¦Ÿà¦¿ à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨à¥¤`);continue;}
        try{
          session.candidateIndex=number-1;
          const login=await reactApplication.requestParser(session.raw,{addressMode:session.reviewCommand?.mode||'plain'});
          if(login.fallback) await send(jid,'âš ï¸ API à¦¨à§‡à¦‡ â€¢ Local Rules');
          session.parserCookie=login.cookie;
          await finishReactReview(jid,session);
        }catch(error){delete session.parserCookie;await send(jid,'React à¦›à¦¬à¦¿ à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: '+error.message+'à¥¤ à¦œà§‡à¦²à¦¾à¦° à¦¨à¦®à§à¦¬à¦° à¦†à¦¬à¦¾à¦° à¦²à¦¿à¦–à§à¦¨à¥¤');}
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
            await send(jid,'â³ BDRIS-à¦ OTP à¦¯à¦¾à¦šà¦¾à¦‡â€¦');
            const result=await submitOtpAndReadResult(otpSession,otp,otpSession.reviewCommand&&!otpSession.previewShotSent
              ? image=>sendImage(jid,image,'ðŸ“„ Submit-à¦à¦° à¦†à¦—à§‡'):null);
            otpSession.targetId=result.targetId||otpSession.targetId; otpSession.state='completed';
            otpSession.applicationNumber=result.applicationNumber; otpSession.finalScreenshotPath=result.screenshotPath||otpSession.finalScreenshotPath||''; delete otpSession.receivedOtp; delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey,otpSession);activeOtpSessions.delete(jid);persistState();
            await requestPlaywright(jid,'CLEANUP_SESSION',{sessionKey:otpSession.sessionKey,closeApplication:true},10000).catch(error=>console.warn('Completed tab cleanup à¦¹à§Ÿà¦¨à¦¿:',error.message));
            const quickFinalMessage=await send(jid,`âœ… ${result.applicationNumber||'BDRIS à¦¸à¦«à¦²'}\n${String(result.serverMessage||'à¦†à¦¬à§‡à¦¦à¦¨ à¦—à§à¦°à¦¹à¦£ à¦¹à§Ÿà§‡à¦›à§‡').slice(0,450)}`);
            const quickFinalId=String(quickFinalMessage?.key?.id||'');
            if(quickFinalId&&result.applicationNumber){submittedApplicationReactionMap.set(quickFinalId,{jid,applicationNumber:result.applicationNumber,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${quickFinalId} â†’ ${result.applicationNumber}`);}
            await send(jid,birthPlaceMessage(result.addresses,otpSession));
            await activateNextDocumentSession(jid);
          }catch(error){
            otpSession.state='awaiting-otp'; otpSession.retryReady=true; otpSession.lastSubmitError=String(error?.message||'BDRIS Submit à¦¬à§à¦¯à¦°à§à¦¥'); delete otpSession.receivedOtp; applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
            const submitError=String(error?.message||'BDRIS Submit à¦¬à§à¦¯à¦°à§à¦¥');
            if(/(?:OTP|à¦“à¦Ÿà¦¿à¦ªà¦¿).*(?:expir|à¦®à§‡à§Ÿà¦¾à¦¦|à¦®à§‡à¦¯à¦¼à¦¾à¦¦|à¦¶à§‡à¦·)|(?:à¦®à§‡à§Ÿà¦¾à¦¦|à¦®à§‡à¦¯à¦¼à¦¾à¦¦|à¦¶à§‡à¦·).*(?:OTP|à¦“à¦Ÿà¦¿à¦ªà¦¿)/i.test(submitError)){otpSession.state='awaiting-phone';otpSession.phone='';delete otpSession.otpExpiresAt;activeOtpSessions.set(jid,otpSession);const displayAlreadySent=otpSession.lastBdrisResponse && Date.now()-Date.parse(otpSession.lastBdrisResponse.at||0)<12000 && /otp.{0,30}(?:expired|expiry)|à¦®à§‡à§Ÿà¦¾à¦¦.{0,20}à¦¶à§‡à¦·|à¦®à§‡à¦¯à¦¼à¦¾à¦¦.{0,20}à¦¶à§‡à¦·/i.test(String(otpSession.lastBdrisResponse.message||''));if(!displayAlreadySent) await send(jid,'âŒ BDRIS Error: '+submitError.slice(0,500));await send(jid,'ðŸ” OTP à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦·à¥¤ à¦¨à¦¤à§à¦¨ à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');}
            else{otpSession.state='awaiting-otp';await send(jid,'âŒ BDRIS: '+submitError.slice(0,700));}
            delete otpSession.receivedOtp; applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
          }
          continue;
        }
        if (otpSession.state === 'awaiting-phone') {
          const phone = normalizeDigits(text);
          if (phone.length < 10 || phone.length > 15) {
            await send(jid, 'à¦¸à¦ à¦¿à¦• à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨à¥¤ à¦‰à¦¦à¦¾à¦¹à¦°à¦£: 017XXXXXXXX');
            continue;
          }
          try {
            await sendOtpForSession(otpSession, phone);
            otpSession.phone = phone;
            otpSession.state = 'awaiting-otp';
            otpSession.otpReadyAt = Date.now();
            otpSession.otpExpiresAt = Date.now() + 10 * 60 * 1000;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            await send(jid, `ðŸ” ${otpSession.shortId}: OTP âœ“ (à§§à§¦ à¦®à¦¿à¦¨à¦¿à¦Ÿ)`);
          } catch (error) {
            if(/OTP_LIMIT/.test(error.message))
              await send(jid, 'à¦à¦‡ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦°à§‡ OTP limit à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦…à¦¨à§à¦¯ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨à¥¤');
            else if(/OTP_UNCONFIRMED/.test(error.message))
              await send(jid, 'OTP à¦ªà¦¾à¦ à¦¾à¦¨à§‹ à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦¹à§Ÿà¦¨à¦¿à¥¤ à¦…à¦¨à§à¦¯ à¦®à§‹à¦¬à¦¾à¦‡à¦² à¦¨à¦®à§à¦¬à¦° à¦²à¦¿à¦–à§à¦¨ à¦…à¦¥à¦¬à¦¾ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤');
            else
              await send(jid, shortOtpError(error));
          }
          continue;
        }
        if (otpSession.state === 'awaiting-otp') {
          const otp = normalizeDigits(text);
          if(otp.length>=10 && otp.length<=15){
            const previous=otpSession.phone;
            if(otp===previous){await send(jid,'à¦à¦‡ à¦¨à¦®à§à¦¬à¦°à§‡à¦‡ OTP à¦šà¦²à¦®à¦¾à¦¨ à¦†à¦›à§‡à¥¤ à¦¨à¦¤à§à¦¨ à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨ à¦…à¦¥à¦¬à¦¾ à¦ªà¦¾à¦“à§Ÿà¦¾ OTP code à¦²à¦¿à¦–à§à¦¨à¥¤');continue;}
            try{
              await sendOtpForSession(otpSession,otp);
              otpSession.phone=otp;
              delete otpSession.receivedOtp;
              otpSession.otpReadyAt=Date.now();
              otpSession.otpExpiresAt=Date.now()+10*60*1000;
              applicationSessions.set(otpSession.sessionKey,otpSession);persistState();
              await send(jid,'ðŸ” OTP à¦—à§‡à¦›à§‡ (à§§à§¦ à¦®à¦¿à¦¨à¦¿à¦Ÿ)à¥¤ à¦•à§‹à¦¡ à¦¦à¦¿à¦¨ / à¦¨à¦¤à§à¦¨ à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');
            }catch(error){await send(jid,shortOtpError(error)+' à¦†à¦—à§‡à¦° à¦¨à¦®à§à¦¬à¦° à¦šà¦¾à¦²à§ à¦†à¦›à§‡à¥¤');}
            continue;
          }
          if (otpSession.otpExpiresAt && Date.now() > otpSession.otpExpiresAt) {
            otpSession.state = 'awaiting-phone';
            otpSession.phone = '';
            delete otpSession.otpExpiresAt;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            await send(jid, 'ðŸ” OTP à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦·à¥¤ à¦¨à¦¤à§à¦¨ à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');
            continue;
          }
          if (otp.length < 4 || otp.length > 8) {
            await send(jid, 'à¦¸à¦ à¦¿à¦• OTP code à¦²à¦¿à¦–à§à¦¨à¥¤');
            continue;
          }
          try {
            await send(jid, 'â³ BDRIS à¦¯à¦¾à¦šà¦¾à¦‡â€¦');
            otpSession.receivedOtp = otp;
            otpSession.state = 'submitting-otp';
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            const result = await submitOtpAndReadResult(otpSession, otp,otpSession.reviewCommand && !otpSession.previewShotSent
              ? image=>sendImage(jid,image,'ðŸ“„ Submit-à¦à¦° à¦†à¦—à§‡')
              : null);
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
            },10000).catch(error=>console.warn('Completed tab cleanup à¦¹à§Ÿà¦¨à¦¿:',error.message));
            if(result.screenshot?.length&&!result.preSubmitSent&&!otpSession.previewShotSent)
              await sendImage(jid, result.screenshot, 'ðŸ“„ Submit-à¦à¦° à¦†à¦—à§‡');
            else if(result.screenshotError&&!otpSession.previewShotSent)
              await send(jid,'OTP Submit-à¦à¦° à¦†à¦—à§‡à¦° à¦†à¦¬à§‡à¦¦à¦¨ screenshot à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: '+result.screenshotError);
            const person = otpSession.data?.person || {};
            const name = person.nameBn || person.nameEn || [person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ') || '';
            const dob = person.birthDate || '';
            const english = person.nameEn || [person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ');
            const office = otpSession.reviewCommand?.office;
            const zone = office && String(office.address?.area||office.name).match(/(?:à¦…à¦žà§à¦šà¦²|zone|zon)\s*[-â€“]?\s*([à§¦-à§¯0-9]+)/i);
            const officeShort = office ? (zone ? 'Zon-'+normalizeDigits(zone[1]).padStart(2,'0')+
              (office.address?.ward ? '/'+normalizeDigits(office.address.ward).padStart(2,'0') : '') : office.name) : '';
            const finalSubmittedMessage = await send(jid, `âœ… ${result.applicationNumber || 'BDRIS à¦¸à¦«à¦²'}\n${String(result.serverMessage||'à¦†à¦¬à§‡à¦¦à¦¨ à¦—à§à¦°à¦¹à¦£ à¦¹à§Ÿà§‡à¦›à§‡').slice(0,450)}`);
            const finalMessageId=String(finalSubmittedMessage?.key?.id||'');
            if(finalMessageId && result.applicationNumber){submittedApplicationReactionMap.set(finalMessageId,{jid,applicationNumber:result.applicationNumber,nameBn:name,nameEn:english,birthDate:dob,officeLabel:officeShort,session:otpSession,officeLabel:otpSession.reviewCommand?.office?.name||'',officeId:otpSession.reviewCommand?.office?.id||'',documents:[...new Set(otpSession.reactionDocumentFiles||[])],createdAt:Date.now()});persistState();console.log(`[REACTION APPLICATION REGISTERED] ${finalMessageId} â†’ ${result.applicationNumber}`);}
            // Address is a separate message and comes from the actual BDRIS
            // submit/result page, never from the source JSON.
            await send(jid,birthPlaceMessage(result.addresses,otpSession));
            await activateNextDocumentSession(jid);
          } catch (error) {
            otpSession.state = 'awaiting-otp';
            otpSession.retryReady = true;
            otpSession.lastSubmitError = String(error?.message||'BDRIS Submit à¦¬à§à¦¯à¦°à§à¦¥');
            delete otpSession.receivedOtp;
            applicationSessions.set(otpSession.sessionKey, otpSession);
            persistState();
            const submitError=String(error?.message||'BDRIS Submit à¦¬à§à¦¯à¦°à§à¦¥');
            if(/(?:OTP|à¦“à¦Ÿà¦¿à¦ªà¦¿).*(?:expir|à¦®à§‡à§Ÿà¦¾à¦¦|à¦®à§‡à¦¯à¦¼à¦¾à¦¦|à¦¶à§‡à¦·)|(?:à¦®à§‡à§Ÿà¦¾à¦¦|à¦®à§‡à¦¯à¦¼à¦¾à¦¦|à¦¶à§‡à¦·).*(?:OTP|à¦“à¦Ÿà¦¿à¦ªà¦¿)/i.test(submitError)){
              otpSession.state='awaiting-phone'; otpSession.phone=''; delete otpSession.otpExpiresAt;
              activeOtpSessions.set(jid,otpSession); sessions.set(jid,otpSession);
              const displayAlreadySent=otpSession.lastBdrisResponse && Date.now()-Date.parse(otpSession.lastBdrisResponse.at||0)<12000 && /otp.{0,30}(?:expired|expiry)|à¦®à§‡à§Ÿà¦¾à¦¦.{0,20}à¦¶à§‡à¦·|à¦®à§‡à¦¯à¦¼à¦¾à¦¦.{0,20}à¦¶à§‡à¦·/i.test(String(otpSession.lastBdrisResponse.message||''));
              if(!displayAlreadySent) await send(jid,'âŒ BDRIS Error: '+submitError.slice(0,500));
              await send(jid,'ðŸ” OTP à¦®à§‡à§Ÿà¦¾à¦¦ à¦¶à§‡à¦·à¥¤ à¦¨à¦¤à§à¦¨ à¦¨à¦®à§à¦¬à¦° à¦¦à¦¿à¦¨à¥¤');
            }else{
              otpSession.state='awaiting-otp';
              await send(jid, 'âŒ BDRIS: '+submitError.slice(0,700));
            }
          }
          continue;
        }
      }
      const documentSession = activeDocuments.get(jid);
      if (documentSession && (message.message.imageMessage || message.message.documentMessage)) {
        try { await queueDocument(message, documentSession, jid); }
        catch (e) {
          documentSession.retryReady=true;documentSession.lastSubmitError=String(e?.message||e);applicationSessions.set(documentSession.sessionKey,documentSession);persistState();
          await send(jid, documentSession.lastStageError?.detail && Date.now()-documentSession.lastStageError.at<120000 ? `BDRIS ${documentSession.lastStageError.stage} à¦§à¦¾à¦ªà§‡ à¦¥à§‡à¦®à§‡à¦›à§‡: ${documentSession.lastStageError.detail}` : 'Document à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: ' + e.message);
          if (/BDRIS tab à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿|à¦à¦‡ JSON-à¦à¦° BDRIS tab à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿|Application tab mapping à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿/.test(e.message)) {
            documentSession.state = 'tab-missing';
            applicationSessions.set(documentSession.sessionKey, documentSession);
            activeDocuments.delete(jid);
            persistState();
            await send(jid, `à¦†à¦¬à§‡à¦¦à¦¨ ${documentSession.shortId}: tab à¦¬à¦¨à§à¦§/à¦ªà§à¦°à§‹à¦¨à§‹ à¦¹à¦“à§Ÿà¦¾à§Ÿ queue à¦¥à§‡à¦•à§‡ à¦¬à¦¾à¦¦ à¦¦à§‡à¦“à§Ÿà¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤`);
            await activateNextDocumentSession(jid);
          }
        }
        continue;
      }
      // V163: quoted document intake. Reply/quote an image/document and type any
      // Bangla/English letter (e.g. à¦¹ / a). Treat the QUOTED media exactly like a
      // normally sent document while preserving the existing session/window rules.
      const quotedDocumentRaw=quotedMediaRawOf(message);
      const quotedDocumentAllowed=!!quotedDocumentRaw && isQuotedDocumentTrigger(text) && !!session.preReviewDocuments &&
        ['react-format','review-await-reaction','choose-district','birthplace-district-required','collecting-documents'].includes(session.state);
      if(quotedDocumentAllowed){
        try { await queueFormatCollageImage(quotedDocumentRaw,jid,false,8000); }
        catch(error){ await send(jid,'Quoted Document à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message); }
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
        catch(error){ await send(jid,'Document à¦¨à§‡à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿: '+error.message); }
        continue;
      }
      if (session.state === 'json') {
        session.raw=text;
        try {
          session.data = JSON.parse(text);
        } catch {
          try {
            await send(jid, 'à¦¤à¦¥à§à¦¯à¦Ÿà¦¿ Gemini à¦¦à¦¿à§Ÿà§‡ BDRIS JSON-à¦ à¦°à§‚à¦ªà¦¾à¦¨à§à¦¤à¦° à¦¹à¦šà§à¦›à§‡â€¦');
            const parsed = await reactApplication.requestParser(text,{addressMode:'plain'});
            if(parsed.fallback) await send(jid,'âš ï¸ API à¦¨à§‡à¦‡ â€¢ Local Rules');
            session.data = parsed.result.data;
            console.log(`[PARSER] source=${parsed.result.method || parsed.result.provider || 'gemini'} fallback=${parsed.fallback ? 'rules' : 'no'}`);
            await send(jid, `âœ… à¦¤à¦¥à§à¦¯ JSON-à¦ à¦°à§‚à¦ªà¦¾à¦¨à§à¦¤à¦° à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦¨à¦¿à¦šà§‡à¦° JSON à¦¦à§‡à¦–à§‡ à¦¨à¦¿à¦¨:\n\n${JSON.stringify(session.data, null, 2)}`);
          } catch (error) {
            await send(jid, `JSON à¦¤à§ˆà¦°à¦¿ à¦¹à§Ÿà¦¨à¦¿: ${error.message}`);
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
        if (!type) { await send(jid, 'à¦¶à§à¦§à§ à¦²à¦¿à¦–à§à¦¨: à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨ à¦…à¦¥à¦¬à¦¾ à¦¸à§à¦¥à¦¾à§Ÿà§€ à¦ à¦¿à¦•à¦¾à¦¨à¦¾'); continue; }
        const profileId=availableApplicationProfile(jid);
        if(!profileId){
          await send(jid,`Playwright-à¦à¦° à¦•à§‹à¦¨à§‹ à¦–à¦¾à¦²à¦¿ Browser session à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿à¥¤ à¦šà¦²à¦®à¦¾à¦¨ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§‡à¦· à¦¹à¦²à§‡ à¦†à¦¬à¦¾à¦° à¦šà§‡à¦·à§à¦Ÿà¦¾ à¦•à¦°à§à¦¨à¥¤`);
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
          if(started?.queued) await send(jid, `â³ à¦†à¦¬à§‡à¦¦à¦¨ Queue-à¦¤à§‡ à¦°à¦¾à¦–à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦ªà¦¨à¦¾à¦° à¦…à¦¬à¦¸à§à¦¥à¦¾à¦¨ ${bnNumber(started.queuePosition)}à¥¤ à¦œà¦¾à§Ÿà¦—à¦¾ à¦–à¦¾à¦²à¦¿ à¦¹à¦²à§‡à¦‡ à¦¸à§à¦¬à§Ÿà¦‚à¦•à§à¦°à¦¿à§Ÿà¦­à¦¾à¦¬à§‡ à¦¶à§à¦°à§ à¦¹à¦¬à§‡à¥¤`);
          else await send(jid, `${type === 'BIRTHPLACE' ? 'à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨' : 'à¦¸à§à¦¥à¦¾à§Ÿà§€ à¦ à¦¿à¦•à¦¾à¦¨à¦¾'} à¦¨à¦¿à¦°à§à¦¬à¦¾à¦šà¦¨ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡à¥¤ à¦†à¦²à¦¾à¦¦à¦¾ Playwright session-à¦ Playwright-à¦à¦° à¦•à¦¾à¦œ à¦¶à§à¦°à§ à¦¹à¦šà§à¦›à§‡à¥¤`);
        }catch(error){
          applicationSessions.delete(session.sessionKey);
          session.state='address';session.profileId='';session.sessionKey='';
          persistState();
          await send(jid,'à¦à¦‡ Playwright session-à¦ à¦†à¦¬à§‡à¦¦à¦¨ à¦¶à§à¦°à§ à¦¹à§Ÿà¦¨à¦¿: '+error.message+' à¦†à¦¬à¦¾à¦° à¦œà¦¨à§à¦®à¦¸à§à¦¥à¦¾à¦¨ à¦…à¦¥à¦¬à¦¾ à¦¸à§à¦¥à¦¾à§Ÿà§€ à¦ à¦¿à¦•à¦¾à¦¨à¦¾ à¦²à¦¿à¦–à§à¦¨à¥¤');
        }
        continue;
      }
      if (session.state === 'waiting-playwright' && /^\/status$/i.test(text)) { await send(jid, 'Playwright Browser à¦†à¦¬à§‡à¦¦à¦¨ à¦«à¦°à§à¦® à¦ªà§à¦°à¦¸à§à¦¤à§à¦¤ à¦•à¦°à¦›à§‡à¥¤'); continue; }
      if (session.state === 'waiting-playwright' && (message.message.imageMessage || message.message.documentMessage)) {
        await send(jid, 'BDRIS Document page à¦à¦–à¦¨à§‹ ready à¦¹à§Ÿà¦¨à¦¿à¥¤ â€œà¦ªà§à¦°à¦¥à¦® Document à¦ªà¦¾à¦ à¦¾à¦¨â€ message à¦†à¦¸à¦¾à¦° à¦ªà¦° à¦ªà¦¾à¦ à¦¾à¦¨à¥¤');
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
  const valueAfterLabel=line=>clean(String(line||'').replace(/^.*?(?:[:à¦ƒ]|-)/u,''));
  const labelValue=(patterns, langTest, from=0, to=lines.length)=>{
    for(let i=from;i<Math.min(to,lines.length);i++){
      const line=lines[i];
      if(!patterns.some(re=>re.test(line))) continue;
      let v=valueAfterLabel(line);
      if(v && langTest(v)) return v;
      for(let j=i+1;j<Math.min(i+3,to,lines.length);j++){
        const n=clean(lines[j]);
        if(langTest(n) && !/(?:à¦œà¦¨à§à¦®|birth|à¦²à¦¿à¦™à§à¦—|sex|à¦†à¦‡à¦¡à¦¿|à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨|à¦œà¦¾à¦¤à§€à§Ÿ|national|à¦ à¦¿à¦•à¦¾à¦¨à¦¾|address)/iu.test(n)) return n;
      }
    }
    return '';
  };
  const fatherAt=lines.findIndex(x=>/(?:à¦ªà¦¿à¦¤à¦¾à¦°\s*à¦¨à¦¾à¦®|father(?:'s)?\s*name|à¦ªà¦¿à¦¤à¦¾à¦°\s*à¦¤à¦¥à§à¦¯)/iu.test(x));
  const motherAt=lines.findIndex(x=>/(?:à¦®à¦¾à¦¤à¦¾à¦°\s*à¦¨à¦¾à¦®|mother(?:'s)?\s*name|mothers\s*name|à¦®à¦¾à¦¤à¦¾à¦°\s*à¦¤à¦¥à§à¦¯)/iu.test(x));
  const applicantEnd=Math.min(...[fatherAt,motherAt].filter(x=>x>=0).concat([lines.length]));
  const fStart=fatherAt>=0?fatherAt:applicantEnd, fEnd=motherAt>fStart?motherAt:lines.length;
  const mStart=motherAt>=0?motherAt:lines.length;
  const appBn=labelValue([/^(?:â˜…\s*)?(?:à¦¨à¦¾à¦®|à¦¬à¦¾à¦‚à¦²à¦¾à¦¯à¦¼|à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ)\s*[:à¦ƒ-]/iu],hasBn,0,applicantEnd);
  const appEn=labelValue([/^(?:â˜…\s*)?(?:name|à¦‡à¦‚à¦°à§‡à¦œà§€|à¦‡à¦‚à¦°à§‡à¦œà¦¿|english)\s*[:à¦ƒ-]/iu],hasEn,0,applicantEnd);
  const fBn=labelValue([/(?:à¦ªà¦¿à¦¤à¦¾à¦°\s*à¦¨à¦¾à¦®|à¦¨à¦¾à¦®\s*à¦¬à¦¾à¦‚à¦²à¦¾à¦¯à¦¼|à¦¨à¦¾à¦®\s*à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ)\s*[:à¦ƒ-]/iu],hasBn,fStart,fEnd);
  const fEn=labelValue([/(?:father(?:'s)?\s*name|à¦¨à¦¾à¦®\s*à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡)\s*[:à¦ƒ-]/iu],hasEn,fStart,fEnd);
  const mBn=labelValue([/(?:à¦®à¦¾à¦¤à¦¾à¦°\s*à¦¨à¦¾à¦®|à¦¨à¦¾à¦®\s*à¦¬à¦¾à¦‚à¦²à¦¾à¦¯à¦¼|à¦¨à¦¾à¦®\s*à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ)\s*[:à¦ƒ-]/iu],hasBn,mStart,lines.length);
  const mEn=labelValue([/(?:mother(?:'s)?\s*name|mothers\s*name|à¦¨à¦¾à¦®\s*à¦‡à¦‚à¦°à§‡à¦œà¦¿à¦¤à§‡)\s*[:à¦ƒ-]/iu],hasEn,mStart,lines.length);
  // Label-less format support: use source order and strong identity anchors.
  const cleanCandidate=line=>{
    let v=clean(String(line||'')).replace(/^[\s*â€¢â–ªâ—âœ”ï¸âœ…ðŸ”¹ðŸ”¸ðŸ“ŒðŸ“…ðŸ‘¤ðŸ‘¨ðŸ‘©]+/u,'').trim();
    v=v.replace(/^[^:à¦ƒ]{1,80}[:à¦ƒ]\s*/u,'').trim();
    v=v.replace(/^\s*(?:à¦¨à¦¾à¦®|name|father(?:'s)? name|mother(?:'s)? name)\s+/iu,'').trim();
    return v;
  };
  const isNameCandidate=(line,scriptTest)=>{
    const v=cleanCandidate(line);
    if(!v||!scriptTest(v)||/[0-9à§¦-à§¯]/u.test(v)) return false;
    if(/(?:à¦œà¦¨à§à¦®|birth|à¦¤à¦¾à¦°à¦¿à¦–|date|gender|à¦²à¦¿à¦™à§à¦—|male|female|à¦ªà§à¦°à§à¦·|à¦®à¦¹à¦¿à¦²à¦¾|à¦¸à¦¨à§à¦¤à¦¾à¦¨|à¦•à§à¦°à¦®|à¦¨à¦¿à¦¬à¦¨à§à¦§à¦¨|à¦œà¦¾à¦¤à§€à§Ÿà¦¤à¦¾|nationality|à¦ à¦¿à¦•à¦¾à¦¨à¦¾|address|à¦¬à¦¾à¦°à§à¦¸à§‡à¦²à§‹à¦¨à¦¾|à¦¸à§à¦ªà§‡à¦¨)/iu.test(v)) return false;
    const words=v.split(/\s+/u).filter(Boolean);
    return words.length>=2&&words.length<=7&&v.length<=120;
  };
  const dateRe=/(?<![0-9à§¦-à§¯])(?:[0-3]?[0-9]|[à§¦-à§©]?[à§¦-à§¯])[-/.](?:[0-1]?[0-9]|[à§¦-à§§]?[à§¦-à§¯])[-/.](?:19|20|21)[0-9]{2}(?![0-9à§¦-à§¯])|(?<![0-9à§¦-à§¯])(?:[à§¦-à§©]?[à§¦-à§¯]{1,2})[-/.](?:[à§¦-à§§]?[à§¦-à§¯]{1,2})[-/.](?:à§§à§¯|à§¨à§¦|à§¨à§§)[à§¦-à§¯]{2}(?![0-9à§¦-à§¯])/u;
  const dobMatch=raw.match(/(?:date\s*of\s*birth|à¦œà¦¨à§à¦®\s*à¦¤à¦¾à¦°à¦¿à¦–)\s*[:à¦ƒ-]?\s*([0-3à§¦-à§©]?\d|[à§¦-à§©]?[à§¦-à§¯])[-/.\s](?:[A-Za-z]+|[à§¦-à§¯0-9]{1,2})[-/.\s]([à§¦-à§¯0-9]{4})/iu);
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
  const fallbackDob=dobMatch ? clean(dobMatch[0].replace(/^(?:date\s*of\s*birth|à¦œà¦¨à§à¦®\s*à¦¤à¦¾à¦°à¦¿à¦–)\s*[:à¦ƒ-]?\s*/iu,'')) : '';
  const detectedDob=fallbackDob||(firstDateIndex>=0?(cleanCandidate(lines[firstDateIndex]).match(/(?:[0-3]?[0-9]|[à§¦-à§©]?[à§¦-à§¯])[-/.](?:[0-1]?[0-9]|[à§¦-à§§]?[à§¦-à§¯])[-/.](?:19|20|21)[0-9]{2}|(?:[à§¦-à§©]?[à§¦-à§¯]{1,2})[-/.](?:[à§¦-à§§]?[à§¦-à§¯]{1,2})[-/.](?:à§§à§¯|à§¨à§¦|à§¨à§§)[à§¦-à§¯]{2}/u)||[])[0]||'':'');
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

    const reserved=/^\/(?:à¦†à¦¬à§‡à¦¦à¦¨|abedon|cancel|retry|à¦ªà§à¦°à§‹à¦«à¦¾à¦‡à¦²|profiles|verify|verify-done|start-reviewed|otp\s*(?:keper|keeper))(?:\s|$)/iu.test(text);
    let officeSlash=false;
    // Route numeric office shortcuts with any valid suffix before the ordinary-text classifier.
    // The V153 command parser itself validates the office and modifiers.
    if (/^\/\s*[à§¦-à§¯0-9]{1,2}(?=\s*(?:\/|$))/u.test(text)) officeSlash=true;
    if (!officeSlash && /^\/[^\s]+/u.test(text) && !/^\/(?:make|cancel|à¦¬à¦¾à¦¤à¦¿à¦²)(?:\s|$)/iu.test(text)) {
      const officePart=text.slice(1).split('/')[0].trim();
      try { reactApplication.findOffice(officePart); officeSlash=true; } catch (_) {}
    }
    return active || ownerGroup || reserved || officeSlash || (!!message?.message?.reactionMessage && active);
  } catch (_) { return false; }
};

