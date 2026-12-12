'use strict';

// Dedicated V153 Playwright execution process. The V5.6 master process keeps
// the single Baileys socket; only browser automation is moved out-of-process.
const { PlaywrightBrowserManager } = require('./playwright-browser-manager');

const METHODS = new Set([
  'discardExistingSessions', 'restorePersistedSessions', 'startApplication', 'dispatch', 'uploadFile',
  'finalizePreview', 'createManualOtpKeeper', 'sendOtp', 'submitOtp', 'screenshot', 'status',
  'closeSession', 'close', 'ensureKeeperSession', 'refreshKeeperCsrf'
]);

const KEEPER_REFRESH_MS = 30 * 60 * 1000;
const keeperTimers = new Map();

const manager = new PlaywrightBrowserManager({
  onEvent: async event => {
    if (process.connected) process.send({ type: 'event', event });
  }
});

async function refreshKeeperCsrfInPage(keeperPage) {
  if (!keeperPage || keeperPage.isClosed()) throw new Error('Keeper page বন্ধ রয়েছে');
  return keeperPage.evaluate(async () => {
    const res = await fetch(location.href, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'follow' });
    const target = new URL(res.url, location.href);
    if (!res.ok || target.origin !== location.origin || /\/login|\/user\/create/i.test(target.pathname)) {
      throw new Error('BDRIS session শেষ হয়েছে');
    }
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tok = doc.querySelector('meta[name="_csrf"]')?.content || doc.querySelector('meta[name="csrf-token"]')?.content || doc.querySelector('input[name="_csrf"]')?.value || '';
    if (!tok) throw new Error('নতুন CSRF token পাওয়া যায়নি');
    document.querySelectorAll('meta[name="_csrf"],meta[name="csrf-token"]').forEach(m => { m.content = tok; });
    document.querySelectorAll('input[name="_csrf"],input[name="_csrf_token"]').forEach(i => { i.value = tok; });
    return tok;
  });
}

manager.refreshKeeperCsrf = async ({ sessionKey } = {}) => {
  const key = String(sessionKey || '').trim();
  if (!key) throw new Error('sessionKey আবশ্যক');
  const sess = manager.sessions?.get(key);
  if (!sess || sess.closed || !sess.keeperPage || sess.keeperPage.isClosed()) {
    throw new Error('Keeper session পাওয়া যায়নি');
  }
  const token = await refreshKeeperCsrfInPage(sess.keeperPage);
  return { ok: true, sessionKey: key, csrfTokenReady: !!token };
};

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

manager.ensureKeeperSession = async ({ sessionKey, json, raw = '', officeType = 'PERMANENT' } = {}) => {
  const key = String(sessionKey || '').trim() || DEFAULT_SHARED_KEEPER_JSON.__botSessionKey;
  const payloadJson = json && typeof json === 'object' ? json : DEFAULT_SHARED_KEEPER_JSON;
  const effectiveOffice = officeType || payloadJson.officeType || 'PERMANENT';
  const existing = manager.sessions?.get(key);
  if (!existing || existing.closed || !existing.page || existing.page.isClosed()) {
    await manager.startApplication({ sessionKey: key, json: payloadJson, raw, officeType: effectiveOffice });
  }
  const keeperRes = await manager.createManualOtpKeeper({ sessionKey: key });
  const sess = manager.sessions?.get(key);
  const csrfToken = await refreshKeeperCsrfInPage(sess?.keeperPage);
  if (!keeperTimers.has(key)) {
    const timer = setInterval(async () => {
      try {
        const cur = manager.sessions?.get(key);
        if (!cur || cur.closed || !cur.keeperPage || cur.keeperPage.isClosed()) return;
        await refreshKeeperCsrfInPage(cur.keeperPage);
        console.log(`[KEEPER 30M REFRESH] ok session=${key.slice(0, 8)}`);
      } catch (err) {
        console.warn(`[KEEPER 30M REFRESH] failed session=${key.slice(0, 8)}:`, err?.message || err);
      }
    }, KEEPER_REFRESH_MS);
    timer.unref?.();
    keeperTimers.set(key, timer);
  }
  return { ok: true, sessionKey: key, csrfTokenReady: !!csrfToken, keeper: keeperRes };
};

process.on('message', async message => {
  if (!message || message.type !== 'rpc' || !message.id) return;
  const { id, method, args = [] } = message;
  if (!METHODS.has(method) || typeof manager[method] !== 'function') {
    process.send?.({ type: 'response', id, ok: false, error: { message: `Unsupported Playwright worker method: ${method}` } });
    return;
  }
  try {
    const result = await manager[method](...(Array.isArray(args) ? args : []));
    process.send?.({ type: 'response', id, ok: true, result });
  } catch (error) {
    process.send?.({ type: 'response', id, ok: false, error: {
      message: error?.message || String(error), stack: error?.stack || '', code: error?.code || ''
    } });
  }
});

process.on('disconnect', async () => {
  try { await manager.close(); } catch (_) {}
  process.exit(0);
});

process.send?.({ type: 'ready', pid: process.pid });
console.log(`[V155 PLAYWRIGHT WORKER] ready pid=${process.pid}; isolated from V5.6 Bot event loop`);
