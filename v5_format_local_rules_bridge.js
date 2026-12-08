'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const ROOT_DIR = __dirname;
const PYTHON_SCRIPT = path.join(ROOT_DIR, 'python_format_local_rules.py');
const STORE_FILE = path.join(ROOT_DIR, 'data', 'v5-format-daily-tracker.json');

const BN_EMOJI_DIGITS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];

function toCircledNumber(n) {
  const num = Math.max(1, Number(n) || 1);
  return String(num).split('').map(ch => BN_EMOJI_DIGITS[Number(ch)] || ch).join('');
}

function resolvePythonBin() {
  const candidates = [
    path.join(ROOT_DIR, 'paddle-env', 'Scripts', 'python.exe'),
    path.join(ROOT_DIR, 'HYBRID-EXTRACTION-LAB', '.venv', 'Scripts', 'python.exe'),
    'python',
    'python3'
  ];
  for (const bin of candidates) {
    if (path.isAbsolute(bin) && fs.existsSync(bin)) return bin;
  }
  return 'python';
}

// Daily cycle: 02:00 AM Asia/Dhaka (UTC+06:00) through next day 02:00 AM.
function cycleWindowStart(ts = Date.now()) {
  const d = new Date(Number(ts) || Date.now());
  const utc = new Date(d.getTime());
  const dhakaOffsetMs = 6 * 3600 * 1000;
  const local = new Date(utc.getTime() + dhakaOffsetMs);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  let startUtcMs = Date.UTC(year, month, day, -4, 0, 0, 0);
  if (utc.getTime() < startUtcMs) {
    startUtcMs -= 24 * 3600 * 1000;
  }
  return startUtcMs;
}

function loadStore() {
  const fallback = { entries: [], completedKeys: [] };
  try {
    if (!fs.existsSync(STORE_FILE)) return fallback;
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      entries: Array.isArray(raw.entries) ? raw.entries : [],
      completedKeys: Array.isArray(raw.completedKeys) ? raw.completedKeys : []
    };
  } catch (_) {
    return fallback;
  }
}

function saveStore(data) {
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_FILE);
}

// Strict offline fallback without external API calls when Python subprocess cannot run
function strictLocalFallback(items) {
  return items.map(it => {
    const text = String(it?.text || '');
    const dobMatch = text.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-]((?:19|20)\d{2})\b/);
    const dob = dobMatch ? `${dobMatch[3]}-${dobMatch[2].padStart(2, '0')}-${dobMatch[1].padStart(2, '0')}` : '';
    const bnName = (text.match(/(?:নাম\s*\((?:বাংলা|বাংলায়|বাংলায়|Bangla)\)|বাংলা\s*নাম)\s*[:：ঃ=-]?\s*([^\r\n]+)/i)?.[1] || '').trim();
    const enName = (text.match(/(?:নাম\s*\((?:ইংরেজি|ইংরেজী|English)\)|name(?:\s*\((?:EN|English)\))?|ইংরেজি\s*নাম)\s*[:：ঃ=-]?\s*([^\r\n]+)/i)?.[1] || '').trim();
    const fatherBn = (text.match(/(?:পিতার\s*নাম(?:\s*\((?:বাংলা|বাংলায়|বাংলায়|Bangla)\))?|পিতা(?:\s*\((?:বাংলা|বাংলায়|বাংলায়|Bangla)\))?|পিতার\s*বাংলা\s*নাম)\s*[:：ঃ=-]?\s*([^\r\n]+)/i)?.[1] || '').trim();
    const motherBn = (text.match(/(?:মাতার\s*নাম(?:\s*\((?:বাংলা|বাংলায়|বাংলায়|Bangla)\))?|মাতা(?:\s*\((?:বাংলা|বাংলায়|বাংলায়|Bangla)\))?|মাতার\s*বাংলা\s*নাম|মায়ের\s*নাম|মায়ের\s*নাম)\s*[:：ঃ=-]?\s*([^\r\n]+)/i)?.[1] || '').trim();
    const hasBirthplaceCue = /(?:জন্ম\s*স্থান|জন্মস্থান|birth\s*place|place\s*of\s*birth)/i.test(text);
    const hasAddressCue = /(?:ঠিকানা|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|বর্তমান\s*ঠিকানা|permanent\s*address|present\s*address|\baddress\b)/i.test(text);
    const hasBn = /[\u0980-\u09ff]/.test(bnName);
    const hasEn = /[A-Za-z]/.test(enName);
    const hasFBn = /[\u0980-\u09ff]/.test(fatherBn);
    const hasMBn = /[\u0980-\u09ff]/.test(motherBn);
    const isFormat = Boolean(dob && hasBn && hasEn && hasFBn && hasMBn && hasBirthplaceCue && hasAddressCue);
    return {
      id: String(it?.id || ''),
      is_format: isFormat,
      name: bnName || enName || '',
      nameBn: bnName,
      nameEn: enName,
      fatherBn,
      motherBn,
      dob,
      reason: isFormat ? 'strict_local_fallback_match' : 'strict_local_fallback_incomplete'
    };
  });
}

async function runPythonRulesBatch(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const pyBin = resolvePythonBin();
  const payload = JSON.stringify({ items: list });
  try {
    const { stdout } = await execFileAsync(pyBin, [PYTHON_SCRIPT], {
      input: payload,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });
    const parsed = JSON.parse(String(stdout || '{}'));
    if (parsed && parsed.ok && Array.isArray(parsed.results)) {
      return parsed.results;
    }
  } catch (_) {
    // Offline local fallback only (no external API)
  }
  return strictLocalFallback(list);
}

// Uses ONLY local Python rules + local GEO data (never calls React parser API or external AI)
async function verifyFormatViaV153LocalRules(_v153Engine, rawText, fallbackItems = []) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  const splitChunks = text.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);
  const items = fallbackItems.length
    ? fallbackItems
    : (splitChunks.length > 1 ? splitChunks : [text]).map((txt, idx) => ({
        id: `fmt-${Date.now()}-${idx}`,
        text: txt
      }));
  const pyVerdicts = await runPythonRulesBatch(items);
  return pyVerdicts.map((v, idx) => {
    const diag = v?.diagnostics || {};
    const statusLabel = v?.is_format === true ? 'PASS' : 'FAIL';
    console.log(
      `[V5 FORMAT RULES] #${idx + 1} ${statusLabel} | nameBn=${diag.nameBn ? 'OK' : 'NO'} nameEn=${diag.nameEn ? 'OK' : 'NO'} dob=${diag.dob ? 'OK' : 'NO'} fatherBn=${diag.fatherBn ? 'OK' : 'NO'} motherBn=${diag.motherBn ? 'OK' : 'NO'} geoBp=${diag.birthplaceGeo ? 'OK' : 'NO'} geoAddr=${diag.addressGeo ? 'OK' : 'NO'} | reason=${v?.reason || '-'}`
    );
    return { v, idx };
  })
    .filter(({ v }) => v && v.is_format === true)
    .map(({ v, idx }) => ({
      id: v.id || `fmt-${Date.now()}-${idx}`,
      is_format: true,
      name: v.name || v.nameBn || v.nameEn || '',
      nameBn: v.nameBn || '',
      nameEn: v.nameEn || '',
      fatherBn: v.fatherBn || '',
      motherBn: v.motherBn || '',
      dob: v.dob || '',
      rawText: items[idx]?.text || text
    }));
}

function normalizeText(v) {
  return String(v || '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

function normalizeDob(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function recordVerifiedFormats({ chatId, senderId, messages = [], at = Date.now() }) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  const winEnd = winStart + 24 * 3600 * 1000;
  const activeEntries = store.entries.filter(e => Number(e.at || 0) >= winStart && Number(e.at || 0) < winEnd);

  const sourceId = String(chatId || '').endsWith('@g.us')
    ? String(chatId || '').trim()
    : String(senderId || chatId || '').trim();
  const groupId = String(chatId || '').endsWith('@g.us') ? String(chatId || '').trim() : '';
  const lidId = String(senderId || '').endsWith('@lid')
    ? String(senderId || '').trim()
    : (String(chatId || '').endsWith('@lid') ? String(chatId || '').trim() : '');

  const perSourceExistingCount = activeEntries.filter(e => e.sourceId === sourceId).length;
  let seq = perSourceExistingCount;
  const added = [];

  for (const m of messages) {
    if (!m || !m.is_format) continue;
    const normDob = normalizeDob(m.dob || '');
    const normName = normalizeText(m.name || '').toLowerCase();
    const existingDup = activeEntries.find(e =>
      e.sourceId === sourceId &&
      normDob &&
      normalizeDob(e.dob) === normDob &&
      (!normName || normalizeText(e.name).toLowerCase() === normName)
    );
    if (existingDup) {
      if (m.name && !existingDup.name) existingDup.name = String(m.name).trim();
      if (m.nameBn && !existingDup.nameBn) existingDup.nameBn = String(m.nameBn).trim();
      if (m.nameEn && !existingDup.nameEn) existingDup.nameEn = String(m.nameEn).trim();
      if (m.fatherBn && !existingDup.fatherBn) existingDup.fatherBn = String(m.fatherBn).trim();
      if (m.motherBn && !existingDup.motherBn) existingDup.motherBn = String(m.motherBn).trim();
      continue;
    }
    seq += 1;
    const entry = {
      id: m.id || `${at}-${Math.random().toString(36).slice(2, 8)}`,
      at: Number(at) || Date.now(),
      windowStart: winStart,
      sourceId,
      chatId: String(chatId || '').trim(),
      lidId,
      groupId,
      serial: seq,
      name: String(m.name || '').trim(),
      nameBn: String(m.nameBn || '').trim(),
      nameEn: String(m.nameEn || '').trim(),
      fatherBn: String(m.fatherBn || '').trim(),
      motherBn: String(m.motherBn || '').trim(),
      dob: normDob,
      status: 'pending',
      rawText: String(m.rawText || '').trim(),
      confirmMessageId: ''
    };
    activeEntries.push(entry);
    added.push(entry);
  }

  const keepSince = winStart - 7 * 24 * 3600 * 1000;
  const olderEntries = store.entries.filter(e => Number(e.at || 0) < winStart && Number(e.at || 0) >= keepSince);
  store.entries = [...olderEntries, ...activeEntries];
  saveStore(store);

  const lines = added.map(item => `${toCircledNumber(item.serial)} ${item.name || 'নাম নেই'}`);
  return {
    added,
    replyText: lines.join('\n'),
    totalForSourceToday: seq,
    sourceId,
    lidId,
    groupId
  };
}

function attachConfirmMessageId(entryId, messageId) {
  if (!entryId || !messageId) return;
  const store = loadStore();
  const row = store.entries.find(e => e.id === entryId);
  if (row) {
    row.confirmMessageId = String(messageId);
    saveStore(store);
  }
}

function matchForwardedFormat({ dob, name, fallbackJid = '', fallbackGroupId = '', at = Date.now() }) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  const normD = normalizeDob(dob);
  const normN = normalizeText(name).toLowerCase();

  const candidates = store.entries
    .filter(e => Number(e.at || 0) >= winStart - 24 * 3600 * 1000)
    .slice()
    .reverse();

  let matched = null;
  if (normD && normN) {
    matched = candidates.find(e => normalizeDob(e.dob) === normD && normalizeText(e.name).toLowerCase().includes(normN))
      || candidates.find(e => normalizeDob(e.dob) === normD && normN.includes(normalizeText(e.name).toLowerCase()) && normalizeText(e.name).length >= 2);
  }
  if (!matched && normD) {
    matched = candidates.find(e => normalizeDob(e.dob) === normD);
  }
  if (!matched && normN && normN.length >= 2) {
    matched = candidates.find(e => normalizeText(e.name).toLowerCase() === normN);
  }

  const resolvedJid = String(matched?.lidId || matched?.sourceId || matched?.chatId || fallbackJid || '').trim();
  const resolvedGroupId = String(matched?.groupId || fallbackGroupId || (resolvedJid.endsWith('@g.us') ? resolvedJid : '')).trim();
  return {
    matched: matched || null,
    customerJid: resolvedJid,
    groupId: resolvedGroupId,
    name: matched?.name || name || '',
    dob: matched?.dob || normD || ''
  };
}

function markFormatStatus({ dob, name, customerJid, status = 'completed', at = Date.now() }) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  const normD = normalizeDob(dob);
  const normN = normalizeText(name).toLowerCase();
  const normJid = String(customerJid || '').trim();

  for (let i = store.entries.length - 1; i >= 0; i--) {
    const e = store.entries[i];
    if (Number(e.at || 0) < winStart - 24 * 3600 * 1000) continue;
    const dobOk = normD && normalizeDob(e.dob) === normD;
    const jidOk = normJid && (e.lidId === normJid || e.sourceId === normJid || e.chatId === normJid || e.groupId === normJid);
    const nameOk = normN && normalizeText(e.name).toLowerCase() === normN;
    if ((dobOk && (jidOk || nameOk || !normJid)) || (jidOk && !normD && nameOk)) {
      if (e.status !== 'completed') {
        e.status = status;
        e.updatedAt = Number(at) || Date.now();
        saveStore(store);
        return e;
      }
    }
  }
  return null;
}

function getPendingFormatsForReview(at = Date.now()) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  return store.entries.filter(e => Number(e.at || 0) >= winStart && e.status !== 'completed');
}

function getCompletedFormatsForDay(at = Date.now()) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  return store.entries.filter(e => Number(e.at || 0) >= winStart && e.status === 'completed');
}

function getDailySourceSummary(at = Date.now()) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  const items = store.entries.filter(e => Number(e.at || 0) >= winStart);
  const bySource = new Map();
  let totalIncoming = 0;
  let totalCompleted = 0;
  let totalPending = 0;

  for (const item of items) {
    const key = item.sourceId || item.chatId || 'unknown';
    const row = bySource.get(key) || {
      sourceId: key,
      lidId: item.lidId || '',
      groupId: item.groupId || '',
      incoming: 0,
      completed: 0,
      pending: 0,
      items: []
    };
    row.incoming += 1;
    totalIncoming += 1;
    if (item.status === 'completed') {
      row.completed += 1;
      totalCompleted += 1;
    } else {
      row.pending += 1;
      totalPending += 1;
    }
    row.items.push({
      serial: item.serial,
      name: item.name,
      dob: item.dob,
      status: item.status
    });
    bySource.set(key, row);
  }

  return {
    windowStart: winStart,
    windowEnd: winStart + 24 * 3600 * 1000,
    totalIncoming,
    totalCompleted,
    totalPending,
    sources: [...bySource.values()]
  };
}

function upsertSingleReactionFormat({ dob, name, nameBn = '', nameEn = '', lidId = '', groupId = '', officeName = '', status = 'pending', at = Date.now() }) {
  const store = loadStore();
  const winStart = cycleWindowStart(at);
  const winEnd = winStart + 24 * 3600 * 1000;
  const activeEntries = store.entries.filter(e => Number(e.at || 0) >= winStart && Number(e.at || 0) < winEnd);
  const olderEntries = store.entries.filter(e => Number(e.at || 0) < winStart);

  const normD = normalizeDob(dob);
  const cleanLid = String(lidId || '').trim();
  const cleanGroup = String(groupId || '').trim();
  const sourceId = cleanGroup || cleanLid || 'unknown';
  const displayName = String(name || nameBn || nameEn || '').trim();
  const cleanOffice = String(officeName || '').trim();

  let target = null;
  for (let i = activeEntries.length - 1; i >= 0; i--) {
    const e = activeEntries[i];
    const sameDob = normD && normalizeDob(e.dob) === normD;
    const sameSource = (cleanLid && (e.lidId === cleanLid || e.sourceId === cleanLid)) ||
      (cleanGroup && (e.groupId === cleanGroup || e.sourceId === cleanGroup));
    if (sameDob && (sameSource || !cleanLid && !cleanGroup)) {
      target = e;
      break;
    }
  }

  if (target) {
    if (displayName) target.name = displayName;
    if (nameBn) target.nameBn = String(nameBn).trim();
    if (nameEn) target.nameEn = String(nameEn).trim();
    if (normD) target.dob = normD;
    if (cleanLid) target.lidId = cleanLid;
    if (cleanGroup) target.groupId = cleanGroup;
    if (cleanOffice) target.officeName = cleanOffice;
    if (status) target.status = status;
    target.updatedAt = Number(at) || Date.now();
  } else {
    const nextSerial = activeEntries.filter(e => e.sourceId === sourceId).length + 1;
    target = {
      id: `rx-${at}-${Math.random().toString(36).slice(2, 8)}`,
      at: Number(at) || Date.now(),
      windowStart: winStart,
      sourceId,
      chatId: cleanGroup || cleanLid,
      lidId: cleanLid,
      groupId: cleanGroup,
      serial: nextSerial,
      name: displayName,
      nameBn: String(nameBn || '').trim(),
      nameEn: String(nameEn || '').trim(),
      dob: normD,
      officeName: cleanOffice,
      status: status || 'pending',
      rawText: '',
      confirmMessageId: ''
    };
    activeEntries.push(target);
  }

  store.entries = [...olderEntries, ...activeEntries];
  saveStore(store);
  console.log(
    `[SINGLE FORMAT UPSERT] name=${target.name || '-'} dob=${target.dob || '-'} lid=${target.lidId || '-'} group=${target.groupId || '-'} office=${target.officeName || '-'}`
  );
  return target;
}

module.exports = {
  toCircledNumber,
  cycleWindowStart,
  runPythonRulesBatch,
  verifyFormatViaV153LocalRules,
  recordVerifiedFormats,
  upsertSingleReactionFormat,
  attachConfirmMessageId,
  matchForwardedFormat,
  markFormatStatus,
  getPendingFormatsForReview,
  getCompletedFormatsForDay,
  getDailySourceSummary
};
