/**
 * Bot Bridge (V153 API-ONLY)
 * ==========================
 * Local HTTP + WebSocket bridge between the BDRIS Chrome Extension and the
 * V153 Bot Server. This module contains ZERO browser automation: it never
 * requires puppeteer / puppeteer-core / playwright and never launches Chrome.
 *
 * Contract preserved from the Extension (background.js V3.7.99):
 *   - GET  /health            -> { ok:true, name:'new-extension-bridge-bot', ... }
 *   - WS   /extension         -> HELLO / PING->PONG / COMMAND / COMMAND_RESULT /
 *                                BDRIS_HTTP_RESPONSE / BDRIS_FLOW_TRACE /
 *                                PROFILE_ID_CONFLICT
 *   - GET  /next-command?profileId=&profileEmail=
 *   - POST /command-result    { profileId, id, ok, result|error }
 *   - POST /extension         (event ingest: single event or {events:[...]})
 *   - POST /document-request  { jid, sessionKey, tabId }
 *
 * Fixed port: 8791 (env BRIDGE_PORT only changes it deliberately; the Bridge
 * never scans or switches ports on its own).
 *
 * Event envelope (every event / command):
 *   { requestId, applicationId, profileId, sessionId, eventType, timestamp, status, data? }
 *
 * Reliability: ACK + retry + duplicate-event protection + persistent spool so
 * events survive temporary disconnects. Reconnection never restarts the server.
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------- security --
const LOCAL_HOST = '127.0.0.1';
const BRIDGE_NAME = 'new-extension-bridge-bot';
const BRIDGE_PORT = Math.max(1024, parseInt(process.env.BRIDGE_PORT, 10) || 8791);
const BRIDGE_TOKEN = String(process.env.BRIDGE_TOKEN || '').trim(); // optional shared secret
const MAX_JSON_BYTES = 512 * 1024;           // normal command/event payloads
const MAX_RELAY_BYTES = 8 * 1024 * 1024;     // display/trace relays with inline data
const SPOOL_FILE = path.join(__dirname, '.bridge-spool.json');
const SPOOL_MAX_EVENTS = 5000;
const SEEN_CACHE_MAX = 20000;
const INFLIGHT_TIMEOUT_MS = 120000;          // command-result wait before requeue
const PROFILE_HEARTBEAT_MS = 120000;

// ------------------------------------------------------------------- state --
let wssFactory = null;
function loadWsFactory() {
  if (wssFactory) return wssFactory;
  try { wssFactory = require('ws'); } catch (_) { wssFactory = null; }
  return wssFactory;
}

const profiles = new Map();      // profileId -> { profileEmail, sockets:Set, lastSeen, queue:[], inflight:Map }
const inflight = new Map();      // commandId -> { command, profileId, queuedAt, timer, attempts }
const seenEventIds = new Map();  // eventId -> ts (duplicate-event protection)
const sessions = new Map();      // applicationId -> session (owned by orchestrator, mirrored here for isolation)
let eventHandler = null;         // async (event) => void  (orchestrator)
let documentRequestHandler = null; // async (payload) => {ok, ...}
let commandIdSeq = 0;
let spoolDirty = false;

// ------------------------------------------------------------------ helpers --
function nowIso() { return new Date().toISOString(); }
function newId(prefix) { return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`; }

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('payload too large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': 'chrome-extension://*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function authorized(req) {
  if (!BRIDGE_TOKEN) return true;
  const header = String(req.headers['x-bridge-token'] || '');
  if (header.length === BRIDGE_TOKEN.length) {
    return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(BRIDGE_TOKEN));
  }
  return false;
}

function eventEnvelope(partial) {
  return {
    requestId: partial.requestId || newId('evt'),
    applicationId: String(partial.applicationId || partial.applicationID || ''),
    profileId: String(partial.profileId || ''),
    sessionId: String(partial.sessionId || ''),
    eventType: String(partial.eventType || 'unknown'),
    timestamp: partial.timestamp || nowIso(),
    status: String(partial.status || 'ok'),
    data: partial.data === undefined ? {} : partial.data,
  };
}

// Duplicate-event protection: same requestId delivered twice is ACKed once.
function isDuplicate(evt) {
  const key = String(evt.requestId || '');
  if (!key) return false;
  if (seenEventIds.has(key)) return true;
  seenEventIds.set(key, Date.now());
  if (seenEventIds.size > SEEN_CACHE_MAX) {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [k, t] of seenEventIds) { if (t < cutoff) seenEventIds.delete(k); if (seenEventIds.size <= SEEN_CACHE_MAX * 0.8) break; }
  }
  return false;
}

// ----------------------------------------------------------- persistent spool --
function loadSpool() {
  try {
    if (!fs.existsSync(SPOOL_FILE)) return [];
    const raw = JSON.parse(fs.readFileSync(SPOOL_FILE, 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch (_) { return []; }
}
function persistSpool(list) {
  spoolDirty = true;
  spoolDebounce();
}
let spoolTimer = null;
function spoolDebounce() {
  if (spoolTimer || !spoolDirty) return;
  spoolTimer = setTimeout(() => {
    spoolTimer = null; spoolDirty = false;
    try { fs.writeFileSync(SPOOL_FILE, JSON.stringify(unackedEvents.slice(-SPOOL_MAX_EVENTS))); }
    catch (_) { /* spool write failures must never break the bridge */ }
  }, 250);
}

let unackedEvents = loadSpool(); // events awaiting Extension ACK (relay queue)

// ----------------------------------------------------------------- profiles --
function getProfile(profileId, profileEmail) {
  const id = String(profileId || '').trim();
  if (!/^[a-f0-9-]{6,64}$/i.test(id)) return null;
  let p = profiles.get(id);
  if (!p) { p = { profileId: id, profileEmail: String(profileEmail || ''), sockets: new Set(), lastSeen: Date.now(), queue: [] }; profiles.set(id, p); }
  if (profileEmail && p.profileEmail !== profileEmail) p.profileEmail = profileEmail;
  p.lastSeen = Date.now();
  return p;
}

// --------------------------------------------------------------- commands ----
function enqueueCommand(profileId, action, data) {
  const p = profiles.get(String(profileId || ''));
  if (!p) return null;
  const command = {
    id: newId('cmd'),
    action,
    data: data || {},
    requestId: newId('cmd'),
    applicationId: (data && data.applicationId) || '',
    profileId: p.profileId,
    sessionId: (data && data.sessionId) || '',
    eventType: 'bot-command',
    timestamp: nowIso(),
    status: 'queued',
  };
  p.queue.push(command);
  flushProfileCommands(p);
  return command;
}

function flushProfileCommands(p) {
  for (const ws of p.sockets) {
    if (ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'COMMAND', command: p.queue[0] })); } catch (_) {} }
  }
}

function commandResult(profileId, commandId, ok, payload) {
  const p = profiles.get(String(profileId || ''));
  const entry = inflight.get(commandId);
  if (!entry) {
    // Duplicate / late result. ACKed but not re-processed (duplicate protection).
    return { ok: true, duplicate: true };
  }
  clearTimeout(entry.timer);
  inflight.delete(commandId);
  if (p) p.queue = p.queue.filter(c => c.id !== commandId);
  if (eventHandler) {
    eventHandler(eventEnvelope({
      requestId: commandId,
      applicationId: entry.command.applicationId,
      profileId: entry.profileId,
      sessionId: entry.command.sessionId,
      eventType: 'command-result',
      status: ok ? 'ok' : 'error',
      data: { commandId, ok, result: sanitize(payload && payload.result, payload && payload.error) },
    })).catch(() => {});
  }
  return { ok: true };
}

function requeueExpired() {
  const now = Date.now();
  for (const [id, entry] of inflight) {
    if (now - entry.queuedAt > INFLIGHT_TIMEOUT_MS) {
      inflight.delete(id);
      clearTimeout(entry.timer);
      const p = profiles.get(entry.profileId);
      if (p && entry.attempts < 3) { entry.attempts++; p.queue.push(entry.command); flushProfileCommands(p); }
      else if (eventHandler) {
        eventHandler(eventEnvelope({
          requestId: id, applicationId: entry.command.applicationId, profileId: entry.profileId,
          sessionId: entry.command.sessionId, eventType: 'command-timeout', status: 'error',
          data: { commandId: id, attempts: entry.attempts },
        })).catch(() => {});
      }
    }
  }
}
setInterval(requeueExpired, 15000).unref();

function sanitize(result, error) {
  const out = { ...(result || {}) };
  if (error) out.error = String(error).slice(0, 800);
  // Never relay session secrets to dashboards.
  for (const k of ['cookie', 'cookies', 'csrf', '_csrf', 'token', 'otp', 'authorization']) {
    if (k in out) out[k] = '[redacted]';
  }
  return out;
}

// ------------------------------------------------------------------ events ---
async function ingestEvents(payload) {
  const list = Array.isArray(payload?.events) ? payload.events : [payload];
  const acks = [];
  for (const raw of list.slice(0, 200)) {
    const evt = eventEnvelope(raw);
    if (isDuplicate(evt)) { acks.push({ requestId: evt.requestId, duplicate: true }); continue; }
    acks.push({ requestId: evt.requestId });
    unackedEvents.push({ ...evt, acked: false });
    if (unackedEvents.length > SPOOL_MAX_EVENTS) unackedEvents.splice(0, unackedEvents.length - SPOOL_MAX_EVENTS);
    persistSpool();
    if (eventHandler) await eventHandler(evt).catch(() => {});
  }
  return { ok: true, acks };
}

// --------------------------------------------------------------- websocket ---
function attachWebSocket(server) {
  const wsMod = loadWsFactory();
  if (!wsMod) { console.warn('[BOT BRIDGE] ws module unavailable; HTTP polling still works'); return; }
  const wss = new wsMod.Server({ noServer: true, maxPayload: MAX_RELAY_BYTES });
  server.on('upgrade', (req, socket, head) => {
    const url = String(req.url || '').split('?')[0];
    if (url !== '/extension' || req.socket.remoteAddress?.replace('::ffff:', '') !== LOCAL_HOST) {
      socket.destroy(); return;
    }
    if (BRIDGE_TOKEN && !authorized(req)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws) => {
    let profile = null;
    let pingTimer = setInterval(() => { if (ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'PING', timestamp: nowIso() })); } catch (_) {} } }, 25000);
    ws.on('close', () => {
      clearInterval(pingTimer);
      if (profile) { profile.sockets.delete(ws); }
    });
    ws.on('error', () => { try { ws.close(); } catch (_) {} });
    ws.on('message', data => {
      let msg; try { msg = JSON.parse(data.toString()); } catch (_) { return; }
      if (msg?.type === 'HELLO') {
        const p = getProfile(msg.profileId, msg.profileEmail);
        if (!p) { try { ws.send(JSON.stringify({ type: 'HELLO_NAK', reason: 'invalid profileId' })); } catch (_) {} ws.close(); return; }
        profile = p; p.sockets.add(ws);
        try { ws.send(JSON.stringify({ type: 'HELLO_ACK', server: BRIDGE_NAME, timestamp: nowIso() })); } catch (_) {}
        // Redeliver events that were spooled while this socket was offline.
        for (const evt of unackedEvents) {
          if (evt.profileId && evt.profileId !== p.profileId) continue; // session isolation
          if (!evt.profileId) continue; // global events only go to dashboards
          try { ws.send(JSON.stringify({ type: 'EVENT', event: evt })); } catch (_) {}
        }
        if (p.queue.length) flushProfileCommands(p);
      } else if (msg?.type === 'PONG') {
        if (profile) profile.lastSeen = Date.now();
      } else if (msg?.type === 'EVENT') {
        ingestEvents(msg.event).catch(() => {});
      } else if (msg?.type === 'EVENT_ACK') {
        const ids = Array.isArray(msg.requestIds) ? msg.requestIds : (msg.requestId ? [msg.requestId] : []);
        for (const id of ids) {
          const i = unackedEvents.findIndex(e => e.requestId === id && (!profile || !e.profileId || e.profileId === profile.profileId));
          if (i >= 0) { unackedEvents.splice(i, 1); persistSpool(); }
        }
      } else if (msg?.type === 'COMMAND_RESULT') {
        const p = profile || (msg.profileId ? getProfile(msg.profileId) : null);
        const res = commandResult(msg.profileId || p?.profileId, msg.id, !!msg.ok, { result: msg.result, error: msg.error });
        try { ws.send(JSON.stringify({ type: 'COMMAND_RESULT_ACK', id: msg.id, ...res })); } catch (_) {}
      } else if (msg?.type === 'BDRIS_HTTP_RESPONSE' || msg?.type === 'BDRIS_FLOW_TRACE') {
        if (eventHandler) {
          eventHandler(eventEnvelope({
            requestId: msg.id || newId('relay'),
            applicationId: String(msg.sessionKey || ''),
            profileId: profile?.profileId || '',
            sessionId: String(msg.sessionKey || ''),
            eventType: msg.type,
            status: msg.type === 'BDRIS_STAGE_ERROR' ? 'error' : (msg.item?.ok === false ? 'error' : 'ok'),
            data: { item: msg.item || {} },
          })).catch(() => {});
        }
      }
    });
  });
}

// ----------------------------------------------------------------- http api --
function startHttpBridge(handlers) {
  eventHandler = handlers.onEvent || null;
  documentRequestHandler = handlers.onDocumentRequest || null;

  const server = http.createServer(async (req, res) => {
    const remote = req.socket.remoteAddress?.replace('::ffff:', '');
    if (remote && remote !== LOCAL_HOST) { res.writeHead(403); res.end('local only'); return; }
    const url = new URL(req.url, `http://${LOCAL_HOST}:${BRIDGE_PORT}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    try {
      if (pathname.startsWith('/bot/api/') && handlers.control) {
        const body = req.method === 'POST' || req.method === 'PUT'
          ? JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString('utf8') || '{}')
          : Object.fromEntries(url.searchParams);
        const result = await handlers.control(req.method, pathname, body);
        return json(res, result?.httpStatus || (result?.ok === false ? 400 : 200), result);
      }
      switch (pathname) {
        case '/health': {
          return json(res, 200, {
            ok: true, name: BRIDGE_NAME, service: 'V153 Bot Bridge (API-ONLY)',
            port: BRIDGE_PORT, profiles: profiles.size, activeSessions: sessions.size,
            spoolPending: unackedEvents.length, browserRuntime: 'none (API-only)', time: nowIso(),
          });
        }
        case '/next-command': {
          const p = getProfile(url.searchParams.get('profileId'), url.searchParams.get('profileEmail'));
          if (!p) return json(res, 400, { ok: false, error: 'invalid profileId' });
          let command = p.queue[0] || null;
          if (command) {
            // Move to in-flight; the same command is not re-delivered until
            // the result or the in-flight timeout arrives (retry, not dup).
            p.queue.shift();
            command = { ...command, attempts: (command.attempts || 0) };
            const timer = setTimeout(requeueExpired, INFLIGHT_TIMEOUT_MS + 1000);
            timer.unref?.();
            inflight.set(command.id, { command, profileId: p.profileId, queuedAt: Date.now(), timer, attempts: (command.attempts || 0) + 1 });
            command.attempts = (command.attempts || 0) + 1;
          }
          return json(res, 200, { ok: true, command, serverTime: nowIso() });
        }
        case '/command-result': {
          const body = JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString('utf8') || '{}');
          if (!body.profileId || !body.id) return json(res, 400, { ok: false, error: 'profileId and id required' });
          const r = commandResult(body.profileId, body.id, !!body.ok, { result: body.result, error: body.error });
          return json(res, 200, r);
        }
        case '/extension': {
          if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST required' });
          const body = JSON.parse((await readBody(req, MAX_RELAY_BYTES)).toString('utf8') || '{}');
          const r = await ingestEvents(body);
          return json(res, 200, r);
        }
        case '/document-request': {
          const body = JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString('utf8') || '{}');
          let result = { ok: false, error: 'no document-request handler configured' };
          if (documentRequestHandler) result = await documentRequestHandler(body);
          if (eventHandler) {
            await eventHandler(eventEnvelope({
              requestId: newId('docreq'),
              applicationId: String(body.sessionKey || ''),
              profileId: '', sessionId: String(body.sessionKey || ''),
              eventType: 'document-request', status: result?.ok ? 'ok' : 'error',
              data: { jid: String(body.jid || '') },
            })).catch(() => {});
          }
          return json(res, 200, result);
        }
        case '/dashboard/api/progress': {
          if (handlers.getProgress) return json(res, 200, handlers.getProgress());
          return json(res, 200, { applications: [] });
        }
        case '/dashboard/api/sessions': {
          if (handlers.getSessions) return json(res, 200, handlers.getSessions());
          return json(res, 200, { sessions: [] });
        }
        case '/dashboard': {
          const page = path.join(__dirname, 'bdris-progress-dashboard.html');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(fs.readFileSync(page));
          return;
        }
        default:
          res.writeHead(404); res.end('not found');
      }
    } catch (err) {
      const code = err?.code === 413 ? 413 : (err instanceof SyntaxError ? 400 : 500);
      json(res, code, { ok: false, error: String(err?.message || err).slice(0, 300) });
    }
  });

  attachWebSocket(server);
  return server;
}

// ---------------------------------------------------------------- public api --
function startBridge(options = {}) {
  const server = startHttpBridge(options.handlers || {});
  return new Promise(resolve => {
    server.listen(BRIDGE_PORT, LOCAL_HOST, () => {
      console.log(`[BOT BRIDGE] listening http://127.0.0.1:${BRIDGE_PORT} (fixed port, API-only)`);
      resolve({ server, port: BRIDGE_PORT });
    });
    server.on('error', err => {
      console.error('[BOT BRIDGE] failed to start on fixed port', BRIDGE_PORT, err?.code || err?.message);
      resolve({ server: null, port: BRIDGE_PORT, error: err });
    });
  });
}

module.exports = {
  startBridge,
  enqueueCommand,
  ingestEvents,
  getProfiles: () => profiles,
  markAcked: ids => {
    for (const id of ids) {
      const i = unackedEvents.findIndex(e => e.requestId === id);
      if (i >= 0) { unackedEvents.splice(i, 1); persistSpool(); }
    }
  },
  eventEnvelope, newId,
  BRIDGE_PORT, BRIDGE_NAME,
};
