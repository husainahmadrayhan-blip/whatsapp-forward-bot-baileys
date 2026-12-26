// Permanent Tailscale Review origin: also works when the user starts `node index.js` directly.
// Never let an unrelated inherited/blank environment value disable Review Links.
const REQUIRED_TAILSCALE_REVIEW_BASE_URL = 'https://desktop-18jqpvf.tail3c7dea.ts.net:10000';
const configuredReviewBaseUrl = String(process.env.TAILSCALE_REVIEW_BASE_URL || '').trim();
if (configuredReviewBaseUrl !== REQUIRED_TAILSCALE_REVIEW_BASE_URL) {
    process.env.TAILSCALE_REVIEW_BASE_URL = REQUIRED_TAILSCALE_REVIEW_BASE_URL;
}
process.env.TAILSCALE_REVIEW_HTTPS_PORT = '10000';

// Prevent a second standalone V5 bot process from opening another WhatsApp socket.
const V5_INSTANCE_LOCK = require('path').join(__dirname, '.v5-master-bot.lock');
function acquireV5InstanceLock() {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = require('fs').openSync(V5_INSTANCE_LOCK, 'wx');
            require('fs').writeFileSync(fd, String(process.pid), 'utf8');
            require('fs').closeSync(fd);
            process.on('exit', () => {
                try {
                    const owner = Number(require('fs').readFileSync(V5_INSTANCE_LOCK, 'utf8').trim());
                    if (owner === process.pid) require('fs').unlinkSync(V5_INSTANCE_LOCK);
                } catch (_) {}
            });
            return true;
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            let owner = 0;
            try { owner = Number(require('fs').readFileSync(V5_INSTANCE_LOCK, 'utf8').trim()); } catch (_) {}
            if (owner > 0) {
                try { process.kill(owner, 0); } catch (probeError) {
                    if (probeError.code === 'ESRCH') {
                        try { require('fs').unlinkSync(V5_INSTANCE_LOCK); } catch (_) {}
                        continue;
                    }
                    console.error('[V5 INSTANCE LOCK] cannot verify existing owner; refusing unsafe second start:', owner, probeError.message);
                    process.exit(1);
                }
                console.error('[V5 INSTANCE LOCK] another V5 bot is already running (pid=' + owner + '); this instance will exit.');
                process.exit(0);
            }
            try { require('fs').unlinkSync(V5_INSTANCE_LOCK); } catch (_) {}
        }
    }
    throw new Error('Unable to acquire V5 bot instance lock');
}
acquireV5InstanceLock();

const { BaileysTransport } = require('./baileys_transport');
const {
    capitalizeMakeEnglishAddress,
    isBilingualMakeAddressInput,
    normalizeMakeAddressValue,
    normalizeMakeDigits,
    parseMakeAddressPair,
    selectMakeAddressInput,
    splitMakeAddresses,
    validateMakeAddressPair
} = require('./make_address_input');
const {
    extractMBrn,
    normalizeMGender,
    resolveMBirthDistrict,
    selectMGenderByReaction
} = require('./m_identity_input');
// User-requested office ID mapping
const USER_OFFICE_ID_MAPPING = {
  "94296443215928@lid": "অঞ্চল-০৯ / Zon-09",
    "8801939527842@lid": "অঞ্চল-০৯ / Zon-09",
    "8801939527842@c.us": "অঞ্চল-০৯ / Zon-09"
};

function printQr(qr) { require('qrcode-terminal').generate(qr, { small: true }); }
const config = require('./config');
// Keep an immutable copy of built-in Office numbers before Dashboard/runtime overrides
// are merged. A Dashboard Office row may legitimately have an empty number; reaction
// handoff can then fall back to the configured built-in number for the SAME Office ID.
const BUILTIN_OFFICE_NUMBERS = Object.fromEntries(
    Object.values(config.OFFICES || {}).map(o => [String(o.id || ''), String(o.number || '').trim()])
);
const runtimeConfig = require('./runtime_config');
// Apply persisted Control Center edits on cold start, not just on first incoming message.
runtimeConfig.deepMerge(config, runtimeConfig.load());
const officeMatcher = require('./office_matcher');
const officeIdentity = require('./office_identity_policy');
const messageClassifier = require('./message_classifier');
const officeAI = require('./office_ai_intelligence');
const textToJson = require('./text_to_json');
const { OrderSystem } = require('./order_system');
const { SixDigitCodeMonitor } = require('./six_digit_code_monitor');
const { IdentityCounts } = require('./identity_counts');
const ocrUsage = require('./ocr_usage_tracker');
const caseStore = require('./case_store');
const { prepareApplicationCollage } = require('./application_document_collage');
const adminStore = require('./admin_store');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { OfficeSubmissionGuard } = require('./office_submission_guard');
const officeSubmissionGuard = new OfficeSubmissionGuard();

// ============================================================
// BAILEYS TRANSPORT
// ============================================================

const client = new BaileysTransport(config);
const unifiedPlatformBridge = require('./unified_platform_bridge');

// V153/V138 BDRIS workflow is a separate Node process. V5.6 owns the only
// Baileys login; the isolated V153 process uses this live socket over IPC.
process.env.V153_EMBEDDED = '1';
process.env.BRIDGE_PORT = process.env.BRIDGE_PORT || '8791';
process.env.VERIFY_SERVER_URL = process.env.VERIFY_SERVER_URL || 'http://127.0.0.1:3002';
let v153Engine = null;
try { v153Engine = new (require('./V153-Engine/src/v153-engine-client.js').V153EngineClient)({ isOfficeCommand: name => { try { require('./V153-Engine/src/react-application.js').findOffice(name); return true; } catch (_) { return false; } } }); }
catch (e) { console.log('❌ V153 engine load failed:', e.message); }
let v153Attached = false;
let v153Attaching = null;
let v153ServicesReady = false;
let v153StartupPromise = null;
async function startV153Services() {
    if (v153ServicesReady && v153Attached) return true;
    if (v153StartupPromise) return v153StartupPromise;
    v153StartupPromise = (async () => {
        // The application engine must not wait for a visible browser or the optional
        // React Parser UI. Attach the isolated worker first; parser availability is
        // reported independently and its own request path may use the Rules fallback.
        await attachV153Engine();
        if (!v153Attached) throw new Error('V153 Worker IPC ready confirmation missing');
        v153ServicesReady = true;
        console.log('[V153 SERVICES READY] isolated Worker IPC ready; browser/UI is not a startup dependency');
        const reactApp = require('./V153-Engine/src/react-application.js');
        reactApp.startEmbeddedParser({ openBrowser: false })
          .then(origin => console.log('[REACT SERVICE READY] parser API verified at ' + origin))
          .catch(error => console.warn('[REACT SERVICE OPTIONAL] parser unavailable; Engine remains online and parser fallback will be used:', error?.message || error));
        return true;
    })();
    try { return await v153StartupPromise; }
    finally { v153StartupPromise = null; }
}

async function attachV153Engine() {
    if (v153Attached || !v153Engine?.startEmbedded) return v153Attached;
    if (v153Attaching) return v153Attaching;
    v153Attaching = (async () => {
    if (typeof v153Engine.setOfficeMatchRegistrar === 'function') {
        v153Engine.setOfficeMatchRegistrar(registerV153ReactionOfficeMatch);
    }
    if (typeof v153Engine.setWalletBillingRegistrar === 'function') v153Engine.setWalletBillingRegistrar(handleV153WalletBilling);
    global.__BDRIS_V153_REACTION_HANDLER = (...args) => v153Engine.handleIncomingReactionEntries(...args);
    global.__BDRIS_V153_IMAGE_REGISTRY_HANDLER = payload => {
        if (typeof v153Engine?.call === 'function') {
            return v153Engine.call('handleOfficeDocumentImageRegistryUpsert', payload).catch(() => {});
        }
        return undefined;
    };
    global.__BDRIS_MARK_FORMAT_COMPLETED = (opts) => v5FormatRulesBridge.markFormatStatus({ ...opts, status: 'completed' });
    await v153Engine.startEmbedded(client);
    v153Attached = true;
    console.log('✅ V153/V138 isolated process attached to V5.6 master Baileys socket over IPC (single WhatsApp login)');
    return true;
    })();
    try { return await v153Attaching; }
    finally { v153Attaching = null; }
}


// Dashboard/runtime configuration is shared with the running bot. Reload the
// persisted overrides before processing every incoming message so Office/Zone
// changes made from the Dashboard take effect without restarting WhatsApp.
let lastRuntimeConfigSignature = '';
function reloadRuntimeConfigIfChanged() {
    try {
        const overrides = runtimeConfig.load();
        const signature = JSON.stringify(overrides || {});
        if (signature !== lastRuntimeConfigSignature) {
            runtimeConfig.deepMerge(config, overrides || {});
            lastRuntimeConfigSignature = signature;
            console.log('🔄 RUNTIME CONFIG RELOADED → Dashboard changes active');
        }
    } catch (e) {
        console.log('⚠️ Runtime config reload failed:', e.message);
    }
}

// ============================================================
// MEMORY
// ============================================================

const applications = new Map();
const dailyCounts = new Map();
const formatDailyCounts = new Map();
const cancelRequests = new Map();
const submissionCounts = new Map();
const processedMediaMessages = new Set();
const officeSerialCounts = new Map();
const officeSubmissionCounts = new Map();
const processedMediaKeys = new Set();
const processingMediaKeys = new Set();
const formatSessions = new Map();
const applicationDocumentBatches = new Map();
// Media can legitimately arrive before the Application Number. Keep a short-lived
// per-customer/group holding queue so the document is not lost while we wait for
// the application that identifies its Office and serial.
const preApplicationMediaBatches = new Map();
const officeMatchedMedia = new Set();
const officeMediaQueues = new Map();
const officeCertificateDeliveryCounts = new Map();
const officeTargetDeliveryCounts = new Map();
const TARGET_DELIVERY_SERIAL_FILE = path.join(__dirname, 'office-target-delivery-serials.json');
function loadTargetDeliverySerials() {
    const candidates = [TARGET_DELIVERY_SERIAL_FILE, TARGET_DELIVERY_SERIAL_FILE + ".bak"];
    let parsed = null;
    let loadedFrom = "";
    for (const candidate of candidates) {
        try {
            if (!fs.existsSync(candidate)) continue;
            parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
            loadedFrom = candidate;
            break;
        } catch (e) {
            if (candidate === TARGET_DELIVERY_SERIAL_FILE) console.log("⚠️ Target delivery serial primary file invalid; trying backup:", e.message);
        }
    }
    if (!parsed) {
        if (fs.existsSync(TARGET_DELIVERY_SERIAL_FILE) || fs.existsSync(TARGET_DELIVERY_SERIAL_FILE + ".bak")) console.log("⚠️ No valid target delivery serial file or backup; keeping in-memory counters unchanged");
        return;
    }
    const counts = parsed?.counts && typeof parsed.counts === "object" ? parsed.counts : (parsed && typeof parsed === "object" ? parsed : {});
    for (const [k, v] of Object.entries(counts)) {
        const key = String(k || "").trim(); const num = Number(v || 0);
        if (key && Number.isFinite(num) && num > 0) officeTargetDeliveryCounts.set(key, Math.max(Number(officeTargetDeliveryCounts.get(key) || 0), Math.floor(num)));
    }
    if (loadedFrom !== TARGET_DELIVERY_SERIAL_FILE) console.log("✅ Target delivery serials recovered from backup file");
}
function saveTargetDeliverySerials() {
    try {
        // State is merged before incrementing; never reload after calculating the next number.
        const counts = Object.fromEntries(officeTargetDeliveryCounts.entries());
        if (Object.keys(counts).length === 0 && fs.existsSync(TARGET_DELIVERY_SERIAL_FILE)) {
            const prev = JSON.parse(fs.readFileSync(TARGET_DELIVERY_SERIAL_FILE, "utf8"));
            const prevCounts = prev?.counts && typeof prev.counts === "object" ? prev.counts : prev;
            if (prevCounts && Object.keys(prevCounts).length > 0) {
                console.log("⚠️ Refusing to overwrite non-empty target delivery serials with empty object");
                return;
            }
        }
        const tmp = TARGET_DELIVERY_SERIAL_FILE + "." + process.pid + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify({ counts }, null, 2), "utf8");
        if (fs.existsSync(TARGET_DELIVERY_SERIAL_FILE)) {
            try { JSON.parse(fs.readFileSync(TARGET_DELIVERY_SERIAL_FILE, "utf8")); fs.copyFileSync(TARGET_DELIVERY_SERIAL_FILE, TARGET_DELIVERY_SERIAL_FILE + ".bak"); } catch (_) {}
        }
        fs.renameSync(tmp, TARGET_DELIVERY_SERIAL_FILE);
    } catch (e) { console.log("⚠️ Target delivery serial save failed:", e.message); }
}
loadTargetDeliverySerials();
const officeMatchApplications = new Map();
const jsonAddressSelections = new Map();
const orderSystem = new OrderSystem(config, client);
const sixDigitCodeMonitor = new SixDigitCodeMonitor(config, client);
const identityCounts = new IdentityCounts(config.IDENTITY_COUNT_DB_FILE || 'identity_counts.json');
const { startAdminServer } = require('./admin_server');
const deliveryAccounting = require('./delivery_accounting');
const v5FormatRulesBridge = require('./v5_format_local_rules_bridge');
if (process.env.BOT_TEST_MODE !== '1') {
    startAdminServer(config, { orderSystem, identityCounts, dobMatching: {
        list: () => {
            const targetCounts = new Map();
            const matchedRows = [...officeMatchApplications.values()].map(x => {
                const list = Array.isArray(x.deliveredBrns) ? x.deliveredBrns : [];
                const latestBrnObj = list.length ? list[list.length - 1] : null;
                const latestBrn = typeof latestBrnObj === 'string' ? latestBrnObj : (latestBrnObj?.brn || '');
                const custKey = String(x.customerChatId || x.customerId || '').trim();
                const seq = list.length ? (targetCounts.set(custKey, (targetCounts.get(custKey) || 0) + 1), targetCounts.get(custKey)) : 0;
                const nameBn = latestBrnObj?.nameBn || x.nameBn || '';
                const nameEn = latestBrnObj?.nameEn || x.nameEn || '';
                const dobVal = x.birthDate || latestBrnObj?.dob || '';
                const plainText = [
                    nameBn ? 'নাম (বাংলা): ' + nameBn : '',
                    nameEn ? 'Name (EN): ' + nameEn : '',
                    latestBrn ? 'BRN: ' + latestBrn : '',
                    dobVal ? 'DOB: ' + dobVal : '',
                    seq ? 'সিরিয়াল: ' + seq : ''
                ].filter(Boolean).join('\n');
                return {
                    ...x,
                    brn: latestBrn,
                    serial: seq || '',
                    plainText,
                    matchStatus: list.length ? 'Delivered' : 'Matched'
                };
            });
            const unmatchedRows = deliveryAccounting.listPending().map(x => ({
                ...x,
                brn: x.brn || '',
                serial: '',
                plainText: [
                    x.dob ? 'DOB: ' + x.dob : '',
                    x.reason ? 'কারণ: ' + x.reason : ''
                ].filter(Boolean).join('\n'),
                matchStatus: 'Unmatched',
                reason: x.reason || 'DOB match পাওয়া যায়নি'
            }));
            return [...matchedRows, ...unmatchedRows];
        },
        clear: () => {
            const file = officeMatchDbPath();
            const tmp = `${file}.${process.pid}.clear.tmp`;
            fs.mkdirSync(path.dirname(file), {recursive:true});
            fs.writeFileSync(tmp, '[]', 'utf8');
            fs.renameSync(tmp, file);
            const backup = `${file}.bak`;
            const backupTmp = `${backup}.${process.pid}.clear.tmp`;
            fs.writeFileSync(backupTmp, '[]', 'utf8');
            fs.renameSync(backupTmp, backup);
            const deletedMappings = officeMatchApplications.size;
            officeMatchApplications.clear();
            const deletedUnmatched = deliveryAccounting.clearPending();
            return deletedMappings + deletedUnmatched;
        }
    } });
}


// ============================================================
// BAILEYS MESSAGE ID COMPATIBILITY
// ============================================================

function ensureSerializedMessageId(message) {
    return message?.id?._serialized || null;
}

// ============================================================
// HELPERS
// ============================================================


function documentTypeAllowed(message) {
    const type = String(message?.type || '').toLowerCase();
    const mime = String(message?.mimetype || '').toLowerCase();

    if (type === 'image' || type === 'document') return true;
    if (mime.startsWith('image/') || mime.startsWith('application/') || mime.startsWith('text/')) return true;
    return false;
}

function documentIdentity(message) {
    const id = ensureSerializedMessageId(message);
    if (id) return `msg:${id}`;
    const rawId = message?.id?.id || message?.id?.$1 || null;
    if (rawId) return `msg:${String(rawId)}`;
    return null;
}

function applicationBatchKey(app) {
    // Batch identity is owner + source/group + Application Number + assigned Office.
    // DOB/name are never identity keys; different Application Numbers never merge.
    return `${app.customerId || app.sender || ''}::${app.groupId || app.source || ''}::${app.applicationNumber || ''}::${app.officeId || app.officeCode || app.target || ''}`;
}

function resolveOfficeTarget(officeObj) {
    if (!officeObj) return '';
    // The configured office phone number is the primary delivery target.
    // Use a mapped WhatsApp group only when no personal office number exists.
    const officeNumber = String(officeObj.number || '').trim();
    if (officeNumber) return officeNumber;
    const groupTarget = (officeObj.whatsappIds || []).find(id => /@g\.us$/i.test(String(id || '').trim()));
    return String(groupTarget || '').trim();
}
function ensureApplicationOfficeForDocuments(app, message) {
    if (!app) return app;
    // Preserve an explicit Office already parsed from the Application.
    // If persistence lost target/officeId, rebuild routing from the stored office name
    // before falling back to the source mapping. Never let a source default override
    // an explicit Application Office (e.g. Zon-10 on a source mapped to Zon-03).
    if ((!app.target || !app.officeId) && app.officeName) {
        const parsed = findOffice(String(app.officeName), { allowShort: true });
        if (parsed) {
            app.officeName = parsed.name;
            app.target = resolveOfficeTarget(parsed);
            app.officeId = parsed.id;
        }
    }
    if ((!app.target || !app.officeId || !app.officeName) && message) {
        const explicit = findOffice(String(message.body || ''), { allowShort: true });
        if (explicit) {
            app.officeName = explicit.name;
            app.target = resolveOfficeTarget(explicit);
            app.officeId = explicit.id;
        }
    }
    return app;
}

function applicationDocumentWindowOpen(app) {
    if (!app) return false;
    const deadline = Number(app.documentDeadlineAt || 0);
    if (!deadline) return true;
    if (Date.now() <= deadline) return true;
    app.status = 'document_window_expired';
    app.sessionActive = false;
    clearApplicationBatch(app);
    return false;
}

function isApplicationAcceptedForDocuments(app, message = null) {
    if (!app) return false;

    // IMPORTANT:
    // Document intake must NOT depend on Name, DOB, Father, Mother, or the
    // customer-facing acknowledgement. Those fields may be missing and can be
    // recovered from the document itself. Once Application Number + Office are
    // known, the Application owns incoming documents.
    //
    // This also fixes the race where an Application arrives first and the next
    // media message arrives before the acknowledgement is sent.
    ensureApplicationOfficeForDocuments(app, message);

    if (!app.applicationNumber) return false;
    if (!app.target || !app.officeName) return false;
    if (!applicationDocumentWindowOpen(app)) return false;

    // A deliberately ambiguous multi-application state must still wait for a
    // deterministic application selection/match.
    if (String(app.status || '') === 'ambiguous_documents') return false;

    return true;
}

function getApplicationBatch(app) {
    const key = applicationBatchKey(app);
    let batch = applicationDocumentBatches.get(key);
    if (!batch) {
        batch = {
            key,
            applicationNumber: app.applicationNumber,
            items: [],
            startedAt: Date.now(),
            processing: false,
            lastQueuedAt: 0
        };
        applicationDocumentBatches.set(key, batch);
    }
    return batch;
}

function clearApplicationBatch(app) {
    applicationDocumentBatches.delete(applicationBatchKey(app));
}

function preApplicationMediaKey(message) {
    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    if (!cid) return '';
    return `${cid}::${gid}`;
}

function holdPreApplicationDocument(message) {
    if (!message?.hasMedia || !documentTypeAllowed(message)) return false;

    const key = preApplicationMediaKey(message);
    if (!key) return false;

    const maxDocuments = config.MAX_DOCUMENTS || 6;
    let batch = preApplicationMediaBatches.get(key);

    if (!batch) {
        batch = {
            key,
            items: [],
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        preApplicationMediaBatches.set(key, batch);
    }

    const identity = documentIdentity(message);
    const rawMediaKey =
        message?.mediaKey ||
        (message?._data && (message._data.mediaKey || message._data.mediaKeyBase64)) ||
        null;
    const mediaKey = identity || (rawMediaKey ? `media:${String(rawMediaKey)}` : null);

    if (identity && batch.items.some(item => item.identity === identity)) {
        console.log(`⏭️ PRE-APPLICATION DUPLICATE DOCUMENT IGNORED → ${identity}`);
        return true;
    }

    if (batch.items.length >= maxDocuments) {
        console.log(
            `⛔ PRE-APPLICATION DOCUMENT HOLD LIMIT REACHED → ${maxDocuments}`
        );
        return true;
    }

    batch.items.push({
        message,
        identity,
        mediaKey,
        queuedAt: Date.now()
    });
    batch.updatedAt = Date.now();

    console.log(
        `📥 DOCUMENT HELD BEFORE APPLICATION → ${key} → ` +
        `${batch.items.length}/${maxDocuments}`
    );

    return true;
}

function takePreApplicationDocuments(message) {
    const key = preApplicationMediaKey(message);
    if (!key) return [];

    const batch = preApplicationMediaBatches.get(key);
    if (!batch) return [];

    const maxAge =
        (config.PENDING_MINUTES || 60) * 60 * 1000;

    if (Date.now() - Number(batch.updatedAt || batch.createdAt || 0) > maxAge) {
        preApplicationMediaBatches.delete(key);
        console.log(`⏳ PRE-APPLICATION DOCUMENT HOLD EXPIRED → ${key}`);
        return [];
    }

    preApplicationMediaBatches.delete(key);
    return Array.isArray(batch.items) ? batch.items : [];
}

// A file which arrived before an Application Number has no safe owner.  It is
// deliberately never attached to a later application.  Keep this explicit
// helper so every new application/session boundary can discard that stale
// context instead of accidentally reviving it.
function discardPreApplicationDocuments(message, reason = 'unbound') {
    const key = preApplicationMediaKey(message);
    if (!key) return;
    if (preApplicationMediaBatches.delete(key)) {
        console.log(`ðŸ—‘ï¸ PRE-APPLICATION DOCUMENTS DISCARDED (${reason}) → ${key}`);
    }
}


function takePreApplicationDocumentsForApplication(app, message) {
    if (!app || !message) return [];

    const exactKey = preApplicationMediaKey(message);
    const exact = exactKey ? preApplicationMediaBatches.get(exactKey) : null;
    if (exact) {
        preApplicationMediaBatches.delete(exactKey);
        return Array.isArray(exact.items) ? exact.items : [];
    }

    // Group messages and Application messages can legitimately arrive through
    // different WhatsApp chats/IDs. If the group is explicitly mapped to the
    // same Office, use the pending group documents. With one pending batch this
    // is deterministic. With multiple batches, leave them pending so they can
    // be resolved by document data rather than guessing.
    const candidates = [];
    for (const [key, batch] of preApplicationMediaBatches.entries()) {
        if (!batch || !Array.isArray(batch.items) || !batch.items.length) continue;
        const groupId = String(key).split('::')[1] || '';
        if (!groupId) continue;

        const mapped = autoOfficeRoutingForSource(groupId);
        if (!mapped?.defaultOfficeId) continue;
        if (String(mapped.defaultOfficeId) !== String(app.officeId || '')) continue;

        const maxAge = (config.PENDING_MINUTES || 60) * 60 * 1000;
        if (Date.now() - Number(batch.updatedAt || batch.createdAt || 0) > maxAge) {
            preApplicationMediaBatches.delete(key);
            continue;
        }
        candidates.push({ key, batch });
    }

    if (candidates.length !== 1) {
        if (candidates.length > 1) {
            console.log(`⚠️ PRE-APPLICATION GROUP DOCUMENTS AMBIGUOUS → ${candidates.length} batches`);
        }
        return [];
    }

    const chosen = candidates[0];
    preApplicationMediaBatches.delete(chosen.key);
    console.log(`🔗 PRE-APPLICATION GROUP DOCUMENTS MATCHED BY OFFICE → ${chosen.key} → ${app.applicationNumber}`);
    return chosen.batch.items;
}

async function attachPreApplicationDocuments(app, message) {
    if (!app || !message) return 0;
    const items = takePreApplicationDocumentsForApplication(app, message);
    if (!items.length) return 0;
    const batch = getApplicationBatch(app);
    const existingIds = new Set(batch.items.map(x => String(x?.identity || '')).filter(Boolean));
    let attached = 0;
    for (const item of items) {
        if (!item?.message || batch.items.length >= (config.MAX_DOCUMENTS || 6)) continue;
        const identity = item.identity ? String(item.identity) : documentIdentity(item.message);
        if (identity && existingIds.has(identity)) continue;
        batch.items.push({ message: item.message, identity, mediaKey: item.mediaKey || null, queuedAt: Number(item.queuedAt || Date.now()) });
        if (identity) existingIds.add(identity);
        attached++;
    }
    if (attached) {
        batch.lastQueuedAt = Date.now();
        batch.completed = false;
        console.log('🔗 PRE-APPLICATION DOCUMENTS ATTACHED BY TIMELINE → ' + app.applicationNumber + ' → ' + attached);
    }
    return attached;
}

function queueApplicationDocument(app, message) {
    const batch = getApplicationBatch(app);
    ensureSerializedMessageId(message);
    const identity = documentIdentity(message);
    const rawMediaKey =
        message?.mediaKey ||
        (message?._data && (message._data.mediaKey || message._data.mediaKeyBase64)) ||
        null;
    const mediaKey = rawMediaKey ? String(rawMediaKey) : null;

    if (Number(app.documentCount || 0) + batch.items.length >= (config.MAX_DOCUMENTS || 6)) {
        console.log(`⛔ DOCUMENT LIMIT REACHED → ${app.applicationNumber}`);
        return false;
    }
    if (identity && batch.items.some(x => x.identity === identity)) {
        console.log(`⏭️ DUPLICATE APPLICATION DOCUMENT IGNORED → ${identity}`);
        return false;
    }
    batch.items.push({
        message,
        identity,
        mediaKey: mediaKey ? String(mediaKey) : null,
        queuedAt: Date.now()
    });
    batch.lastQueuedAt = Date.now();
    batch.completed = false;
    console.log('📥 APPLICATION DOCUMENT QUEUED → ' + app.applicationNumber + ' → ' + batch.items.length);
    return true;
}

// These Offices receive the Application information, but must never receive
// customer Documents. Match the canonical Office ID/name only, not arbitrary
// text elsewhere in the Application (which could contain dates or other numbers).
function isOfficeDocumentForwardingDisabled(app) {
    if (!app) return false;
    const id = normalizeText(app.officeId || app.officeCode || '');
    const name = normalizeText(app.officeName || app.zone || '');
    if (/(?:^|[^a-z0-9])zon[_ -]?0?7(?:$|[^a-z0-9])/.test(id)) return true;
    if (/(?:^|[^a-z0-9])zon[_ -]?0?1(?:$|[^a-z0-9])/.test(id)) return true;
    if (/(?:^|[^a-z0-9])zon[_ -]?0?8(?:$|[^a-z0-9])/.test(id)) return true;
    const label = `${id} ${name}`;
    // Supports English Zone/Zon and Bangla জোন/অঞ্চল/জন/জুন labels,
    // including forms such as "জুন/১", "জুন-০১", "Zone 07", and "অঞ্চল ৮ / জুন ৮".
    return /(?:^|[^\p{L}\p{N}])(?:zone?|জোন|অঞ্চল|জন|জুন)\s*[-/ ]?\s*0?1(?![\p{L}\p{N}])/iu.test(label) ||
           /(?:^|[^\p{L}\p{N}])(?:zone?|জোন|অঞ্চল|জন|জুন)\s*[-/ ]?\s*0?7(?![\p{L}\p{N}])/iu.test(label) ||
           /(?:^|[^\p{L}\p{N}])(?:zone?|জোন|অঞ্চল|জন|জুন)\s*[-/ ]?\s*0?8(?![\p{L}\p{N}])/iu.test(label);
}

function buildApplicationCollageCaption(app) {
    const name = String(app.nameBn || app.name || app.nameEn || '').trim();
    const dob = String(app.birthDate || app.dob || '').trim();
    const office = String(app.officeName || app.zone || app.officeId || '').trim();
    return ['Application: ' + String(app.applicationNumber || '').trim(), 'Name: ' + (name || '-'), 'DOB: ' + (dob || '-'), 'Office: ' + (office || '-')].join('\n');
}
async function processApplicationBatch(app) {
    const batch = applicationDocumentBatches.get(applicationBatchKey(app));
    if (!batch || !batch.items.length) return;
    const idleMs = Math.max(12000, Number(config.DOCUMENT_BATCH_WAIT_MS || 15000));
    while (batch.items.length && Date.now() - Number(batch.lastQueuedAt || batch.startedAt) < idleMs) await new Promise(resolve => setTimeout(resolve, Math.min(500, idleMs)));
    if (batch.processing || !batch.items.length) return;
    if (!isApplicationAcceptedForDocuments(app)) { console.log('DOCUMENT BLOCKED: APPLICATION NOT ACCEPTED: ' + (app?.applicationNumber || 'NONE')); return; }
    batch.processing = true;
    try {
        if (isOfficeDocumentForwardingDisabled(app)) {
            if (!app.officeSerial) { await ensureApplicationSerial(app); saveCanonicalApplication(batch.items[0]?.message || null, app); }
            if (!app.officeApplicationSent && !(await sendApplicationToOffice(app))) { console.log('DOCUMENT BLOCKED: TEXT-ONLY OFFICE HEADER FAILED: ' + app.applicationNumber); return; }
            const skipped = batch.items.length; batch.items.length = 0; batch.completed = true; app.documentForwardingDisabled = true; app.updatedAt = Date.now(); saveCanonicalApplication(null, app);
            console.log('OFFICE DOCUMENT FORWARDING DISABLED: ' + app.applicationNumber + ': skipped ' + skipped + ' document(s); Application text retained'); return;
        }
        if (!app.officeSerial) { app.officeSerial = nextOfficeSerial(app.officeId || app.target); app.officeSerialReservedAt = Date.now(); saveCanonicalApplication(batch.items[0]?.message || null, app); }
        const accepted = [];
        const failedItems = [];
        const seenHashes = new Set(Array.isArray(app.forwardedDocumentHashes) ? app.forwardedDocumentHashes : []);
        for (const item of batch.items) {
            if (!item?.message) continue;
            let media; let mediaHash;
            try { media = await downloadMediaWithRetry(item.message); mediaHash = crypto.createHash('sha256').update(Buffer.from(media.data, 'base64')).digest('hex'); }
            catch (error) { console.log('DOCUMENT DOWNLOAD FAILED: ' + app.applicationNumber + ': ' + error.message); failedItems.push(item); continue; }
            if (seenHashes.has(mediaHash)) { console.log('DUPLICATE DOCUMENT CONTENT IGNORED: ' + app.applicationNumber); continue; }
            seenHashes.add(mediaHash); accepted.push({ item, media, mediaHash });
        }
        if (!accepted.length) { batch.items = failedItems; if (!failedItems.length) { batch.completed = true; applicationDocumentBatches.delete(applicationBatchKey(app)); } return; }
        app.forwardedDocumentHashes = Array.isArray(app.forwardedDocumentHashes) ? app.forwardedDocumentHashes : [];
        for (const entry of accepted) {
            app.forwardedDocumentHashes.push(entry.mediaHash);
            const documentNo = Number(app.documentCount || 0) + 1;
            app.documentCount = documentNo;
            try {
                await sendMediaSafely(app.target, entry.media);
                console.log('APPLICATION DOCUMENT SENT TO OFFICE: ' + app.applicationNumber + ' (' + documentNo + '/' + accepted.length + ')');
            } catch (error) {
                console.log('APPLICATION DOCUMENT OFFICE SEND FAILED: ' + app.applicationNumber + ': ' + error.message);
                failedItems.push(entry.item);
                continue;
            }
            countMessageIdentity(entry.item.message, isGroupMessage(entry.item.message) ? 'GROUP' : 'PERSONAL', app.applicationNumber);
            identityCounts.increment('OFFICE', app.officeId || app.target, app.applicationNumber);
            try { caseStore.attachCustomerDocument(app, entry.media, documentNo); } catch (e) { console.log('Case document attach failed: ' + e.message); }
            await logDocumentToBotWhatsApp(entry.item.message, app, app.officeSerial, documentNo);
        }
        app.officeCollageSent = true;
        app.officeCollageSentAt = Date.now();
        console.log('OFFICE DOCUMENT ROUTE CONFIRMED: ' + app.applicationNumber + ' -> ' + app.target);
        app.status = app.documentCount >= (config.MAX_DOCUMENTS || 6) ? 'document_limit_reached' : 'submitted'; app.updatedAt = Date.now();
        saveCanonicalApplication(accepted[0]?.item?.message || null, app); batch.items = failedItems; if (!failedItems.length) { batch.completed = true; applicationDocumentBatches.delete(applicationBatchKey(app)); }
        console.log('APPLICATION DOCUMENT BATCH COMPLETE: ' + app.applicationNumber + ': ' + accepted.length + ' document(s) sent individually at original quality');
    } finally {
        batch.processing = false;
        if (batch.items.length && !batch.retryTimer) { batch.lastQueuedAt = Date.now(); batch.retryTimer = setTimeout(() => { batch.retryTimer = null; processApplicationBatch(app).catch(e => console.log('DOCUMENT QUEUE DRAIN RETRY: ' + app.applicationNumber + ': ' + e.message)); }, Math.max(5000, Number(config.DOCUMENT_QUEUE_RETRY_MS || 15000))); }
    }
}

// ============================================================
// BDRIS /make BOT FLOW
// ============================================================
// The bot talks to the existing BDRIS AutoFill server. It does NOT open
// eVerify itself. The server owns the eVerify session and CAPTCHA flow.
const BDRIS_AUTOFILL_URL = String(process.env.BDRIS_AUTOFILL_URL || 'http://localhost:3000').replace(/\/$/, '');
const BDRIS_ORIGINAL_URL = String(process.env.BDRIS_ORIGINAL_URL || 'http://localhost:3000').replace(/\/$/, '');

function makeServerUrl(session) {
    return session?.mode === 'original' ? BDRIS_ORIGINAL_URL : BDRIS_AUTOFILL_URL;
}
const makeSessions = new Map();
function assertMakeSessionActive(session) {
    if (session && (session.cancelled || makeSessions.get(session.key) !== session)) {
        const err = new Error('MAKE_SESSION_CANCELLED');
        err.code = 'MAKE_SESSION_CANCELLED';
        throw err;
    }
}
function cancelMakeSession(key) {
    const session = makeSessions.get(key);
    if (!session) return false;
    session.cancelled = true;
    session.cancelledAt = Date.now();
    try { session.abortController?.abort(); } catch (_) {}
    makeSessions.delete(key);
    return true;
}

const MAKE_GEMINI_SETTINGS_FILE = path.join(__dirname, 'make-gemini-settings.json');
function loadMakeGeminiSettings(){
    try { return JSON.parse(fs.readFileSync(MAKE_GEMINI_SETTINGS_FILE,'utf8')); } catch (_) { return {}; }
}
function saveMakeGeminiSettings(v){ fs.writeFileSync(MAKE_GEMINI_SETTINGS_FILE, JSON.stringify(v,null,2),'utf8'); }
function makeGeminiKey(){ return String(loadMakeGeminiSettings().apiKey || process.env.MAKE_GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim(); }
const MAKE_GEMINI_MODEL = 'gemini-2.5-flash-lite';
async function callMakeGemini(parts, prompt, task='make-json'){
    const result=await require('./ai_provider_gateway').generateJson({task,parts:parts||[],prompt,legacyGeminiKey:makeGeminiKey()});
    return result.value;
}

// One persistent Python worker per Node process; serial queue prevents parallel Paddle inference crashes.
let makePaddleWorker=null;
let makePaddleSequence=0;
let makePaddleQueue=Promise.resolve();
function startMakePaddleWorker(){
    if(makePaddleWorker)return makePaddleWorker;
    const {spawn}=require('child_process');
    const candidates=process.platform==='win32' ? [path.join(process.env.USERPROFILE||'', 'paddle-env','Scripts','python.exe'),path.join(__dirname,'paddle-env','Scripts','python.exe')] : [path.join(__dirname,'paddle-env','bin','python')];
    const python=String(process.env.MAKE_PYTHON||'').trim()||candidates.find(p=>fs.existsSync(p))||(process.platform==='win32'?'py':'python3');
    const args=python==='py'?['-3.11',path.join(__dirname,'make_paddle_ocr.py')]:[path.join(__dirname,'make_paddle_ocr.py')];
    const child=spawn(python,args,{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,FLAGS_use_mkldnn:'0',FLAGS_enable_mkldnn:'0',FLAGS_use_onednn:'0',FLAGS_enable_pir_api:'0',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK:'True'}});
    const worker={child,ready:false,pending:null,buffer:'',stderr:'',dead:false};
    makePaddleWorker=worker;
    const fail=(error)=>{worker.dead=true;if(makePaddleWorker===worker)makePaddleWorker=null;if(worker.pending){const p=worker.pending;worker.pending=null;clearTimeout(p.timer);p.reject(error);}};
    child.stderr.on('data',d=>{worker.stderr=(worker.stderr+d.toString()).slice(-3000);});
    child.stdout.on('data',d=>{
        worker.buffer+=d.toString();
        let idx;
        while((idx=worker.buffer.indexOf('\n'))>=0){
            const line=worker.buffer.slice(0,idx).trim();worker.buffer=worker.buffer.slice(idx+1);
            if(!line)continue;
            let msg;try{msg=JSON.parse(line);}catch(_){continue;}
            if(msg.ready){worker.ready=true;console.log('[MAKE PADDLE WORKER READY]');continue;}
            if(msg.fatal){fail(Error('PaddleOCR worker initialization: '+msg.fatal));continue;}
            if(worker.pending && msg.id===worker.pending.id){
                const p=worker.pending;worker.pending=null;clearTimeout(p.timer);
                msg.error?p.reject(Error(msg.error)):p.resolve(msg.lines||[]);
            }
        }
    });
    child.on('error',e=>fail(e));
    child.on('close',(code)=>fail(Error('PaddleOCR worker exited '+code+'; '+worker.stderr.slice(-1200))));
    return worker;
}
async function makePaddleRead(media,mode='identity'){
    const work=async()=>{
        let worker=startMakePaddleWorker();
        const readyStart=Date.now();
        while(!worker.ready && !worker.dead && Date.now()-readyStart<90000)await new Promise(r=>setTimeout(r,100));
        if(worker.dead||!worker.ready){try{worker.child.kill();}catch(_){};if(makePaddleWorker===worker)makePaddleWorker=null;throw Error('PaddleOCR model initialization failed or timed out: '+worker.stderr.slice(-900));}
        const id=++makePaddleSequence;
        return await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{if(worker.pending?.id===id){worker.pending=null;try{worker.child.kill();}catch(_){};if(makePaddleWorker===worker)makePaddleWorker=null;reject(Error('PaddleOCR inference timeout after 95s'));}},95000);
            worker.pending={id,resolve,reject,timer};
            worker.child.stdin.write(JSON.stringify({id,data:media.data,mode})+'\n',e=>{if(e&&worker.pending?.id===id){worker.pending=null;clearTimeout(timer);reject(e);}});
        });
    };
    const task=makePaddleQueue.then(work,work);
    const tracked=task.then(lines=>{if(mode==='identity')ocrUsage.recordLocal('success','identity');return lines;},error=>{if(mode==='identity')ocrUsage.recordLocal('failed','identity');throw error;});
    makePaddleQueue=tracked.catch(()=>{});
    return tracked;
}

function makePaddleIdentity(lines){
    const raw=(Array.isArray(lines)?lines:[]).map(x=>normalizeDigits(String(x||'').trim())).filter(Boolean);
    const text=raw.join('\n');
    const datePattern=/(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/g;
    const datesOf=line=>[...String(line).matchAll(datePattern)].map(m=>normalizeMakeDate(m[0])).filter(Boolean);
    const brnPattern=/(?:^|\D)(\d{17})(?!\d)/g;
    const brns=[...text.matchAll(brnPattern)].map(m=>m[1]);
    let brn='';
    // Prefer the 17-digit number beside the registration-number heading.
    for(let i=0;i<raw.length;i++){
        if(/birth\s*registration\s*(?:number|no\.?|#)|জন্ম\s*নিবন্ধন\s*(?:নম্বর|নং)/i.test(raw[i])){
            const nearby=raw.slice(i,Math.min(raw.length,i+3)).join(' ');
            const m=nearby.match(/(?:^|\D)(\d{17})(?!\d)/);
            if(m){brn=m[1];break;}
        }
    }
    if(!brn && new Set(brns).size===1) brn=brns[0];
    const birthLabel=/(?:date\s*of\s*birth|birth\s*date|জন্ম\s*তারিখ)/i;
    const nonBirthLabel=/(?:date\s*of\s*(?:registration|issuance|issue)|registration\s*date|issuance\s*date|নিবন্ধনের?\s*তারিখ|ইস্যুর?\s*তারিখ)/i;
    const birthCandidates=[];
    for(let i=0;i<raw.length;i++){
        if(!birthLabel.test(raw[i])) continue;
        const own=datesOf(raw[i]);
        if(own.length) {birthCandidates.push(...own);continue;}
        // OCR frequently emits the label and value as separate lines.
        for(let j=i+1;j<Math.min(raw.length,i+4);j++){
            if(birthLabel.test(raw[j]) || nonBirthLabel.test(raw[j])) break;
            const next=datesOf(raw[j]);
            if(next.length){birthCandidates.push(...next);break;}
        }
    }
    const birthUnique=[...new Set(birthCandidates)];
    const allDates=[...new Set(datesOf(text))];
    const birthYear=brn && /^(?:19|20)\d{2}/.test(brn)?brn.slice(0,4):'';
    const yearMatches=d=>!birthYear || d.slice(0,4)===birthYear;
    // An issue/registration date must never become DOB. The BRN year is a
    // validation constraint, not permission to choose an arbitrary date.
    const validated=birthUnique.filter(yearMatches);
    let dob=validated.length===1?validated[0]:'';
    if(!dob && birthUnique.length===0 && birthYear){
        const eligible=allDates.filter(yearMatches);
        if(eligible.length===1)dob=eligible[0];
    }
    if(!dob && birthUnique.length===0 && allDates.length===1 && !birthYear)dob=allDates[0];
    const ambiguous=!dob || validated.length>1;
    return {brn,dob,ambiguous,rawLineCount:raw.length};
}
async function makeGeminiReadImage(media,kind){
    const prompt=kind==='captcha'
      ? 'Read the arithmetic expression printed in this CAPTCHA. Return JSON only: {"expression":"12 + 3"}. Do not solve it. If unclear return an empty expression.'
      : 'Read this Bangladesh birth registration certificate image. Return JSON only: {"brn":"17 digits","dob":"DD/MM/YYYY"}. DOB must be Date of Birth, never Date of Issuance or Registration Date. BRN first four digits indicate birth year. If uncertain return empty fields. Never invent digits.';
    return callMakeGemini([{inline_data:{mime_type:media.mimetype||'image/jpeg',data:media.data}}],prompt,kind==='captcha'?'make-captcha':'make-json');
}
async function extractMakeIdentityFromMedia(message, session = null){
    assertMakeSessionActive(session);
    const media=await downloadMediaWithRetry(message);
    assertMakeSessionActive(session);
    // Gemini Vision is primary. Local PaddleOCR is the offline/CPU fallback.
    try {
        const ai=await makeGeminiReadImage(media,'identity');
        assertMakeSessionActive(session);
        const brn=String(ai?.brn||'').replace(/\D/g,'');
        const dob=normalizeMakeDate(String(ai?.dob||''));
        if(brn.length===17 && dob && dob.slice(0,4)===brn.slice(0,4)){
            console.log('[MAKE GEMINI OCR PRIMARY] verified BRN year and DOB');
            ocrUsage.recordExtraction('success','gemini','make-identity');
            return {brn,dob,method:'gemini-primary'};
        }
        throw Error('Gemini BRN/DOB validation failed');
    } catch(aiError) {
        if(aiError?.code==='MAKE_SESSION_CANCELLED')throw aiError;
        console.log('[MAKE GEMINI OCR PRIMARY FAILED]',aiError.message);
        try {
            assertMakeSessionActive(session);
            const lines=await makePaddleRead(media,'identity');
            assertMakeSessionActive(session);
            const identity=makePaddleIdentity(lines);
            console.log('[MAKE PADDLE LOCAL FALLBACK]',JSON.stringify(identity));
            if(identity.brn?.length===17 && identity.dob && !identity.ambiguous)
                { ocrUsage.recordExtraction('success','paddle','make-identity'); return {brn:identity.brn,dob:identity.dob,method:'paddle-local-fallback'}; }
            throw Error('Local PaddleOCR BRN/DOB validation failed');
        } catch(localError) {
            if(localError?.code==='MAKE_SESSION_CANCELLED')throw localError;
            ocrUsage.recordExtraction('failed','none','make-identity');
            throw new Error('Gemini Vision এবং Local PaddleOCR—দুই OCR-ই ব্যর্থ: '+localError.message+' | AI: '+aiError.message);
        }
    }
}

function classifyMakeAddressInput(text){
    const t=String(text||'').trim();
    if(!t) return 'EMPTY';
    // FULL_FORMAT must be detected from applicant/parent identity fields, not merely
    // from the presence of an address heading. This prevents a complete registration
    // format from ever falling through to the legacy two-line address parser.
    const identitySignals=[
      /(?:^|\n)\s*(?:নাম|Name)\s*[:ঃ-]/im,
      /(?:জন্ম\s*তারিখ|Date\s*Of\s*Birth)\s*[:ঃ-]/i,
      // V203: real customer formats commonly use only `পিতা:` / `মাতা:` headings.
      // The old matcher only accepted `পিতার নাম` / `মাতার নাম`, so those complete
      // formats were misclassified as ADDRESS_ONLY and the whole payload entered PDF address.
      /(?:^|\n)\s*(?:পিতা|পিতার\s*(?:তথ্য|নাম)|Father(?:'s)?(?:\s*Name)?)\s*[:ঃ-]?/im,
      /(?:^|\n)\s*(?:মাতা|মাতার\s*(?:তথ্য|নাম)|Mother(?:'s)?(?:\s*Name)?)\s*[:ঃ-]?/im,
      // DOB is also often supplied as a bare DD/MM/YYYY line without a label.
      /(?:^|\n)\s*(?:[0-3]?\d[\/.-][01]?\d[\/.-](?:19|20)\d{2}|(?:19|20)\d{2}[\/.-][01]?\d[\/.-][0-3]?\d)\s*(?:$|\n)/m,
      /(?:Birth\s*\(?17\)?\s*Number|জন্ম\s*সনদ\s*নং|NID\s*(?:No|Number))/i,
      /(?:লিঙ্গ|Gender|কত\s*তম\s*সন্তান)/i
    ];
    const addressSignals=[
      /(?:স্থায়ী|স্থায়ী)\s*ঠিকানা|Permanent\s+Address/i,
      /(?:গ্রাম|Village)\s*[:ঃ-]/i,
      /(?:ডাকঘর|Post(?:\s*Office)?)\s*[:ঃ-]/i,
      /(?:উপজেলা|থানা|P\.?S\.?)\s*[:ঃ-]/i,
      /(?:জেলা|Dist(?:rict)?)\s*[:ঃ-]/i
    ];
    const identityCount=identitySignals.filter(r=>r.test(t)).length;
    const addressCount=addressSignals.filter(r=>r.test(t)).length;
    if(identityCount>=2 || (identityCount>=1 && addressCount>=2)) return 'FULL_FORMAT';
    return 'ADDRESS_ONLY';
}
function looksLikeFullMakeFormat(text){ return classifyMakeAddressInput(text)==='FULL_FORMAT'; }
function extractVerifiedResultObject(rawPayload) {
    if (!rawPayload || typeof rawPayload !== 'object') return {};
    let cur = rawPayload;
    for (let depth = 0; depth < 4; depth++) {
        if (!cur || typeof cur !== 'object' || Array.isArray(cur)) break;
        const next = cur.data;
        if (next && typeof next === 'object' && !Array.isArray(next)) {
            const hasNextFields =
                Array.isArray(next.allFields) ||
                'nameBn' in next ||
                'nameEn' in next ||
                'fatherBn' in next ||
                'fatherEn' in next ||
                'motherBn' in next ||
                'motherEn' in next ||
                'registrationOffice' in next ||
                'brn' in next;
            if (hasNextFields || 'ok' in cur || 'verifiedScreenshot' in cur) {
                cur = next;
                continue;
            }
        }
        break;
    }
    return cur;
}

function hasRealBdrisOnlineData(d) {
    if (!d || typeof d !== 'object') return false;
    const rows = Array.isArray(d.allFields) ? d.allFields : [];
    const hasNonEmptyRow = rows.some(row => row && typeof row === 'object' && Object.values(row).some(v => String(v ?? '').trim()));
    const hasPersonOrOffice = Boolean(
        String(d.nameBn || '').trim() ||
        String(d.nameEn || '').trim() ||
        String(d.fatherBn || '').trim() ||
        String(d.fatherEn || '').trim() ||
        String(d.motherBn || '').trim() ||
        String(d.motherEn || '').trim() ||
        String(d.registrationOffice || '').trim() ||
        String(d.registerOfficeLocation || '').trim()
    );
    return hasNonEmptyRow || hasPersonOrOffice;
}

function attachVerifiedResultToSession(session, rawPayload, sourceTag) {
    const verifiedObj = extractVerifiedResultObject(rawPayload);
    const rowsCount = Array.isArray(verifiedObj?.allFields) ? verifiedObj.allFields.length : 0;
    if (session) {
        session.verifiedData = verifiedObj;
        session.data = verifiedObj;
        session.verifiedSource = sourceTag || 'submit-captcha';
    }
    console.log('[MAKE VERIFIED DATA ASSIGNED]', JSON.stringify({
        source: sourceTag || 'submit-captcha',
        hasObject: Boolean(verifiedObj && typeof verifiedObj === 'object'),
        hasRealOnlineData: hasRealBdrisOnlineData(verifiedObj),
        keys: Object.keys(verifiedObj || {}),
        rows: rowsCount,
        nameBn: Boolean(String(verifiedObj?.nameBn || '').trim()),
        nameEn: Boolean(String(verifiedObj?.nameEn || '').trim()),
        fatherBn: Boolean(String(verifiedObj?.fatherBn || '').trim()),
        motherBn: Boolean(String(verifiedObj?.motherBn || '').trim()),
        brn: String(verifiedObj?.brn || '').trim(),
        dob: String(verifiedObj?.dob || '').trim(),
        registrationOffice: String(verifiedObj?.registrationOffice || verifiedObj?.registerOfficeLocation || '').trim()
    }));
    return verifiedObj;
}

function validateMakeVerifiedData(data, session){
    const d = (data && typeof data === 'object') ? data : (session?.verifiedData || session?.data || {});
    if (hasRealBdrisOnlineData(d)) return { ok: true, missing: [] };
    return { ok: false, missing: ['Verified BDRIS online result'] };
}
function removeInvalidMakeWard(value){
    // Ward values are numeric in this workflow. A place name must never be guessed as a ward.
    const cleaned=String(value||'').replace(/((?:ওয়ার্ড|ওয়ার্ড|Ward)\s*(?:নং|No\.?)?\s*[-:ঃ]?\s*)([^,]+)/giu,(full,label,wardValue)=>/^[০-৯0-9]+$/.test(wardValue.trim())?full:'').replace(/\s*,\s*/g,', ').replace(/^,\s*|,\s*$/g,'').replace(/,{2,}/g,',').trim();
    const parts=cleaned.split(',').map(x=>x.trim()).filter(Boolean), unique=[];
    for(const part of parts){if(!unique.length||unique[unique.length-1].replace(/\s+/g,' ').toLowerCase()!==part.replace(/\s+/g,' ').toLowerCase())unique.push(part);}
    return unique.join(', ');
}
function makeAddressWithoutLabels(value){
    return normalizeMakeAddressValue(String(value||'')
      .replace(/(?:গ্রাম|Village)\s*[:ঃ-]\s*/giu,'')
      .replace(/(?:ডাকঘর|Post\s*Office|Postoffice)\s*[:ঃ-]\s*/giu,'')
      .replace(/(?:ইউনিয়ন\/পৌরসভা|ইউনিয়ন\/পৌরসভা|ইউনিয়ন|ইউনিয়ন|Union(?:\/Municipality)?)\s*[:ঃ-]\s*/giu,'')
      .replace(/(?:ওয়ার্ড\s*নং|ওয়ার্ড\s*নং|ওয়ার্ড|ওয়ার্ড|Ward(?:\s*No\.?)?)\s*[:ঃ-]\s*/giu,'')
      .replace(/(?:উপজেলা|থানা|Upazila|P\.?S\.?)\s*[:ঃ-]\s*/giu,'')
      .replace(/(?:জেলা|District|Dist\.?)\s*[:ঃ-]\s*/giu,'')
      .replace(/\s*,\s*/g,', ')
      .replace(/\s{2,}/g,' '));
}
function isolateMakeFullFormatAddressSource(text){
    const source=String(text||'').replace(/\r/g,'').trim();
    if(!source) return source;
    const lines=source.split('\n').map(x=>x.trim()).filter(Boolean);
    // V204: Never send applicant/parent identity lines to the address extractor when
    // a deterministic address boundary exists.  The previous full-format Gemini call
    // received the ENTIRE registration format; on some inputs it copied applicant,
    // father and mother names into Permanent Address even though classification was correct.
    const bnStart=lines.findIndex(x=>/^(?:স্থায়ী|স্থায়ী)?\s*ঠিকানা\s*[:ঃ-]?|^(?:গ্রাম|বাসা|বাড়ি|বাড়ি|মহল্লা|Village)\s*[:ঃ-]/i.test(x));
    if(bnStart<0) return source;
    return lines.slice(bnStart).join('\n');
}
function parseFullFormatAddressDeterministic(sourceText) {
    const raw = String(sourceText || '').trim();
    if (!raw) return [];
    const bnMatch = raw.match(/স্থায়ী\s*ঠিকানা\s*বাংলায়\s*[:ঃ]?\s*([^\n]+)/u);
    const enMatch = raw.match(/স্থায়ী\s*ঠিকানা\s*ইংরেজিতে\s*[:ঃ]?\s*([^\n]+)/u);
    let bn = bnMatch ? bnMatch[1].trim() : '';
    let en = enMatch ? enMatch[1].trim() : '';
    if (!bn && !en) return [];
    const toBnDigits = (v) => String(v || '').replace(/[0-9]/g, d => '০১২৩৪৫৬৭৮৯'[Number(d)]);
    const toEnDigits = (v) => String(v || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
    if (!bn && en) {
        const parts = en.split(',').map(x => x.trim()).filter(Boolean);
        bn = parts.map(p => {
            if (/^medura$/i.test(p)) return 'মেদুরা';
            if (/^pingna[-\s]*(\d+)$/i.test(p)) {
                const m = p.match(/^pingna[-\s]*(\d+)$/i);
                return 'পিংনা-' + toBnDigits(m[1]);
            }
            if (/^sarishabari$/i.test(p)) return 'সরিষাবাড়ী';
            if (/^jamalpur$/i.test(p)) return 'জামালপুর';
            return toBnDigits(p);
        }).join(', ');
    }
    if (!en && bn) {
        const parts = bn.split(',').map(x => x.trim()).filter(Boolean);
        en = parts.map(p => {
            if (/^মেদুরা$/i.test(p)) return 'Medura';
            if (/^পিংনা[-\s]*([০-৯0-9]+)$/i.test(p)) {
                const m = p.match(/^পিংনা[-\s]*([০-৯0-9]+)$/i);
                return 'Pingna-' + toEnDigits(m[1]);
            }
            if (/^সরিষাবাড়ী$/i.test(p)) return 'Sarishabari';
            if (/^জামালপুর$/i.test(p)) return 'Jamalpur';
            return toEnDigits(p);
        }).join(', ');
    }
    const districtPart = (en.split(',').pop() || bn.split(',').pop() || '').trim();
    return [{ addressBn: bn, addressEn: en, district: districtPart }];
}
async function extractMakeAddressesByGemini(text){
    // Gemini is the PRIMARY/ONLY full-format address extractor. Keep the schema very
    // small and accept harmless key-name variants so a valid Gemini answer is not
    // discarded just because it used addressBn/addressEn instead of bn/en.
    const originalSource=String(text||'').trim();
    // V205: Gemini must receive the COMPLETE full format. Do not pre-cut at গ্রাম/Village.
    // This lets Gemini use labels/structure to distinguish applicant, DOB, parents and address.
    const source=originalSource;
    console.log('[MAKE FULL FORMAT] GEMINI_FULL_SOURCE', JSON.stringify(source));
    const ai=await callMakeGemini([], `Extract ONLY addressBn, addressEn, and district as JSON from the registration format below.\nRules:\n- Exclude applicant name, father name, mother name, and DOB.\n- Return BOTH pure Bangla (addressBn) and pure English (addressEn) for the address components present (village/gram, post office, ward if explicit, union/pourashava/city corp, upazila/thana, district).\n- Do NOT invent missing fields or fake wards.\n- Output ONLY valid JSON: {"addresses":[{"addressBn":"","addressEn":"","district":""}]}\n\nSOURCE:\n${source}`);
    console.log('[MAKE FULL FORMAT] GEMINI_PARSED_ADDRESS', JSON.stringify(ai));
    let rows=[];
    if(Array.isArray(ai?.addresses)) rows=ai.addresses;
    else if(ai && typeof ai==='object' && (ai.addressBn||ai.addressEn||ai.bn||ai.en)) rows=[ai];
    const out=[];
    for(const x of rows){
      if(!x || typeof x!=='object') continue;
      let addressBn=normalizeMakeAddressValue(x.addressBn ?? x.bn ?? x.bangla ?? x.bengali ?? x.address_bn ?? '');
      let addressEn=normalizeMakeAddressValue(x.addressEn ?? x.en ?? x.english ?? x.address_en ?? '');
      // Reject a hallucinated textual ward (e.g. 'Ward - Joynagar'); keep the actual locality token.
      const cleanedBn=removeInvalidMakeWard(addressBn), cleanedEn=removeInvalidMakeWard(addressEn);
      if(cleanedBn!==addressBn || cleanedEn!==addressEn) console.log('[MAKE FULL FORMAT] INVALID_WARD_REMOVED',JSON.stringify({beforeBn:addressBn,beforeEn:addressEn,afterBn:cleanedBn,afterEn:cleanedEn}));
      addressBn=cleanedBn; addressEn=cleanedEn;
      const district=String(x.district ?? x.districtName ?? '').trim();
      const checked=validateMakeAddressPair(addressBn,addressEn);
      const identityLeak=/(?:পিতা|মাতা|Father|Mother|জন্ম\s*তারিখ|Date\s*of\s*Birth)/i.test(addressBn+' '+addressEn);
      if(identityLeak) checked.problems.push('address-এর মধ্যে identity/parent data ঢুকেছে');
      checked.ok=checked.problems.length===0;
      if(!checked.ok){
        console.log('[MAKE FULL FORMAT] ADDRESS_REJECT_REASON', checked.problems.join(' | '), JSON.stringify({addressBn,addressEn,district}));
        continue;
      }
      out.push({addressBn:checked.addressBn,addressEn:checked.addressEn,district});
    }
    console.log(`[MAKE FULL FORMAT] GEMINI_VALID_ADDRESSES=${out.length}`);
    return out.slice(0,2);
}
async function runCnnCaptcha(media){
    const {spawn}=require('child_process');
    const predictScript=path.join(__dirname,'captcha_ai','predict.py');
    if(!fs.existsSync(predictScript)) throw new Error('captcha_ai/predict.py not found');
    const candidates=process.platform==='win32'
        ? [path.join(__dirname,'captcha_ai','captcha-env','Scripts','python.exe'),path.join(process.env.USERPROFILE||'','paddle-env','Scripts','python.exe'),path.join(__dirname,'paddle-env','Scripts','python.exe')]
        : [path.join(__dirname,'paddle-env','bin','python')];
    const python=String(process.env.MAKE_PYTHON||'').trim()||candidates.find(x=>fs.existsSync(x))||(process.platform==='win32'?'py':'python3');
    const args=python==='py'?['-3.11',predictScript,'--stdin-b64']:[predictScript,'--stdin-b64'];
    return await new Promise((resolve,reject)=>{
        const child=spawn(python,args,{stdio:['pipe','pipe','pipe'],windowsHide:true});
        let stdout='',stderr='',done=false;
        const timer=setTimeout(()=>{if(done)return;done=true;try{child.kill();}catch(_){}reject(new Error('CNN captcha timeout after 20s'));},20000);
        child.stdout.on('data',d=>{stdout+=d.toString();});
        child.stderr.on('data',d=>{stderr=(stderr+d.toString()).slice(-1500);});
        child.on('error',err=>{if(done)return;done=true;clearTimeout(timer);reject(err);});
        child.on('close',code=>{
            if(done)return;done=true;clearTimeout(timer);
            if(code!==0) return reject(new Error('CNN exited '+code+'; '+stderr.slice(-600)));
            const lines=stdout.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
            const lastLine=lines[lines.length-1]||'';
            try{
                const parsed=JSON.parse(lastLine);
                const expr=String(parsed?.expression||'').trim();
                const ans=String(parsed?.answer||'').trim();
                if(/^(\d{1,2})\s*([+\-])\s*(\d{1,2})$/.test(expr)) return resolve(expr);
                if(/^\d+$/.test(ans)) return resolve(ans);
                reject(new Error('CNN unaccepted output: '+lastLine));
            }catch(_){
                const m=stdout.match(/EXPRESSION=([^\s]+)|(\d{1,2}\s*[+\-]\s*\d{1,2})/);
                const expr=String(m?.[1]||m?.[2]||'').trim();
                if(expr) return resolve(expr);
                reject(new Error('CNN invalid output: '+stdout.slice(-300)));
            }
        });
        try{child.stdin.write(JSON.stringify({data:media.data})+'\n');child.stdin.end();}catch(e){if(!done){done=true;clearTimeout(timer);reject(e);}}
    });
}

const ROOT_DIR = __dirname;
async function runPaddleOcrOnImage(base64Data){
    const rawB64 = String(base64Data || '').includes(',')
        ? String(base64Data || '').split(',', 1)[1]
        : String(base64Data || '');
    const labHost = ['127.0.0.1', String(process.env.PORT || 3000)].join(':');
    const displayEndpoint = 'http://' + labHost + '/api/lab-display-ocr';
    const paddleEndpoint = 'http://' + labHost + '/api/paddle-ocr';

    if (typeof fetch === 'function') {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 22000);
            try {
                const res = await fetch(displayEndpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        imageBase64: rawB64,
                        blueDom: 24,
                        greenSup: 10,
                        dilateRadius: 1,
                        minArea: 12
                    }),
                    signal: controller.signal
                });
                const json = await res.json();
                if (res.ok && json && json.ok) {
                    const exprFromDisplay = String(json.expr || '').trim();
                    if (exprFromDisplay && !json.rescued) return exprFromDisplay;
                    const rawFromDisplay = String(json.rawText || (Array.isArray(json.lines) ? json.lines.join(' ') : '') || '').trim();
                    if (rawFromDisplay) return rawFromDisplay;
                }
            } finally {
                clearTimeout(timer);
            }
        } catch (displayErr) {
            console.log('[MAKE CAPTCHA LAB_DISPLAY_FALLBACK]', displayErr?.message || displayErr);
        }

        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15000);
            try {
                const res = await fetch(paddleEndpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        imageBase64: rawB64,
                        blueDom: 24,
                        greenSup: 10,
                        dilateRadius: 1,
                        minArea: 12
                    }),
                    signal: controller.signal
                });
                const json = await res.json();
                if (res.ok && json && json.ok) {
                    const exprFromLab = String(json.expr || '').trim();
                    if (exprFromLab && !json.rescued) return exprFromLab;
                    const rawFromLab = String(json.rawText || (Array.isArray(json.lines) ? json.lines.join(' ') : '') || '').trim();
                    if (rawFromLab) return rawFromLab;
                }
            } finally {
                clearTimeout(timer);
            }
        } catch (labHttpErr) {
            console.log('[MAKE CAPTCHA LAB_SERVER_FALLBACK]', labHttpErr?.message || labHttpErr);
        }
    }

    const lines = await makePaddleRead({ data: rawB64 }, 'captcha');
    return Array.isArray(lines) ? lines.join(' ') : String(lines || '');
}
function sanitizeCaptchaRawString(raw){
    return normalizeDigits(String(raw || ''))
        .replace(/[−–—]/g, '-')
        .replace(/=\s*\??|\?+\s*=*|=+/g, ' ')
        .replace(/^\.+\s*(?=\d)/, '')
        .replace(/(\d{1,3}\s*[+\-]\s*\d{1,3})\s*-\s*\d{1,3}\b/g, '$1')
        .replace(/(\d)[a-zA-Z]+(\s*[+\-])/g, '$1$2')
        .replace(/([+\-]\s*\d)[a-zA-Z]+/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildCaptchaCandidate(a, b, op, sourceTag, rescued = false){
    const na = Number(a), nb = Number(b);
    if(!Number.isFinite(na) || !Number.isFinite(nb)) return null;
    if(na < 0 || nb < 0 || na > 99 || nb > 99) return null;
    const normExpr = na + ' ' + op + ' ' + nb;
    const ans = op === '+' ? na + nb : na - nb;
    return {
        a: na,
        b: nb,
        op,
        expr: normExpr,
        ans,
        rescued,
        sourceTag,
        match: [normExpr, String(na), op, String(nb)]
    };
}

function normalizeCaptchaExpr(raw, sourceTag = 'local'){
    const cleaned = sanitizeCaptchaRawString(raw);
    const m = cleaned.match(/(\d{1,3})\s*([+\-])\s*(\d{1,3})/);
    if(m){
        return buildCaptchaCandidate(m[1], m[3], m[2], sourceTag, false);
    }
    const nums = [...cleaned.matchAll(/\b(\d{1,2})\b/g)].map(x => Number(x[1]));
    if(nums.length === 2){
        return buildCaptchaCandidate(nums[0], nums[1], '+', sourceTag, true);
    }
    return null;
}

function isSuspiciousCaptchaResult(item){
    if(!item) return true;
    if(item.ans < 0) return true;
    if(item.a > 99 || item.b > 99) return true;
    return false;
}

let _geminiQuotaCooldownUntil = 0;

async function tryAutoSolveMakeCaptcha(session, captchaDataUrl){
    try{
      assertMakeSessionActive(session);
      const m=String(captchaDataUrl||'').match(/^data:([^;,]+)?;base64,(.+)$/s); if(!m)return null;
      const media={mimetype:m[1]||'image/png',data:m[2],filename:'captcha.png'};
      let paddleItem=null;
      if(typeof runPaddleOcrOnImage === 'function'){
        for(let attempt=1; attempt<=2; attempt++){
          try{
            const paddleStarted=Date.now();
            const paddleRes=await runPaddleOcrOnImage(media.data);
            const candidate=normalizeCaptchaExpr(paddleRes, 'paddle');
            const validCandidate=candidate && !isSuspiciousCaptchaResult(candidate) && !candidate.rescued;
            console.log('[MAKE CAPTCHA PADDLE]',JSON.stringify({
              attempt,
              source: 'captcha_ocr_lab_pipeline',
              expression: candidate?.expr || sanitizeCaptchaRawString(paddleRes).slice(0,100),
              accepted: validCandidate ? candidate.expr : null,
              rescued: Boolean(candidate?.rescued),
              ms: Date.now()-paddleStarted
            }));
            if(validCandidate){ paddleItem=candidate; break; }
          }catch(paddleError){ console.log('[MAKE CAPTCHA PADDLE FAILED]',JSON.stringify({ attempt, error:paddleError.message })); }
        }
      }
      assertMakeSessionActive(session);
      if(!paddleItem){ console.log('[MAKE CAPTCHA] PaddleOCR failed after retry; skipping Gemini fallback'); return null; }
      const mm=paddleItem.match;
      const captcha=String(paddleItem.ans);
      console.log(`[MAKE CAPTCHA AUTO] ${mm[1]} ${mm[2]} ${mm[3]} = ${captcha} (via ${paddleItem.sourceTag})`);
      console.log('[MAKE CAPTCHA AUTO] AUTO_VERIFY_START session='+String(session.serverSessionId||'').slice(0,8));
      if(session._makeCaptchaSubmitPending) {console.warn('[MAKE CAPTCHA AUTO] DUPLICATE_SUBMIT_BLOCKED'); return {__autoCaptchaFailed:true,category:'SUBMIT_IN_PROGRESS',error:'CAPTCHA submission already in progress'};}
      session._makeCaptchaSubmitPending=true;
      let verified;
      try { verified = await makeApi('/api/submit-captcha',{sessionId:session.serverSessionId,captcha,captureVerified:session.mode==='verified'},session); } finally {session._makeCaptchaSubmitPending=false;}
      assertMakeSessionActive(session);
      return { data: verified, verifiedScreenshot: String(verified?.verifiedScreenshot || '').trim(), expression: paddleItem.expr, answer: paddleItem.ans, source: paddleItem.sourceTag };
    }catch(err){
      console.log("[MAKE CAPTCHA AUTO ERR]", err?.message || err);
      const code=String(err?.code||'');
      if(code==='BDRIS_NO_RECORD'||code==='BDRIS_SEARCH_ROUTE_404'||code==='BDRIS_UPSTREAM_ERROR'||code==='SESSION_NOT_FOUND_OR_EXPIRED') return {__autoCaptchaFailed:true,category:code==='BDRIS_NO_RECORD'?'NO_RECORD':code==='SESSION_NOT_FOUND_OR_EXPIRED'?'SESSION_EXPIRED':'BDRIS_SERVER_ERROR',error:String(err?.serverMessage||err?.message||'BDRIS verification failed')};
      if(code==='BDRIS_CAPTCHA_INVALID') return {__autoCaptchaFailed:true,category:'CAPTCHA_INVALID',error:String(err?.serverMessage||err?.message||'BDRIS CAPTCHA invalid')};
      return null;
    }
}
const makeBotReplyBodies = new Map();
function rememberMakeBotReply(text){ const body=cleanText(String(text||"")); if(!body) return; makeBotReplyBodies.set(body, Date.now()); }
async function makeReply(message,text){
    rememberMakeBotReply(text);
    return message.reply(text);
}
function isRecentMakeBotReply(message){
    if(!message?.fromMe)return false;
    const body=cleanText(message.body||''); const t=makeBotReplyBodies.get(body)||0;
    return !!t && Date.now()-t<30000;
}


function normalizeMakeJid(jid) {
    const raw = String(jid || '').trim();
    if (!raw) return '';
    if (raw.endsWith('@c.us')) return raw.slice(0, -5) + '@s.whatsapp.net';
    return raw;
}

function makeKey(message) {
    return normalizeMakeJid(
        message?.from ||
        message?.author ||
        message?.senderId ||
        message?.customerId ||
        message?.id?.remote ||
        ''
    );
}

function isUnloadedQuotePlaceholderText(text) {
    const t = String(text || '').trim().toLowerCase();
    if (!t) return true;
    return (
        t.includes("this message couldn't load") ||
        t.includes('this message could not load') ||
        t.includes('open the message on your phone to view it') ||
        t.includes('waiting for this message')
    );
}

function unwrapRawBaileysMessage(msgObj) {
    let cur = (msgObj && typeof msgObj === 'object' && msgObj.message && typeof msgObj.message === 'object')
        ? msgObj.message
        : (msgObj || {});
    for (let depth = 0; depth < 8; depth++) {
        if (!cur || typeof cur !== 'object') break;
        const editedInner =
            cur.editedMessage?.message?.protocolMessage?.editedMessage ||
            cur.editedMessage?.message ||
            cur.protocolMessage?.editedMessage ||
            null;
        const next =
            cur.ephemeralMessage?.message ||
            cur.viewOnceMessage?.message ||
            cur.viewOnceMessageV2?.message ||
            cur.viewOnceMessageV2Extension?.message ||
            cur.documentWithCaptionMessage?.message ||
            cur.deviceSentMessage?.message ||
            editedInner ||
            null;
        if (!next || typeof next !== 'object') break;
        cur = next;
    }
    return cur || {};
}

function extractRawContextAndQuoted(rawMsg) {
    const root = unwrapRawBaileysMessage(rawMsg);
    const candidates = [
        root?.extendedTextMessage?.contextInfo,
        root?.imageMessage?.contextInfo,
        root?.videoMessage?.contextInfo,
        root?.documentMessage?.contextInfo,
        root?.audioMessage?.contextInfo,
        root?.stickerMessage?.contextInfo,
        root?.buttonsResponseMessage?.contextInfo,
        root?.listResponseMessage?.contextInfo,
        root?.templateButtonReplyMessage?.contextInfo,
        root?.interactiveResponseMessage?.contextInfo,
        root?.messageContextInfo,
        root?.contextInfo
    ];
    for (const c of candidates) {
        if (c && typeof c === 'object' && (c.quotedMessage || c.stanzaId || c.participant)) {
            const quoted = c.quotedMessage ? unwrapRawBaileysMessage({ message: c.quotedMessage }) : null;
            return { contextInfo: c, quotedMessage: quoted, stanzaId: c.stanzaId || '', participant: normalizeMakeJid(c.participant || '') };
        }
    }
    return { contextInfo: null, quotedMessage: null, stanzaId: '', participant: '' };
}

function extractTextFromUnwrappedMessage(unwrapped) {
    if (!unwrapped || typeof unwrapped !== 'object') return '';
    return cleanText(
        unwrapped.conversation ||
        unwrapped.extendedTextMessage?.text ||
        unwrapped.imageMessage?.caption ||
        unwrapped.videoMessage?.caption ||
        unwrapped.documentMessage?.caption ||
        unwrapped.buttonsResponseMessage?.selectedButtonId ||
        unwrapped.listResponseMessage?.singleSelectReply?.selectedRowId ||
        unwrapped.templateButtonReplyMessage?.selectedId ||
        ''
    );
}

function hasValidMakeIdentityText(candidateText) {
    const raw = cleanText(candidateText || '');
    if (!raw || isUnloadedQuotePlaceholderText(raw)) return false;
    const normalized = normalizeDigits(raw);
    return (
        /(?<!\d)\d{17}(?!\d)/.test(normalized) ||
        /(?:জন্ম\s*তারিখ|birth\s*date|dob|\bbrn\b)/i.test(raw)
    );
}

function isBareMakeCommandText(candidateText) {
    const t = cleanText(candidateText || '');
    return /^(?:\/make|\/mak|\/মেইক)(?:\s+original)?\s*$/iu.test(t) || /^\/verified\s*$/iu.test(t);
}

async function makeQuotedPayload(message){
    const chatJid = makeKey(message);
    const directText = cleanText(message?.body || message?.text || '');
    const directHasImage = Boolean(
        message?.hasMedia &&
        String(message?.mimetype || '').toLowerCase().startsWith('image/')
    );
    if (directHasImage) {
        console.log('[MAKE MEDIA] command message contains image caption; chat=' + chatJid + ' mimetype=' + message.mimetype);
        return { message, text: directText, hasMedia: true, validQuote: false };
    }

    const rawFallback = extractRawContextAndQuoted(message?.raw);
    let q = null;
    if (message?.hasQuotedMsg || rawFallback.quotedMessage) {
        try {
            q = await message.getQuotedMessage();
        } catch (e) {
            console.log('[MAKE QUOTED] getQuotedMessage failed; chat=' + chatJid + ' err=' + (e?.message || e));
        }
    }

    if (!q && rawFallback.quotedMessage && typeof rawFallback.quotedMessage === 'object' && Object.keys(rawFallback.quotedMessage).length > 0) {
        const qUnwrapped = rawFallback.quotedMessage;
        const qImg = qUnwrapped.imageMessage || (
            qUnwrapped.documentMessage && /^image\//i.test(String(qUnwrapped.documentMessage.mimetype || ''))
                ? qUnwrapped.documentMessage
                : null
        );
        const qText = extractTextFromUnwrappedMessage(qUnwrapped);
        const qHasMedia = Boolean(qImg);
        if (qHasMedia || (qText && !isUnloadedQuotePlaceholderText(qText))) {
            q = {
                from: rawFallback.participant || chatJid,
                senderId: rawFallback.participant || chatJid,
                body: qText,
                text: qText,
                hasMedia: qHasMedia,
                mimetype: qImg?.mimetype || '',
                _mediaFilename: qImg?.fileName || (qHasMedia ? 'quoted.jpg' : ''),
                raw: {
                    key: {
                        remoteJid: chatJid,
                        id: rawFallback.stanzaId || '',
                        participant: rawFallback.participant || chatJid,
                        fromMe: false
                    },
                    message: qUnwrapped
                },
                downloadMedia: async () => {
                    if (typeof client?.transport?.downloadMedia === 'function') {
                        const buf = await client.transport.downloadMedia({
                            key: {
                                remoteJid: chatJid,
                                id: rawFallback.stanzaId || '',
                                participant: rawFallback.participant || chatJid,
                                fromMe: false
                            },
                            message: qUnwrapped
                        });
                        return buf ? {
                            data: Buffer.from(buf).toString('base64'),
                            mimetype: qImg?.mimetype || 'image/jpeg',
                            filename: qImg?.fileName || 'quoted.jpg'
                        } : null;
                    }
                    return null;
                }
            };
            console.log('[MAKE QUOTED] recovered from raw contextInfo; chat=' + chatJid + ' stanzaId=' + (rawFallback.stanzaId || 'none') + ' hasMedia=' + qHasMedia + ' textLen=' + qText.length);
        }
    }

    if (!q) {
        console.log('[MAKE QUOTED] no valid quote context; chat=' + chatJid + ' stanzaId=' + (rawFallback.stanzaId || 'none') + ' fallbackTextLen=' + directText.length);
        return { message: null, text: '', hasMedia: false, validQuote: false };
    }

    const qMime = String(q.mimetype || '').toLowerCase();
    const rawQuotedText = cleanText(q.body || q.text || '');
    const placeholderText = isUnloadedQuotePlaceholderText(rawQuotedText);
    const hasMedia = Boolean(q.hasMedia || qMime.startsWith('image/'));
    const validText = placeholderText ? '' : rawQuotedText;

    if (!hasMedia && !validText) {
        console.log('[MAKE QUOTED] placeholder/empty quote ignored; chat=' + chatJid + ' placeholder=' + placeholderText + ' rawText=' + JSON.stringify(rawQuotedText.slice(0, 80)));
        return { message: null, text: '', hasMedia: false, validQuote: false };
    }

    console.log('[MAKE QUOTED] extracted quoted message chat=' + chatJid + ' quotedFrom=' + makeKey(q) + ' hasMedia=' + hasMedia + ' mimetype=' + (q.mimetype || 'none') + ' textLen=' + validText.length);
    return { message: q, text: validText, hasMedia, validQuote: true };
}
function makeQuotedTrigger(text){
    // Any Bangla/English letter is enough while an active /make session exists.
    return /[A-Za-z\u0980-\u09FF]/u.test(String(text||''));
}


// ============================================================
// WALLET / CUSTOMER IDENTITY
// ============================================================
// Every WhatsApp sender gets a separate wallet key. Admin must create/fund
// the account first; an unknown sender is never auto-funded.
const WALLET_DB_FILE = path.join(__dirname, String(config.WALLET_DB_FILE || 'wallet.json'));
let walletStore = { users: {} };

function loadWalletStore() {
    try {
        const raw = JSON.parse(fs.readFileSync(WALLET_DB_FILE, 'utf8'));
        if (raw && raw.users && typeof raw.users === 'object') walletStore = raw;
    } catch (_) {
        walletStore = { users: {} };
    }
    return walletStore;
}

function saveWalletStore() {
    fs.writeFileSync(WALLET_DB_FILE, JSON.stringify(walletStore, null, 2), 'utf8');
}

loadWalletStore();

function walletUserKey(messageOrId) {
    const raw = typeof messageOrId === 'string'
        ? messageOrId
        : makeKey(messageOrId);
    return String(raw || '').trim();
}

function walletPhoneKey(value) {
    let v = String(value || '').trim();
    if (!v) return '';
    if (/@(c\.us|lid)$/i.test(v)) return v;
    v = v.replace(/[^0-9]/g, '');
    return v ? `${v}@c.us` : '';
}

function walletAdminIds() {
    return new Set((config.WALLET_ADMIN_NUMBERS || [])
        .map(x => walletPhoneKey(x) || String(x || '').trim())
        .filter(Boolean));
}

function isWalletAdmin(message) {
    const id = walletUserKey(message);
    const phone = walletPhoneKey(id);
    const admins = walletAdminIds();
    return admins.has(id) || (phone && admins.has(phone));
}

function getWallet(messageOrId) {
    const key = walletUserKey(messageOrId);
    if (!key) return null;
    loadWalletStore();
    return walletStore.users[key] || null;
}

function ensureWalletUser(id, displayName) {
    const key = walletUserKey(id);
    if (!key) return null;
    loadWalletStore();
    if (!walletStore.users[key]) {
        walletStore.users[key] = {
            userId: key,
            name: String(displayName || '').trim(),
            balance: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            transactions: []
        };
    } else if (displayName && !walletStore.users[key].name) {
        walletStore.users[key].name = String(displayName).trim();
        walletStore.users[key].updatedAt = Date.now();
    }
    return walletStore.users[key];
}

function walletAddBalance(id, amount, note) {
    const key = walletUserKey(id);
    const value = Number(amount);
    if (!key || !Number.isFinite(value) || value <= 0) throw new Error('Wallet amount সঠিক নয়।');
    const user = ensureWalletUser(key);
    user.balance = Number((Number(user.balance || 0) + value).toFixed(2));
    user.updatedAt = Date.now();
    user.transactions = Array.isArray(user.transactions) ? user.transactions : [];
    user.transactions.push({ type: 'credit', amount: value, note: String(note || 'Admin add balance'), at: Date.now() });
    saveWalletStore();
    return user;
}

function walletDeductBalance(id, amount, note, idempotencyKey = '') {
    const key = walletUserKey(id);
    const value = Number(amount);
    const idem = String(idempotencyKey || '').trim();
    if (!key || !Number.isFinite(value) || value < 0) throw new Error('Invalid wallet debit');
    const user = getWallet(key);
    if (!user) throw new Error('Wallet account not found');
    user.transactions = Array.isArray(user.transactions) ? user.transactions : [];
    if (idem && user.transactions.some(row => row.idempotencyKey === idem && row.status === 'committed')) return user;
    if (Number(user.balance || 0) < value) throw new Error('Insufficient wallet balance');
    user.balance = Number((Number(user.balance || 0) - value).toFixed(2));
    user.updatedAt = Date.now();
    if (value > 0) user.transactions.push({ type: 'debit', amount: value, note: String(note || 'Service charge'), idempotencyKey: idem || undefined, status: 'committed', at: Date.now() });
    saveWalletStore();
    return user;
}

function walletReserveBalance(id, amount, note, reservationBaseKey) {
    const key = walletUserKey(id);
    const value = Number(amount);
    const baseKey = String(reservationBaseKey || '').trim();
    if (!key || !baseKey || !Number.isFinite(value) || value <= 0) return { ok: false, message: 'Invalid wallet reservation' };
    const user = getWallet(key);
    if (!user) return { ok: false, message: 'Wallet account not found', balance: 0 };
    user.transactions = Array.isArray(user.transactions) ? user.transactions : [];
    const related = user.transactions.filter(row => row.reservationBaseKey === baseKey);
    const previous = related.length ? related[related.length - 1] : null;
    if (previous && previous.status === 'held') return { ok: true, duplicate: true, reservationKey: previous.idempotencyKey, balance: Number(user.balance || 0) };
    if (previous && previous.status === 'committed') return { ok: true, charged: true, duplicate: true, reservationKey: previous.idempotencyKey, balance: Number(user.balance || 0) };
    if (Number(user.balance || 0) < value) return { ok: false, message: 'Insufficient wallet balance', balance: Number(user.balance || 0), required: value };
    const attempt = related.length + 1;
    const reservationKey = baseKey + ':attempt:' + attempt;
    user.balance = Number((Number(user.balance || 0) - value).toFixed(2));
    user.updatedAt = Date.now();
    user.transactions.push({ type: 'hold', status: 'held', amount: value, note: String(note || 'Service charge held'), reservationBaseKey: baseKey, idempotencyKey: reservationKey, balanceAfter: user.balance, at: Date.now() });
    saveWalletStore();
    return { ok: true, reservationKey, balance: user.balance, amount: value };
}

function walletCommitBalanceReservation(id, reservationKey, reservationBaseKey, note) {
    const user = getWallet(id);
    if (!user) return { ok: false, message: 'Wallet account not found' };
    user.transactions = Array.isArray(user.transactions) ? user.transactions : [];
    const hold = user.transactions.find(row => row.idempotencyKey === String(reservationKey || '') && row.reservationBaseKey === String(reservationBaseKey || ''));
    if (!hold) return { ok: false, message: 'Wallet reservation not found' };
    if (hold.status === 'committed') return { ok: true, duplicate: true, balance: Number(user.balance || 0) };
    if (hold.status !== 'held') return { ok: false, message: 'Wallet reservation is no longer active' };
    hold.type = 'debit'; hold.status = 'committed'; hold.note = String(note || hold.note || 'Service charge'); hold.committedAt = Date.now();
    user.updatedAt = Date.now(); saveWalletStore();
    return { ok: true, balance: Number(user.balance || 0), amount: Number(hold.amount || 0) };
}

function walletReleaseBalanceReservation(id, reservationKey, reservationBaseKey, reason) {
    const user = getWallet(id);
    if (!user) return { ok: false, message: 'Wallet account not found' };
    user.transactions = Array.isArray(user.transactions) ? user.transactions : [];
    const hold = user.transactions.find(row => row.idempotencyKey === String(reservationKey || '') && row.reservationBaseKey === String(reservationBaseKey || ''));
    if (!hold) return { ok: true, duplicate: true, message: 'No wallet hold exists' };
    if (hold.status === 'released') return { ok: true, duplicate: true, balance: Number(user.balance || 0) };
    if (hold.status === 'committed') return { ok: false, message: 'Committed wallet charge cannot be released' };
    if (hold.status !== 'held') return { ok: false, message: 'Wallet reservation is not releasable' };
    user.balance = Number((Number(user.balance || 0) + Number(hold.amount || 0)).toFixed(2));
    user.updatedAt = Date.now(); hold.type = 'hold_released'; hold.status = 'released';
    hold.releaseReason = String(reason || 'Submission was not confirmed'); hold.releasedAt = Date.now(); hold.balanceAfter = user.balance;
    saveWalletStore();
    return { ok: true, balance: Number(user.balance || 0), released: Number(hold.amount || 0) };
}

function centralPhoneFromJid(value) {
    const full=String(value||'').trim();
    const raw=full.split('@')[0].split(':')[0];
    const direct=unifiedPlatformBridge.normalizePhone(raw);
    if (direct) return direct;
    // Resolve opaque LIDs only through Baileys' verified live LID mapping.
    // Never interpret the numeric part of an @lid as a phone number.
    if (full.endsWith('@lid')) {
        const mapped=client?.lidToPhone?.get(full) || client?.transport?.lidToPhone?.get(full) || '';
        return unifiedPlatformBridge.normalizePhone(mapped);
    }
    return '';
}
const BOT_OWNER_PHONE = '+8801331167629';
// Populated only after a Baileys-authenticated fromMe message's own LID is
// resolved by the transport's verified Signal LID->PN mapping.
const trustedOwnerLids = new Set();
async function isAuthenticatedBotOwnerSocket(message = null) {
    // Verify ownership only from the live authenticated socket identity.
    // If Baileys exposes an opaque LID, resolve it through its Signal mapping.
    const authenticatedIds = [
        client?.sock?.user?.id, client?.sock?.user?.jid, client?.sock?.user?.lid,
        client?.user?.id, client?.user?.jid, client?.user?.lid
    ].map(value => String(value || '').trim()).filter(Boolean);
    for (const value of authenticatedIds) {
        let phone = centralPhoneFromJid(value);
        if (!phone && value.endsWith('@lid') && typeof client?.getContactById === 'function') {
            try {
                const contact = await client.getContactById(value);
                phone = unifiedPlatformBridge.normalizePhone(contact?.phone || contact?.number || contact?.phoneNumber || '');
            } catch (_) {}
        }
        if (phone === BOT_OWNER_PHONE) return true;
    }
    // Some Baileys versions expose the account PN on sock.user but expose the
    // account's own LID only on messages.upsert. Trust that LID only when the
    // transport marks the message fromMe and its verified mapping resolves to
    // the configured owner phone. Never parse the opaque LID digits as a phone.
    const fromMe = message?.fromMe === true || message?.key?.fromMe === true || message?.raw?.key?.fromMe === true;
    if (fromMe && !message?.botGenerated) {
        const messageJids = [message?.author, message?.senderId, message?.customerId, message?.raw?.key?.participantPn, message?.raw?.key?.participantAlt, message?.raw?.key?.participant, message?.from, message?.key?.remoteJid, message?.raw?.key?.remoteJid].map(value => String(value || '').trim()).filter(Boolean);
        for (const jid of messageJids) {
            try {
                const contact = await client.getContactById(jid);
                const mappedPhone = unifiedPlatformBridge.normalizePhone(contact?.phone || contact?.number || contact?.phoneNumber || '');
                if (mappedPhone === BOT_OWNER_PHONE) {
                    if (jid.endsWith('@lid')) trustedOwnerLids.add(jid);
                    return true;
                }
            } catch (_) {}
        }
    }
    return false;
}
const platformIdentityByChat = new Map();
async function handleV153WalletBilling(payload = {}) {
    const action=String(payload.action||'');
    const jid=String(payload.userJid||'').trim();
    const ownJid=String(client?.sock?.user?.id || client?.sock?.user?.jid || client?.user?.id || '').trim();
    // V153 billing receives only the chat JID, not Baileys' fromMe flag.
    // Re-attach that trusted flag only when the JID exactly matches the live socket identity.
    const ownLid=String(client?.sock?.user?.lid || client?.user?.lid || '').trim();
    const ownerSocketVerified = await isAuthenticatedBotOwnerSocket();
    const isOwnSocketJid=!!jid && (
        trustedOwnerLids.has(jid) ||
        (ownerSocketVerified && (jid===ownJid || (ownLid && jid===ownLid) || centralPhoneFromJid(jid)===BOT_OWNER_PHONE))
    );
    const sessionKey=String(payload.sessionKey||'').trim();
    // ownerBypassVerified is an internal V153 IPC flag stamped by the master
    // only after authenticating a fromMe message's sender PN/LID. It is
    // session-scoped; never infer owner status from a group/chat JID.
    const sessionOwnerBypass = payload.ownerBypassVerified === true;
    if ((isOwnSocketJid || sessionOwnerBypass) && sessionKey) {
        if (action === 'reserve') return {ok:true,ownerBypass:true,reservationKey:'OWNER_BYPASS',amount:0,balance:0};
        if ((action === 'commit' || action === 'release') && String(payload.reservationKey||'') === 'OWNER_BYPASS')
            return {ok:true,ownerBypass:true,settled:true};
    }
    const identity=platformIdentityByChat.get(jid) || await unifiedPlatformBridge.resolveMessageIdentity(
        {from:jid,fromMe:isOwnSocketJid,key:{remoteJid:jid}},client
    );
    if(identity?.registered && identity?.userId && jid) platformIdentityByChat.set(jid,identity);
    if(!identity?.registered || !identity?.userId || !sessionKey)return {ok:false,message:'Verified Platform account missing; unknown sender service/billing denied'};
    const amount=Math.max(0,Number(config.V153_APPLICATION_WALLET_COST??5));
    const baseKey='v153_application_submit:'+sessionKey;
    if(action==='reserve'){
        try{
            const result=await unifiedPlatformBridge.walletHold(identity,Math.round(amount*100),'v153_application_submit',baseKey);
            return {...result,ok:true,amount:Number(result.amountPaisa||Math.round(amount*100))/100,balance:Number(result.balance||0)};
        }catch(error){
            const requiredPaisa=Number(error.data?.requiredPaisa||Math.round(amount*100));
            return {ok:false,message:error.status===402?'Insufficient wallet balance. Required ৳'+(requiredPaisa/100).toFixed(2):error.message,amount:requiredPaisa/100};
        }
    }
    const reservationKey=String(payload.reservationKey||'').trim();
    if(!reservationKey)return {ok:false,message:'Wallet reservation key missing'};
    if(action==='commit'||action==='release'){
        try{return await unifiedPlatformBridge.walletSettle(reservationKey,action==='commit',sessionKey);}
        catch(error){return {ok:false,message:error.message};}
    }
    return {ok:false,message:'Unknown wallet billing action'};
}
async function reserveCentralJob(message, amountBdt, serviceCode, jobId) {
    if (await isTrustedBotOwnAccountMessage(message)) {
        console.log('[UNIFIED PLATFORM] Authenticated bot owner: wallet hold bypassed for local service', serviceCode);
        return null;
    }
    let identity = message?.unifiedPlatformIdentity || null;
    // For a command typed by the authenticated bot owner, resolve the identity
    // from the live socket JID (not the self-chat recipient/LID on the message).
    // This still requires a real active Platform user and a valid wallet hold.
    if (!identity && await isTrustedBotOwnAccountMessage(message)) {
        const ownJid = String(client?.sock?.user?.id || client?.sock?.user?.jid || client?.user?.id || '').trim();
        if (ownJid) {
            identity = await unifiedPlatformBridge.resolveMessageIdentity(
                { from: ownJid, fromMe: true, key: { remoteJid: ownJid } }, client
            );
        }
    }
    if (!identity) identity = await unifiedPlatformBridge.resolveMessageIdentity(message, client);
    if (!identity?.registered || !identity?.userId || identity.user?.status !== 'active')
        throw new Error('Verified WhatsApp account is not linked to an active Unified Platform account. Please verify the bot owner number and wallet account mapping.');
    const amount=Math.round(Number(amountBdt)*100);
    if(amount<=0)return null;
    try{return await unifiedPlatformBridge.walletHold(identity,amount,serviceCode,jobId);}
    catch(error){
        if(error.status===402){
            const requiredPaisa=Number(error.data?.requiredPaisa||amount);
            throw new Error('Wallet-এ পর্যাপ্ত টাকা নেই। প্রয়োজন ৳'+(requiredPaisa/100).toFixed(2));
        }
        throw new Error('Unified Wallet: '+error.message);
    }
}
async function settleCentralJob(hold, success, jobId) {
    if(!hold?.reservationKey)return {ok:true,skipped:true};
    return unifiedPlatformBridge.walletSettle(hold.reservationKey,success,jobId);
}

async function handleWalletCommand(message) {
    if (!message || isBotSelfMessage(message) || isRecentMakeBotReply(message)) return false;
    const text = cleanText(message.body || '');
    const lower = text.toLowerCase();

    if (/^\/(?:balance|bal|ওয়ালেট|ওয়ালেট)\s*$/iu.test(text)) {
        try {
            const identity=await unifiedPlatformBridge.resolveMessageIdentity(message,client);
            if(!identity?.registered || !identity.user) {
                await message.reply('⚠️ Unified Platform Account পাওয়া যায়নি। আগে Register করুন: '+String(process.env.UNIFIED_PLATFORM_PUBLIC_URL||'https://desktop-18jqpvf.tail3c7dea.ts.net/platform/'));
                return true;
            }
            await message.reply('💰 Unified Wallet Balance: ৳'+Number(identity.user.balanceBdt||0).toFixed(2)+'\n🆔 '+identity.phone);
        } catch(error) {
            await message.reply('⚠️ Unified Wallet এখন পাওয়া যাচ্ছে না: '+String(error.message||error));
        }
        return true;
    }

    const addMatch = text.match(/^\/wallet\s+add\s+([^\s]+)\s+([0-9]+(?:\.[0-9]+)?)\s*$/i);
    if (addMatch) {
        try {
            const admin=await unifiedPlatformBridge.resolveMessageIdentity(message,client);
            if(!admin?.registered || admin.user?.role!=='admin'){await message.reply('⛔ Wallet Admin permission নেই।');return true;}
            const target=unifiedPlatformBridge.normalizePhone(addMatch[1]);
            if(!target)throw new Error('User phone number সঠিক নয়');
            const result=await unifiedPlatformBridge.walletCredit(admin.phone,target,Math.round(Number(addMatch[2])*100));
            await message.reply('✅ Unified Wallet-এ টাকা যোগ হয়েছে।\n🆔 '+target+'\n💰 Balance: ৳'+(Number(result.balancePaisa||0)/100).toFixed(2));
        } catch(error) { await message.reply('❌ Unified Wallet credit হয়নি: '+String(error.message||error)); }
        return true;
    }

    const checkMatch = text.match(/^\/wallet\s+(?:check|view)\s+([^\s]+)\s*$/i);
    if (checkMatch) {
        try {
            const admin=await unifiedPlatformBridge.resolveMessageIdentity(message,client);
            if(!admin?.registered || admin.user?.role!=='admin'){await message.reply('⛔ Wallet Admin permission নেই।');return true;}
            const target=unifiedPlatformBridge.normalizePhone(checkMatch[1]);
            if(!target)throw new Error('User phone number সঠিক নয়');
            const result=await unifiedPlatformBridge.resolveUser(target);
            await message.reply(result.user?'💰 Unified Wallet Balance: ৳'+Number(result.user.balanceBdt||0).toFixed(2)+'\n🆔 '+target:'⚠️ User account পাওয়া যায়নি।\n🆔 '+target);
        } catch(error) { await message.reply('❌ Unified Wallet check হয়নি: '+String(error.message||error)); }
        return true;
    }

    
    return false;
}

function makeSession(message) {
    const key = makeKey(message);
    let s = makeSessions.get(key);
    if (!s) {
        s = { key, step: 'brn', createdAt: Date.now(), updatedAt: Date.now() };
        makeSessions.set(key, s);
    }
    s.updatedAt = Date.now();
    return s;
}

function normalizeMakeDate(value) {
    const raw = normalizeDigits(String(value || '').trim()).replace(/\s+/g, ' ');
    if (!raw) return '';
    // Legacy V5 accepted multiple date layouts; office matcher validates calendar dates.
    const normalized = officeMatcher.normalizeBirthDate(raw);
    if (normalized) return normalized;
    const compact = raw.replace(/\D/g, '');
    if (/^(18|19|20|21)\d{6}$/.test(compact)) {
        const check = officeMatcher.normalizeBirthDate(compact.slice(6,8)+'/'+compact.slice(4,6)+'/'+compact.slice(0,4));
        if (check) return check;
    }
    if (/^\d{4}(18|19|20|21)\d{2}$/.test(compact)) {
        const check = officeMatcher.normalizeBirthDate(compact.slice(0,2)+'/'+compact.slice(2,4)+'/'+compact.slice(4,8));
        if (check) return check;
    }
    return '';
}

function parseMakeIdentityInput(value) {
    const input = normalizeDigits(String(value || '')).trim();
    const nums = [...input.matchAll(/(?<!\d)\d{16,18}(?!\d)/g)].map(x => x[0]);
    if (nums.length !== 1 || nums[0].length !== 17) {
        const n = nums[0]?.length || 0;
        if (n === 16) throw new Error('আপনি ১৬ ডিজিটের BRN দিয়েছেন। জন্ম নিবন্ধন নম্বর অবশ্যই ১৭ ডিজিট হতে হবে। সঠিক ১৭ ডিজিট দিন।');
        if (n) throw new Error(`BRN-এ ${n}টি ডিজিট পাওয়া গেছে; অবশ্যই ১৭ ডিজিট হতে হবে।`);
        throw new Error('১৭ ডিজিটের BRN পাওয়া যায়নি। উদাহরণ: 20147512123135137 11/01/2014');
    }
    const brn = nums[0];
const dateToken = /(?:\b(?:18|19|20|21)\d{2}\s*[\/.\-]\s*\d{1,2}\s*[\/.\-]\s*\d{1,2}\b|\b\d{1,2}\s*[\/.\-]\s*\d{1,2}\s*[\/.\-]\s*(?:18|19|20|21)\d{2}\b|\b\d{1,2}\s+[A-Za-z\u0980-\u09ff]+\s+(?:18|19|20|21)\d{2}\b|\b[A-Za-z\u0980-\u09ff]+\s+\d{1,2},?\s*(?:18|19|20|21)\d{2}\b|(?<!\d)\d{8}(?!\d))/ig;
    const dates = [...input.matchAll(dateToken)].map(x => x[0]);
    if (dates.length !== 1) throw new Error('জন্ম তারিখের ফরম্যাট ভুল। DD/MM/YYYY অথবা YYYY-MM-DD দিন। উদাহরণ: 11/01/2014');
    const dob = normalizeMakeDate(dates[0]);
    if (!dob) throw new Error('জন্ম তারিখের ফরম্যাট ভুল। DD/MM/YYYY অথবা YYYY-MM-DD দিন।');
    const [year, month, day] = dob.split('-').map(Number);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day || year < 1900 || year > new Date().getFullYear()) throw new Error('জন্ম তারিখটি ক্যালেন্ডার অনুযায়ী সঠিক নয়।');
    if (String(year) !== brn.slice(0, 4)) throw new Error(`BRN-এর প্রথম ৪ ডিজিটের জন্মসাল ${brn.slice(0, 4)}, কিন্তু DOB-এর সাল ${year}। তথ্য মিলিয়ে সঠিক তথ্য দিন।`);
    return { brn, dob };
}

function normalizeOfficeForMatch(value) {
    let s = normalizeDigits(String(value || '')).toLowerCase();
    s = s.replace(/[‐‑‒–—]/g, '-').replace(/অঞ্চল/g, 'zone').replace(/জোন/g, 'zone');
    s = s.replace(/\bzon\b/g, 'zone').replace(/\bzone\b/g, 'zone');
    s = s.replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
    return s;
}

function officeMatchKey(value) {
    const raw = normalizeDigits(String(value || '')).toLowerCase().replace(/[‐‑‒–—]/g, '-');
    const m = raw.match(/(?:অঞ্চল|জোন|zon|zone)\s*[-_/ ]*\s*(\d{1,2})/i);
    return m ? `zone-${Number(m[1])}` : '';
}

async function makeApi(pathname, body, session = null) {
    assertMakeSessionActive(session);
    const baseUrl = makeServerUrl(session);
    const controller = new AbortController();
    if (session) session.abortController = controller;
    const maxMs = pathname === '/api/submit-captcha' ? 120000 : 90000;
    const started = Date.now();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, maxMs);
    let r, data;
    console.log('[MAKE API START]', JSON.stringify({path:pathname, session:String(session?.serverSessionId||'').slice(0,8), timeoutMs:maxMs}));
    try {
      r = await fetch(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      data = await r.json().catch(() => ({}));
      console.log('[MAKE API END]',JSON.stringify({path:pathname,ms:Date.now()-started,status:r.status,ok:Boolean(data?.ok)}));
    } catch (err) {
      const reason = timedOut ? 'REQUEST_TIMEOUT' : (session?.cancelled ? 'SESSION_CANCELLED' : 'MAKE_SERVER_UNREACHABLE');
      console.error('[MAKE API FAILURE]',JSON.stringify({path:pathname,baseUrl,reason,ms:Date.now()-started,timeoutMs:maxMs,error:String(err?.message||err)}));
      if (timedOut) throw new Error(`MAKE_SERVER_TIMEOUT: ${pathname} did not respond within ${maxMs}ms. Check Make Server/BDRIS connectivity.`);
      if (session?.cancelled) throw err;
      throw new Error(`MAKE_SERVER_CONNECTION_ERROR: Cannot reach ${baseUrl}${pathname}. ${err?.message||err}`);
    } finally {
      clearTimeout(timeout);
      if (session?.abortController === controller) session.abortController = null;
    }
    assertMakeSessionActive(session);
    if (!r.ok || !data?.ok) { const code=String(data?.code||'').trim(); const detail=data?.error||data?.message||'No error detail returned by server'; const failure=new Error(`MAKE_SERVER_HTTP_ERROR: ${code ? '['+code+'] ' : ''}${r.status} ${r.statusText || ''}. ${detail}`); failure.code=code||'MAKE_SERVER_HTTP_ERROR'; failure.serverMessage=String(detail); throw failure; }
    return data;
}

async function makeGet(pathname, session = null) {
    const baseUrl = makeServerUrl(session);
    const r = await fetch(`${baseUrl}${pathname}`, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(20000)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.ok) { const code=String(data?.code||'').trim(); const detail=data?.error||data?.message||'No error detail returned by server'; const failure=new Error(`MAKE_SERVER_HTTP_ERROR: ${code ? '['+code+'] ' : ''}${r.status} ${r.statusText || ''}. ${detail}`); failure.code=code||'MAKE_SERVER_HTTP_ERROR'; failure.serverMessage=String(detail); throw failure; }
    return data;
}

function makeZoneNumber(text) {
    const raw = normalizeDigits(String(text || '').toLowerCase());
    const m = raw.match(/(?:zone|zon|জোন)\s*[-–—]?\s*0?(\d{1,2})/i);
    return m ? String(Number(m[1])).padStart(2, '0') : '';
}

function normalizePDFOffice(value) {
    return String(value || '')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/\s+/g, ' ')
        .trim();
}

async function findMakePDFImage(registeredOffice) {
    // V193: restore the original standalone Make Server as the authority for
    // Registrar Office -> PDF image selection. Do not duplicate/reinterpret
    // that matching logic inside the WhatsApp bot.
    const text = String(registeredOffice || '').trim();
    if (!text) {
        console.log('[MAKE PDF IMAGE] no Registered Office in verified data');
        return null;
    }

    try {
        const match = await makeGet(`/api/bot/pdf-image-match?registeredOffice=${encodeURIComponent(text)}`);
        if (match?.matched && match?.image?.id) {
            console.log(`[MAKE PDF IMAGE] matched by original server: ${text} -> ${match.image.name || match.image.id}`);
            return match.image;
        }
        console.log(`[MAKE PDF IMAGE] no original-server match: ${text}`);
        return null;
    } catch (error) {
        console.log(`[MAKE PDF IMAGE] original-server matcher failed: ${error?.message || error}`);
        return null;
    }
}
let makePdfBridgeBrowserPromise=null;
async function getMakePdfBridgeBrowser(){
    if(makePdfBridgeBrowserPromise){
        try{const current=await makePdfBridgeBrowserPromise;if(current?.connected)return current;}catch(_){}
        makePdfBridgeBrowserPromise=null;
    }
    makePdfBridgeBrowserPromise=require('puppeteer').launch({headless:true,args:['--no-sandbox','--disable-setuid-sandbox']});
    try{
        const browser=await makePdfBridgeBrowserPromise;
        browser.once('disconnected',()=>{if(makePdfBridgeBrowserPromise)makePdfBridgeBrowserPromise=null;});
        return browser;
    }catch(error){makePdfBridgeBrowserPromise=null;throw error;}
}
async function makeGeneratePDF(session, addressBn, addressEn) {
    if (!String(addressBn||'').trim() || !String(addressEn||'').trim()) throw new Error('স্থায়ী ঠিকানার বাংলা ও English দুই লাইন ব্যবহারকারীর কাছ থেকে পাওয়া যায়নি।');
    const verifiedSourceObj = session?.verifiedData || session?.data || null;
    const data = verifiedSourceObj ? { ...verifiedSourceObj } : null;
    const verifiedRows = Array.isArray(data?.allFields) ? data.allFields : [];
    const hasOnlineResult = hasRealBdrisOnlineData(data);
    console.log('[MAKE VERIFIED DATA CHECK]', JSON.stringify({
        source: session?.verifiedSource || 'session.verifiedData',
        sameRefAsSession: Boolean(verifiedSourceObj && session?.verifiedData === verifiedSourceObj),
        hasOnlineResult,
        fieldsPresent: Object.keys(data || {}).filter(key => ['nameBn','nameEn','fatherBn','fatherEn','motherBn','motherEn','brn','dob','registrationOffice','registerOfficeLocation','allFields'].includes(key) && Boolean(data[key])),
        allFieldsType: Array.isArray(data?.allFields) ? 'array' : typeof data?.allFields,
        rows: verifiedRows.length
    }));
    if (!hasOnlineResult) {
        throw new Error('Verified BDRIS online result empty; PDF blocked.');
    }
    if (!String(data.brn || '').trim() && String(session?.brn || '').trim()) data.brn = String(session.brn).trim();
    if (!String(data.dob || '').trim() && String(session?.dob || '').trim()) data.dob = String(session.dob).trim();
    if (!String(data.registrationOffice || '').trim() && String(data.registerOfficeLocation || '').trim()) {
        data.registrationOffice = String(data.registerOfficeLocation).trim();
    }
    const pdfRequired = ['brn', 'dob', 'registrationOffice'];
    const pdfMissing = pdfRequired.filter(key => !String(data?.[key] || '').trim());
    if (pdfMissing.length) {
        throw new Error('Verified BDRIS data incomplete; PDF blocked. Missing: ' + pdfMissing.join(', '));
    }
    const image = session.pdfImage;
    const browser = await getMakePdfBridgeBrowser();
    const page = await browser.newPage();
    try {
        const configuredMakeUrl = String(makeServerUrl(session) || '').trim();
        let safeMakeBase = 'http://127.0.0.1:3000';
        try {
            const parsedMakeUrl = new URL(configuredMakeUrl);
            if (!['http:', 'https:'].includes(parsedMakeUrl.protocol) || !parsedMakeUrl.hostname) throw new Error('Unsupported Make Server URL');
            safeMakeBase = parsedMakeUrl.origin;
        } catch (urlError) {
            console.warn('[MAKE PDF NAV] invalid configured Make Server URL; using local Make Server :3000', JSON.stringify({ configuredMakeUrl, error: String(urlError?.message || urlError) }));
        }
        const makePdfPageUrl = new URL('/index.html?bot=make', safeMakeBase).href;
        console.log('[MAKE PDF NAV] opening:', makePdfPageUrl);
        try {
            await page.goto(makePdfPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (navError) {
            // Retry only navigation timeouts; other errors must remain visible.
            if (!/Navigation timeout/i.test(String(navError?.message || ''))) throw navError;
            console.warn('[MAKE PDF NAV] 30s timeout; retrying once with a fresh tab:', makePdfPageUrl);
            await page.close().catch(() => {});
            page = await browser.newPage();
            try {
                await page.goto(makePdfPageUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
            } catch (retryError) {
                throw new Error(`[MAKE PDF NAV] ${makePdfPageUrl} failed after retry: ${retryError?.message || retryError}`);
            }
        }

        await page.waitForFunction(() => typeof window.fill === 'function' && typeof window.generatePDF === 'function', { timeout: 15000 });

        // The current AutoFill server returns the PDF as raw application/pdf
        // bytes from /api/generate-pdf. Capture those bytes inside the same
        // browser page where generatePDF() performs its fetch. This avoids the
        // Puppeteer response-body race that can produce an empty buffer.
        await page.evaluate(async ({ data, addressBn, addressEn, image }) => {
            const cleanPersonName = value => String(value ?? '').replace(/`/g, '').replace(/\s{2,}/g, ' ').trim();
            const d = {
                ...data,
                nameBn: cleanPersonName(data?.nameBn),
                nameEn: cleanPersonName(data?.nameEn),
                fatherBn: cleanPersonName(data?.fatherBn),
                fatherEn: cleanPersonName(data?.fatherEn),
                motherBn: cleanPersonName(data?.motherBn),
                motherEn: cleanPersonName(data?.motherEn),
                addrBn: addressBn,
                addrEn: addressEn
            };

            window.__makePdfBase64 = '';
            window.__makePdfError = '';
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (...args) => {
                const response = await originalFetch(...args);
                try {
                    const url = String(args?.[0]?.url || args?.[0] || '');
                    const method = String(args?.[1]?.method || 'GET').toUpperCase();
                    if (url.includes('/api/generate-pdf') && method === 'POST') {
                        const clone = response.clone();
                        const bytes = new Uint8Array(await clone.arrayBuffer());
                        let binary = '';
                        const chunk = 0x8000;
                        for (let i = 0; i < bytes.length; i += chunk) {
                            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
                        }
                        window.__makePdfBase64 = btoa(binary);
                        window.__makePdfContentType = response.headers.get('content-type') || '';
                        window.__makePdfStatus = response.status;
                    }
                } catch (e) {
                    window.__makePdfError = String(e?.message || e);
                }
                return response;
            };

            try {
                await window.fill(d);
                // Do not invent an official QR target when the verified record has none.
                // The PDF generator can only embed a QR when an upstream record-specific URL exists.
                window.__makeQrSourcePresent = !!(d.qrLink || d.qrUrl || d.verificationUrl || d.verifyUrl);
                if (image?.id && typeof window.selectPDFImage === 'function') {
                    await window.selectPDFImage({
                        id: image.id, name: image.name || '', hasImage: true,
                        updatedAt: Date.now(), fileName: image.fileName || '', mimeType: image.mimeType || 'image/jpeg'
                    });
                    const pos = image.position || {};
                    if (typeof window.setPDFImageAdjust === 'function') {
                        window.setPDFImageAdjust('x', Number(pos.x) || 0);
                        window.setPDFImageAdjust('y', Number(pos.y) || 0);
                        window.setPDFImageAdjust('w', Number(pos.w) || 100);
                        window.setPDFImageAdjust('h', Number(pos.h) || 100);
                    }
                }
                await window.generatePDF({ saveHistory: false });
            } catch (e) {
                window.__makePdfError = String(e?.message || e);
            } finally {
                window.fetch = originalFetch;
            }
        }, { data, addressBn, addressEn, image: image ? {
            id: image.id, name: image.name, position: image.position || null
        } : null });

        await page.waitForFunction(() => !!window.__makePdfBase64 || !!window.__makePdfError, { timeout: 60000 });
        const result = await page.evaluate(() => ({
            base64: window.__makePdfBase64 || '',
            error: window.__makePdfError || '',
            contentType: window.__makePdfContentType || '',
            status: window.__makePdfStatus || 0
        }));

        if (result.error && !result.base64) {
            throw new Error(result.error);
        }
        if (result.status >= 400) {
            throw new Error(`PDF server HTTP ${result.status}`);
        }
        if (!result.base64) {
            throw new Error('PDF ফাইল খালি এসেছে।');
        }

        const pdfBuffer = Buffer.from(result.base64, 'base64');
        if (!pdfBuffer.length || pdfBuffer.slice(0, 4).toString() !== '%PDF') {
            throw new Error('PDF ফাইল খালি বা সঠিক PDF নয়।');
        }
        return pdfBuffer;
    } finally {
        await page.close().catch(() => {});
        // Keep the local PDF bridge Chromium warm for the next /make request.
    }
}
function ensureMakeVillageLabels(addressBn,addressEn,sourceText='') {
    let bn=normalizeMakeAddressValue(addressBn), en=normalizeMakeAddressValue(addressEn);
    const src=String(sourceText||'');
    // Gemini sometimes returns the village value but drops the literal label. Recover only
    // labels/values explicitly present in source; never invent a village.
    const bnVillage=(src.match(/(?:^|\n)\s*গ্রাম\s*[:ঃ-]\s*([^\n,]+)/im)||[])[1]?.trim();
    const enVillage=(src.match(/(?:^|\n)\s*Village\s*[::-]\s*([^\n,]+)/im)||[])[1]?.trim();
    if(bnVillage && !/^\s*গ্রাম\s*[:ঃ-]/i.test(bn)) {
        const escaped=bnVillage.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        bn=bn.replace(new RegExp('^\\s*'+escaped+'\\s*[,।]?\\s*','i'),'');
        bn=`গ্রামঃ ${bnVillage}${bn?', '+bn:''}`;
    }
    if(enVillage && !/^\s*Village\s*[::-]/i.test(en)) {
        const escaped=enVillage.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        en=en.replace(new RegExp('^\\s*'+escaped+'\\s*[,;]?\\s*','i'),'');
        en=`Village : ${enVillage}${en?', '+en:''}`;
    }
    return {addressBn:normalizeMakeAddressValue(bn),addressEn:normalizeMakeAddressValue(en)};
}

async function renderVerifiedSummaryCard(payload = {}) {
    const brn = String(payload.brn || '').trim();
    const dob = String(payload.dob || '').trim();
    const nameBn = String(payload.nameBn || '').trim();
    const nameEn = String(payload.nameEn || '').trim();
    const office = String(payload.office || '').trim();
    const esc = (v) => String(v || '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;padding:24px;background:#eef5fb;font-family:"Noto Sans Bengali","Segoe UI",Arial,sans-serif;color:#112233}
      .card{max-width:760px;margin:0 auto;background:#ffffff;border:2px solid #167cab;border-radius:12px;overflow:hidden;box-shadow:0 8px 24px rgba(16,42,67,0.08)}
      .hdr{background:linear-gradient(90deg,#0f5c82,#167cab);color:#fff;padding:18px 24px}
      .hdr h1{margin:0;font-size:22px}.hdr p{margin:4px 0 0;font-size:13px;opacity:.92}
      .body{padding:20px 24px;display:grid;grid-template-columns:1fr 1fr;gap:14px}
      .row{background:#f5fafe;border:1px solid #d4e6f2;border-radius:8px;padding:12px 14px}
      .lbl{font-size:12px;color:#4a657d;margin-bottom:4px;font-weight:700}
      .val{font-size:17px;color:#0b192c;font-weight:700;word-break:break-word}
      .full{grid-column:1 / -1}
      .ftr{background:#f0f6fa;padding:10px 24px;font-size:12px;color:#4a657d;border-top:1px solid #dce9f2}
    </style></head><body><div class="card"><div class="hdr"><h1>BDRIS eVerify Online Copy</h1><p>Online Verification Summary</p></div><div class="body"><div class="row"><div class="lbl">নাম (বাংলা)</div><div class="val">${esc(nameBn || '—')}</div></div><div class="row"><div class="lbl">Name (English)</div><div class="val">${esc(nameEn || '—')}</div></div><div class="row"><div class="lbl">জন্ম তারিখ (DOB)</div><div class="val">${esc(dob || '—')}</div></div><div class="row"><div class="lbl">জন্ম নিবন্ধন নম্বর (BRN)</div><div class="val">${esc(brn || '—')}</div></div>${office ? `<div class="row full"><div class="lbl">নিবন্ধন কার্যালয় (Office)</div><div class="val">${esc(office)}</div></div>` : ''}</div><div class="ftr">Verified Online Copy • Bot Generated</div></div></body></html>`;

    let browser = null;
    try {
        const puppeteerMod = require('puppeteer-core');
        const execCandidates = [
            process.env.CHROME_PATH,
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
        ].filter(Boolean);
        const executablePath = execCandidates.find(p => fs.existsSync(p));
        if (!executablePath) return '';
        browser = await puppeteerMod.launch({ executablePath, headless: true, args: ['--no-first-run', '--no-sandbox'] });
        const page = await browser.newPage();
        await page.setViewport({ width: 820, height: 520, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 12000 });
        const buf = await page.screenshot({ type: 'png' });
        return buf ? Buffer.from(buf).toString('base64') : '';
    } catch (_) {
        return '';
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
}

function pickVerifiedPersonNames(data = {}) {
    const rows = Array.isArray(data?.allFields) ? data.allFields : [];
    const normLabel = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, '');
    const nameRow = rows.find((r) => {
        const b = normLabel(r?.label);
        const e = normLabel(r?.englishLabel);
        return b.includes('নিবন্ধিতব্যক্তিরনাম') || e.includes('registeredpersonname');
    }) || null;
    const nameBn = String(
        data.nameBn || data.personNameBn || data.fullNameBn || data.applicantNameBn || data.banglaName ||
        (nameRow ? (nameRow.value || nameRow.labelValue || '') : '') ||
        ''
    ).trim();
    const nameEn = String(
        data.nameEn || data.personNameEn || data.fullNameEn || data.applicantNameEn || data.englishName ||
        (nameRow ? (nameRow.englishValue || nameRow.enValue || '') : '') ||
        ''
    ).trim();
    return { nameBn, nameEn };
}

function formatVerifiedDobSlash(rawDob, sessionDob) {
    const candidates = [String(rawDob || '').trim(), String(sessionDob || '').trim()].filter(Boolean);
    const months = {
        january: '01', jan: '01',
        february: '02', feb: '02',
        march: '03', mar: '03',
        april: '04', apr: '04',
        may: '05',
        june: '06', jun: '06',
        july: '07', jul: '07',
        august: '08', aug: '08',
        september: '09', sept: '09', sep: '09',
        october: '10', oct: '10',
        november: '11', nov: '11',
        december: '12', dec: '12'
    };
    for (const v of candidates) {
        const dmy = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
        if (dmy) return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
        const ymd = v.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
        if (ymd) return `${ymd[3].padStart(2, '0')}/${ymd[2].padStart(2, '0')}/${ymd[1]}`;
        const named = v.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
        if (named && months[named[2].toLowerCase()]) {
            return `${named[1].padStart(2, '0')}/${months[named[2].toLowerCase()]}/${named[3]}`;
        }
    }
    return candidates[0] || '';
}

async function finishVerifiedSession(message, session, result) {
    if (session?.cancelled) {
        console.log('[VERIFIED] aborted because session was cancelled');
        return true;
    }
    const rawData = result?.data || session?.data || {};
    const data = extractVerifiedResultObject(rawData);
    const brnVal = String(data.brn || rawData.brn || session?.brn || '').trim();
    const dobVal = formatVerifiedDobSlash(data.dob || rawData.dob, session?.dob);
    const primaryNames = pickVerifiedPersonNames(data);
    const fallbackNames = pickVerifiedPersonNames(rawData);
    const nameBn = primaryNames.nameBn || fallbackNames.nameBn;
    const nameEn = primaryNames.nameEn || fallbackNames.nameEn;

    const shot = String(result?.verifiedScreenshot || rawData?.verifiedScreenshot || data?.verifiedScreenshot || session?.data?.verifiedScreenshot || '').trim();
    const m = shot.match(/^data:([^;,]+)?;base64,(.+)$/s);

    if (!m) {
        console.warn('[VERIFIED] original eVerify screenshot missing; not sending text or synthetic card for', makeKey(message), { hasData: Boolean(brnVal || nameBn || nameEn) });
        await makeReply(message, '❌ eVerify অরিজিনাল স্ক্রিনশট পাওয়া যায়নি; আবার /Verified দিয়ে চেষ্টা করুন।');
        makeSessions.delete(session.key);
        return true;
    }

    const caption = [
      nameBn ? `নাম (বাংলা): ${nameBn}` : '',
      nameEn ? `Name (EN): ${nameEn}` : '',
      brnVal ? `BRN: ${brnVal}` : '',
      dobVal ? `DOB: ${dobVal}` : ''
    ].filter(Boolean).join('\n');

    console.log('[VERIFIED CAPTION BUILT]', JSON.stringify({ hasNameBn: Boolean(nameBn), hasNameEn: Boolean(nameEn), brn: brnVal, dob: dobVal, captionPreview: caption }));
    await client.sendMessage(message.from, { mimetype: m[1] || 'image/png', data: m[2], filename: 'BDRIS-eVerify-Verified.png' }, { caption });
    makeSessions.delete(session.key);
    return true;
}
const ALLOWED_MAKE_NUMBERS = new Set([
    '8801648783961',
    '8801612125046',
    '8801902420941',
    '8801842506248',
    '8801330923258',
    '8801794472920',
    '966500634986',
    '8801626418876',
    '8801931988712',
    '8801762135528',
    '8801886341564'
]);

function extractMakeCandidateDigits(message) {
    const candidates = [
        message?.from,
        message?.author,
        message?.senderId,
        message?.customerId,
        message?.participant,
        message?.id?.remote,
        message?.id?.participant,
        message?.raw?.key?.remoteJid,
        message?.raw?.key?.remoteJidAlt,
        message?.raw?.key?.participant,
        message?.raw?.key?.participantAlt
    ];
    const out = new Set();
    for (const c of candidates) {
        const raw = String(c || '').trim();
        if (!raw) continue;
        if (raw.endsWith('@g.us') || raw.endsWith('@newsletter') || raw.endsWith('status@broadcast')) continue;
        const left = raw.split('@')[0].split(':')[0];
        const digitsOnly = left.replace(/[^0-9]/g, '');
        if (digitsOnly) out.add(digitsOnly);
    }
    return [...out];
}

function isAllowedMakeSender(message) {
    if (!message) return false;
    const rawFrom = String(message?.from || '').trim();
    if (rawFrom.endsWith('@g.us')) return false;
    if (message.fromMe === true) {
        if (typeof isRecentMakeBotReply === 'function' && isRecentMakeBotReply(message)) return false;
        if (typeof isBotSelfMessage === 'function' && isBotSelfMessage(message)) return false;
        return true;
    }
    const digitsList = extractMakeCandidateDigits(message);
    for (const d of digitsList) {
        if (ALLOWED_MAKE_NUMBERS.has(d)) return true;
    }
    return false;
}

async function handleMakeCommand(message) {
    if (!message) return false;
    // Never consume replies that the bot itself just emitted.
    if (message.fromMe && isRecentMakeBotReply(message)) return false;
    if (!isAllowedMakeSender(message)) return false;

    const text = cleanText(message.body || '');

    // /cancel closes the active /make session immediately; do not start a new one.
    if (/^\/(?:cancel|বাতিল)\s*$/iu.test(text)) {
        const stopped = cancelMakeSession(makeKey(message));
        if (stopped) {
            console.log(`[MAKE SESSION CANCELLED] ${makeKey(message)}`);
            await makeReply(message, '✅ /make Session সম্পূর্ণ বাতিল হয়েছে। আবার শুরু করতে /make লিখুন।');
            return true;
        }
        return false; // Preserve the original application /Cancel handler.
    }

    // Wallet commands are independent from /make.
    if (await handleWalletCommand(message)) return true;

    const originalMatch = /^(?:\/make|\/মেইক)\s+original\s*$/iu.test(text);
    const verifiedMatch = /^\/verified\s*$/iu.test(text);
    const isMakeCommand = /^(?:\/m|\/make|\/mak|\/\u09ae\u09c7\u0987\u0995)\s*$/iu.test(text) || originalMatch || verifiedMatch;
    const key = makeKey(message);
    let session = makeSessions.get(key);
    // A new /make command must capture its quoted image exactly once below.
    // Do not pre-read it from a stale session and then read it again after resetting that session.
    let quotedPayload = !isMakeCommand && session && makeQuotedTrigger(text) ? await makeQuotedPayload(message) : {message:null,text:'',hasMedia:false};

    if (isMakeCommand) {
        const makeCost = Number(config.MAKE_WALLET_COST || 0);
        if (makeCost > 0) {
            const wallet = getWallet(message);
            if (!wallet) {
                await makeReply(message,'⛔ আপনার Wallet Account পাওয়া যায়নি। Admin-এর কাছে আগে Wallet Account খুলে Balance নিতে হবে।');
                return true;
            }
            if (Number(wallet.balance || 0) < makeCost) {
                await makeReply(message,`⛔ Wallet balance পর্যাপ্ত নয়।\nপ্রয়োজন: ৳${makeCost.toFixed(2)}\nবর্তমান: ৳${Number(wallet.balance || 0).toFixed(2)}`);
                return true;
            }
        }
        session = {
            key,
            mode: originalMatch ? 'original' : (verifiedMatch ? 'verified' : 'normal'),
            step: 'brn_dob',
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        makeSessions.set(key, session);
        // V201: /make or /mak may be sent as a reply to a BRC image or BRN+DOB text.
        // Only enter identity flow when a genuine media message or valid identity text is present.
        const commandQuoted = await makeQuotedPayload(message);
        if (session.cancelled) return true;
        const hasGenuineMedia = Boolean(commandQuoted.hasMedia && commandQuoted.message);
        const quotedHasIdentityText = !hasGenuineMedia && hasValidMakeIdentityText(commandQuoted.text);
        if (hasGenuineMedia || quotedHasIdentityText) {
            await makeReply(message, '⏳ /make কমান্ড পেয়েছি। ছবি/ইনপুট যাচাই করছি...');
            if (session.cancelled) return true;
            quotedPayload = {
                message: commandQuoted.message || null,
                text: quotedHasIdentityText ? cleanText(commandQuoted.text) : '',
                hasMedia: hasGenuineMedia,
                validQuote: Boolean(commandQuoted.validQuote)
            };
            console.log('[MAKE QUOTED START] chat=' + key + ' hasMedia=' + hasGenuineMedia + ' textLen=' + String(quotedPayload.text || '').length + ' -> identity flow');
        } else {
            quotedPayload = { message: null, text: '', hasMedia: false, validQuote: false };
            console.log('[MAKE QUOTED START] chat=' + key + ' no valid quote/media/identity -> prompting for BRN + DOB or image');
            await makeReply(message,
                (originalMatch ? '🤖 Make Original শুরু হয়েছে।\n🖼 এই mode-এ PDF Image ব্যবহার হবে না।\n\n' : verifiedMatch ? '🔎 Verified শুরু হয়েছে।\n\n' : '🤖 Make শুরু।\n\n') +
                (verifiedMatch ? 'BRC image-এ reply/quote করে /Verified দিন, অথবা ১৭ ডিজিটের জন্ম নিবন্ধন নম্বর + জন্ম তারিখ দিন।\n\n' : 'BRN + DOB একসাথে দিন, অথবা ছবি পাঠান।\n\n') +
                (verifiedMatch ? 'উদাহরণ:\n20082692061140309 17/08/2008' : 'উদাহরণ: 20082692061140309 17/08/2008')
            );
            return true;
        }
    }

    if (!session) return false;

    assertMakeSessionActive(session);
    session.updatedAt = Date.now();

    if (Date.now() - session.createdAt > 10 * 60 * 1000) {
        cancelMakeSession(key);
        await makeReply(message,'⏳ Make session শেষ হয়ে গেছে। আবার /make লিখুন।');
        return true;
    }

    try {
        // BRN + DOB must arrive together in one WhatsApp message.
        if (session.step === 'brn_dob') {
            assertMakeSessionActive(session);
            let brn='', dob='';
            const brcMediaMessage = (message?.hasMedia && String(message?.mimetype || '').toLowerCase().startsWith('image/'))
                ? message
                : ((quotedPayload?.hasMedia && quotedPayload?.message) ? quotedPayload.message : null);
            const safeQuotedIdentityText = hasValidMakeIdentityText(quotedPayload?.text) ? cleanText(quotedPayload.text) : '';
            const safeDirectText = (!isBareMakeCommandText(text) && !isUnloadedQuotePlaceholderText(text)) ? cleanText(text) : '';
            const identityTextCandidate = safeQuotedIdentityText || safeDirectText;
            if (!brcMediaMessage && !identityTextCandidate) {
                await makeReply(message,
                    (session.mode === 'verified'
                        ? 'BRC image-এ reply/quote করে /Verified দিন, অথবা ১৭ ডিজিটের জন্ম নিবন্ধন নম্বর + জন্ম তারিখ দিন।\n\nউদাহরণ:\n20082692061140309 17/08/2008'
                        : 'BRN + DOB একসাথে দিন, অথবা ছবি পাঠান।\n\nউদাহরণ: 20082692061140309 17/08/2008')
                );
                return true;
            }
            if (brcMediaMessage) {
                // Keep /Make OCR output compact: only send the extracted BRN and DOB.
                const identity=await extractMakeIdentityFromMedia(brcMediaMessage,session);
                assertMakeSessionActive(session);
                brn=identity.brn; dob=identity.dob;
                await makeReply(message,`BRN: ${brn}\nDOB: ${dob.split('-').reverse().join('/')}`);
            } else {
                const parsedIdentity = parseMakeIdentityInput(identityTextCandidate);
                brn = parsedIdentity.brn;
                dob = parsedIdentity.dob;
            }

            if (!dob) {
                await makeReply(message,'জন্ম তারিখ সঠিক নয়।\nউদাহরণ: 15/08/2000 অথবা 2000-08-15');
                return true;
            }
            session.brn = brn;
            session.dob = dob;

            // V285: Nextsoft integration removed; use BDRIS verification directly.

            const result = await makeApi('/api/init-search', { brn, dob }, session);
            assertMakeSessionActive(session);
            session.serverSessionId = result.sessionId;
            session.step = 'captcha';

            const captchaDataUrl = String(result.captchaImage || '');
            const match = captchaDataUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
            if (!match) throw new Error('Invalid CAPTCHA image data received from BDRIS server');

            if (session.mode === 'normal' || session.mode === 'verified') {
                let autoResult=await tryAutoSolveMakeCaptcha(session,captchaDataUrl);
                if(autoResult?.__autoCaptchaFailed && ['NO_RECORD','BDRIS_SERVER_ERROR','SESSION_EXPIRED'].includes(autoResult.category)) { const stop=new Error(autoResult.error); stop.code=autoResult.category==='NO_RECORD'?'BDRIS_NO_RECORD':autoResult.category==='SESSION_EXPIRED'?'SESSION_NOT_FOUND_OR_EXPIRED':'BDRIS_SEARCH_ROUTE_404'; stop.serverMessage=String(autoResult.error||''); throw stop; }
                // If OCR found an expression but BDRIS rejected/failed the submit,
                // that server-side CAPTCHA session may already be consumed. Retry
                // automatically with a fresh CAPTCHA once before falling back to
                // manual input. Never ask the user to answer an expired CAPTCHA.
                assertMakeSessionActive(session);
                if(autoResult?.__autoCaptchaFailed && autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                    console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE: CAPTCHA retry cannot restore missing parent fields');
                    throw new Error(autoResult.error);
                }
                if(autoResult?.__autoCaptchaFailed && autoResult.category==='AI_UNAVAILABLE'){
                    // No CAPTCHA submission happened: preserve this live server session.
                    console.log('[MAKE CAPTCHA] Gemini unavailable; immediate manual fallback on original CAPTCHA');
                    const manualMedia={mimetype:match[1]||'image/png',data:match[2],filename:'captcha.png'};
                    const manualCaption='🔐 Gemini পাওয়া যাচ্ছে না। বর্তমান CAPTCHA-র হিসাব/উত্তর পাঠান।';
                    rememberMakeBotReply(manualCaption);
                    await client.sendMessage(message.from,manualMedia,{caption:manualCaption});
                    return true;
                }
                if(autoResult?.__autoCaptchaFailed){
                    const maxAutoRetries = Math.max(1, Math.min(4, Number(process.env.MAKE_CAPTCHA_MAX_RETRIES || 3)));
                    let retryAttempt = 0;
                    while(autoResult?.__autoCaptchaFailed && retryAttempt < maxAutoRetries){
                        if(autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                            console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE after retry; no further CAPTCHA');
                            throw new Error(autoResult.error);
                        }
                        retryAttempt += 1;
                        console.log(`[MAKE CAPTCHA AUTO] submit failed; fetching fresh CAPTCHA for retry ${retryAttempt}/${maxAutoRetries}`);
                        const fresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=fresh.sessionId;
                        const freshUrl=String(fresh.captchaImage||'');
                        autoResult=await tryAutoSolveMakeCaptcha(session,freshUrl);
                        assertMakeSessionActive(session);
                    }
                    if(autoResult?.__autoCaptchaFailed && autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                        console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE after retry; no further CAPTCHA');
                        throw new Error(autoResult.error);
                    }
                    if(autoResult?.__autoCaptchaFailed){
                        console.log(`[MAKE CAPTCHA AUTO] automatic retry failed after ${retryAttempt} attempt(s); fetching a live CAPTCHA for manual fallback`);
                        const manualFresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=manualFresh.sessionId;
                        session.step='captcha';
                        const manualUrl=String(manualFresh.captchaImage||'');
                        const manualMatch=manualUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
                        if(!manualMatch) throw new Error('Fresh CAPTCHA image পাওয়া যায়নি');
                        const manualMedia={mimetype:manualMatch[1]||'image/png',data:manualMatch[2],filename:'captcha.png'};
                        const manualCaption=`⚠️ Auto CAPTCHA ${retryAttempt + 1}বার verify হয়নি। নতুন LIVE CAPTCHA দেওয়া হলো—শুধু এই নতুন CAPTCHA-র code/হিসাব পাঠান।`;
                        rememberMakeBotReply(manualCaption);
                        await client.sendMessage(message.from,manualMedia,{caption:manualCaption});
                        return true;
                    }
                }
                if(autoResult?.data){
                    attachVerifiedResultToSession(session, autoResult.data, 'auto-captcha-result');
                    console.log('[MAKE DATA TRANSFER]',JSON.stringify({source:'auto-captcha-result',responseHasData:Boolean(autoResult?.data),dataKeys:Object.keys(session.data||{}),nameBn:Boolean(String(session.data?.nameBn||'').trim()),nameEn:Boolean(String(session.data?.nameEn||'').trim()),brn:Boolean(String(session.data?.brn||session.brn||'').trim()),dob:Boolean(String(session.data?.dob||session.dob||'').trim()),registrationOffice:Boolean(String(session.data?.registrationOffice||session.data?.registerOfficeLocation||session.data?.upazilaPouroshavaUnion||'').trim()),allFieldsType:Array.isArray(session.data?.allFields)?'array':typeof session.data?.allFields,allFieldsCount:Array.isArray(session.data?.allFields)?session.data.allFields.length:0}));
                    if(session.cancelled) return true;
                    if(session.mode==='verified') return await finishVerifiedSession(message,session,autoResult);
                    const verified=validateMakeVerifiedData(session.data,session);
                    if(!verified.ok){
                        // submit-captcha consumes the server-side session. Re-open a fresh
                        // BDRIS session before offering manual CAPTCHA, otherwise the next
                        // answer inevitably returns "session expired".
                        console.log('[MAKE CAPTCHA AUTO] unusable verify payload; re-initializing fresh CAPTCHA session');
                        const retry=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=retry.sessionId;
                        session.step='captcha';
                        const retryUrl=String(retry.captchaImage||'');
                        const retryMatch=retryUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
                        if(!retryMatch) throw new Error('Fresh CAPTCHA image পাওয়া যায়নি');
                        const retryMedia={mimetype:retryMatch[1]||'image/png',data:retryMatch[2],filename:'captcha.png'};
                        const retryCaption='⚠️ Auto CAPTCHA verify-এ usable BDRIS result পাওয়া যায়নি। নতুন CAPTCHA দেওয়া হলো—এবার CAPTCHA-তে দেখা code/হিসাবটি পাঠান।';
                        rememberMakeBotReply(retryCaption);
                        await client.sendMessage(message.from,retryMedia,{caption:retryCaption});
                        return true;
                    }
                    session.step='address';
                    const office=session.data.registrationOffice||session.data.registerOfficeLocation||'';
                    await makeReply(message,'✅ Verify OK\n'+(office||'Registered Office পাওয়া যায়নি')+'\nঠিকানা দিন: Full Format অথবা বাংলা + English দুই লাইন।');
                    return true;
                }
            }

            const media = {
                mimetype: match[1] || 'image/png',
                data: match[2],
                filename: 'captcha.png'
            };

            const captchaCaption =
                '🔐 CAPTCHA এসেছে।\n' +
                'CAPTCHA-তে যদি 64-35 / 64+35 ধরনের হিসাব থাকে, ' +
                'সরাসরি হিসাবটিও পাঠাতে পারেন—Bot Auto Calculator দিয়ে ফল বের করে দেবে।\n' +
                'অন্যথায় CAPTCHA-তে দেখা কোডটি পাঠান।';
            rememberMakeBotReply(captchaCaption);
            await client.sendMessage(message.from, media, { caption: captchaCaption });
            return true;
        }

        if (session.step === 'captcha') {
            if (!text) {
                await makeReply(message,'CAPTCHA কোড/হিসাবটি লিখে পাঠান।');
                return true;
            }

            // Same calculator behavior as the AutoFill helper:
            // 64+35 / 64-35 (including Bangla digits) is calculated automatically.
            const captchaInput = normalizeDigits(text)
                .replace(/[×xX]/g, '*')
                .replace(/÷/g, '/')
                .replace(/\s+/g, '');

            const mathMatch = captchaInput.match(/^([0-9]+)([+\-])([0-9]+)$/);
            let captcha = captchaInput;

            if (mathMatch) {
                const a = Number(mathMatch[1]);
                const b = Number(mathMatch[3]);
                if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
                    await makeReply(message,'CAPTCHA হিসাবটি সঠিক নয়।');
                    return true;
                }
                captcha = String(
                    mathMatch[2] === '+'
                        ? a + b
                        : a - b
                );
                await makeReply(message,`🧮 Calculator: ${mathMatch[1]} ${mathMatch[2]} ${mathMatch[3]} = ${captcha}`);
            }

            const result = await makeApi('/api/submit-captcha', {
                sessionId: session.serverSessionId,
                captcha,
                captureVerified: session.mode === 'verified'
            }, session);

            attachVerifiedResultToSession(session, result, 'manual-submit-captcha');
            console.log('[MAKE DATA TRANSFER]', JSON.stringify({source:'manual-submit-captcha',responseHasData:Boolean(result?.data),dataKeys:Object.keys(session.data||{}),nameBn:Boolean(String(session.data?.nameBn||'').trim()),nameEn:Boolean(String(session.data?.nameEn||'').trim()),brn:Boolean(String(session.data?.brn||session.brn||'').trim()),dob:Boolean(String(session.data?.dob||session.dob||'').trim()),registrationOffice:Boolean(String(session.data?.registrationOffice||session.data?.registerOfficeLocation||session.data?.upazilaPouroshavaUnion||'').trim()),allFieldsType:Array.isArray(session.data?.allFields)?'array':typeof session.data?.allFields,allFieldsCount:Array.isArray(session.data?.allFields)?session.data.allFields.length:0}));

            if (session.cancelled) return true;
            if (session.mode === 'verified') return await finishVerifiedSession(message,session,result);

            if (session.mode !== 'original') {
                const verified=validateMakeVerifiedData(session.data,session);
                if(!verified.ok){
                    // The Make server consumes a CAPTCHA session on submit. Keep the
                    // WhatsApp /make session alive and issue a fresh server session.
                    const retry=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                    session.serverSessionId=retry.sessionId;
                    session.step='captcha';
                    const retryUrl=String(retry.captchaImage||'');
                    const retryMatch=retryUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
                    if(!retryMatch) throw new Error('Fresh CAPTCHA image পাওয়া যায়নি');
                    const retryMedia={mimetype:retryMatch[1]||'image/png',data:retryMatch[2],filename:'captcha.png'};
                    const retryCaption='⚠️ Verify response-এ usable BDRIS result পাওয়া যায়নি। /make session রাখা হয়েছে; নতুন CAPTCHA-টি দিন।';
                    rememberMakeBotReply(retryCaption);
                    await client.sendMessage(message.from,retryMedia,{caption:retryCaption});
                    return true;
                }
            }

            if (session.mode === 'original') {
                session.pdfImage = null;
                const d = session.data;
                const missing = Array.isArray(d.missingOnlineFields) ? d.missingOnlineFields : [];
                if (!missing.length) {
                    session.step = 'address';
                    const office = d.registrationOffice || d.registerOfficeLocation || '';
                    await makeReply(message,
                        '✅ Original Online data সম্পূর্ণ পাওয়া গেছে।\n' +
                        '✏️ কোনো edit প্রয়োজন নেই।\n' +
                        '🚫 এই mode-এ Seal/Image ব্যবহার হবে না।\n\n' +
                        `Registered Office: ${office || 'পাওয়া যায়নি'}\n\n` +
                        'এখন বাংলা ও English ঠিকানা এক মেসেজে দিন।'
                    );
                    return true;
                }
                session.step = 'original_review';
                session.originalShowPob = true;
                const review = [
                    '⚠️ Original Online data অসম্পূর্ণ। Full data নিচে দেওয়া হলো:', '',
                    `1. নাম (বাংলা): ${d.nameBn||'খালি'}`,
                    `2. Name (English): ${d.nameEn||'খালি'}`,
                    `3. পিতার নাম (বাংলা): ${d.fatherBn||'খালি'}`,
                    `4. Father Name (English): ${d.fatherEn||'খালি'}`,
                    `5. মাতার নাম (বাংলা): ${d.motherBn||'খালি'}`,
                    `6. Mother Name (English): ${d.motherEn||'খালি'}`,
                    `7. জন্মস্থান (বাংলা): ${d.pobBn||'খালি'}`,
                    `8. Place of Birth (English): ${d.pobEn||'খালি'}`,
                    `BRN: ${d.brn||session.brn||'খালি'}`,
                    `DOB: ${d.dob||session.dob||'খালি'}`, '',
                    `Missing: ${missing.join(', ')}`, '',
                    'যে field ঠিক করতে চান নম্বর দিয়ে পাঠান। উদাহরণ: 3: মোঃ করিম',
                    'সব ঠিক হলে এই message-এ যেকোনো Reaction দিন।'
                ];
                const sent = await makeReply(message, review.join('\n'));
                session.reviewMessageId = String(sent?.id?._serialized||sent?.id?.id||'');
                return true;
            }
            session.step = 'address';

            const office =
                session.data.registrationOffice ||
                session.data.registerOfficeLocation ||
                '';

            await makeReply(message,
                '✅ eVerify তথ্য পাওয়া গেছে।\n\n' +
                `Registered Office: ${office || 'পাওয়া যায়নি'}\n\n` +
                'এখন Full Format অথবা বাংলা + English দুই লাইনের ঠিকানা দিন।\n\n' +
                'উদাহরণ:\n' +
                'বাংলা: বাড়ি, গ্রাম, পোস্ট অফিস, জোন-০৩\n' +
                'English: House, Village, Post Office, Zon-03'
            );
            return true;
        }

        if (session.step === 'original_review') {
            const map={1:'nameBn',2:'nameEn',3:'fatherBn',4:'fatherEn',5:'motherBn',6:'motherEn',7:'pobBn',8:'pobEn'};
            let changed=0;
            for(const line of String(text||'').split(/\n+/)){
                const m=line.trim().match(/^(\d)\s*[::=-]\s*(.+)$/);
                if(!m)continue;
                const field=map[Number(m[1])];
                if(!field)continue;
                session.data[field]=String(m[2]).trim(); changed++;
            }
            if(!changed){ await makeReply(message,'⚠️ Edit করতে `3: নতুন নাম` এভাবে পাঠান, অথবা review message-এ Reaction দিন।'); return true; }
            const d=session.data;
            const editedReview = await makeReply(message,'✅ Edit নেওয়া হয়েছে। Full data:\n\n'+
                `1. নাম (বাংলা): ${d.nameBn||'খালি'}\n2. Name (English): ${d.nameEn||'খালি'}\n`+
                `3. পিতার নাম (বাংলা): ${d.fatherBn||'খালি'}\n4. Father Name (English): ${d.fatherEn||'খালি'}\n`+
                `5. মাতার নাম (বাংলা): ${d.motherBn||'খালি'}\n6. Mother Name (English): ${d.motherEn||'খালি'}\n`+
                `7. জন্মস্থান (বাংলা): ${d.pobBn||'খালি'}\n8. Place of Birth (English): ${d.pobEn||'খালি'}`+
                '\n\nআর edit থাকলে পাঠান; শেষ হলে এই message-এ যেকোনো Reaction দিন।');
            session.reviewMessageId=String(editedReview?.id?._serialized||editedReview?.id?.id||'');
            return true;
        }

        // Both addresses must arrive together. The pasted address is also used
        // for Zone-based PDF image selection.
        if (session.step === 'address_choice') {
            const n=Number(normalizeDigits(text).match(/[12]/)?.[0]||0);
            if(!n || !session.addressChoices?.[n-1]){ await makeReply(message,'ঠিকানার জন্য 1 অথবা 2 পাঠান।'); return true; }
            const picked=session.addressChoices[n-1]; session.addressBn=picked.addressBn; session.addressEn=picked.addressEn; session.step='address';
        }
        if (session.step === 'address') {
            const directAddressInput = String(text || '');
            const hasDirectBilingualAddress = isBilingualMakeAddressInput(directAddressInput);
            const addressInput = selectMakeAddressInput(directAddressInput, quotedPayload.text);
            if (!addressInput && !session.addressBn) {
                await makeReply(message,'Full Format অথবা বাংলা + English দুই লাইনের ঠিকানা দিন।');
                return true;
            }

            let addressBn=session.addressBn||'', addressEn=session.addressEn||''; session.addressBn=''; session.addressEn='';
            const mentionDriven = !hasDirectBilingualAddress &&
                !!(quotedPayload.message || (Array.isArray(message.mentionedIds) && message.mentionedIds.length) || /@[0-9]{5,}/u.test(text));
            const inputClass=mentionDriven ? 'FULL_FORMAT' : classifyMakeAddressInput(addressInput);
            console.log(`[MAKE ADDRESS CLASSIFIER] ${inputClass} mentionDriven=${mentionDriven}`);
            if(!addressBn && inputClass==='FULL_FORMAT'){
                let choices=[];
                try { choices=await extractMakeAddressesByGemini(addressInput); }
                catch(e){
                    console.log('[MAKE FULL FORMAT] GEMINI_CALL_FAILED:',e.message);
                    const localFallback = parseFullFormatAddressDeterministic(addressInput);
                    if (localFallback.length > 0) {
                        console.log('[MAKE FULL FORMAT] DETERMINISTIC_ADDRESS_FALLBACK_USED', JSON.stringify(localFallback));
                        choices = localFallback;
                    } else {
                        await makeReply(message,'❌ ADDRESS_AI_ERROR: Full Format ঠিকানা তৈরি হয়নি।\nকারণ: '+String(e?.message||e)+'\nGemini / Groq API Key, Quota, Network এবং CMD log পরীক্ষা করুন; তারপর একই Full Format আবার পাঠান।');
                        return true;
                    }
                }
                if(choices.length>1){
                    session.addressChoices=choices; session.step='address_choice';
                    await makeReply(message,'📍 Full Format-এ ২টি আলাদা ঠিকানা পাওয়া গেছে। কোন ঠিকানা দিয়ে PDF করবেন?\n\n1) '+choices[0].addressBn+'\n'+choices[0].addressEn+'\n\n2) '+choices[1].addressBn+'\n'+choices[1].addressEn+'\n\nশুধু 1 অথবা 2 পাঠান।');
                    return true;
                }
                if(choices.length===1){ addressBn=choices[0].addressBn; addressEn=choices[0].addressEn; }
                else {
                    await makeReply(message,'⚠️ Gemini ঠিকানা পড়েছে, কিন্তু valid বাংলা + English address pair ফেরত দেয়নি।\n\nCMD-তে GEMINI_PARSED_ADDRESS এবং ADDRESS_REJECT_REASON দেখা যাবে।');
                    return true;
                }
            } else if(!addressBn || !addressEn){
                // Legacy parser is ONLY for address-only input. Never feed a FULL_FORMAT here.
                const parsed=splitMakeAddresses(addressInput); addressBn=parsed.addressBn; addressEn=parsed.addressEn;
            }

            if (!addressBn || !addressEn) {
                await makeReply(message,
                    '⚠️ বাংলা ও English ঠিকানা এক মেসেজে দিতে হবে।\n\n' +
                    'উদাহরণ:\n' +
                    'বাংলা: বাড়ি, গ্রাম, পোস্ট অফিস, জোন-০৩\n' +
                    'English: House, Village, Post Office, Zon-03'
                );
                return true;
            }

            ({addressBn,addressEn}=ensureMakeVillageLabels(addressBn,addressEn,addressInput));
            const checkedAddress=validateMakeAddressPair(addressBn,addressEn);
            if(!checkedAddress.ok){
                await makeReply(message,'⚠️ ঠিকানা BN/EN mapping সঠিক নয়। PDF তৈরি বন্ধ রাখা হয়েছে।\n'+checkedAddress.problems.map(x=>'• '+x).join('\n')+'\n\nবাংলা address শুধু বাংলা এবং English address শুধু English-এ দিন।');
                return true;
            }
            addressBn=checkedAddress.addressBn; addressEn=checkedAddress.addressEn;

            const verified=validateMakeVerifiedData(session.data,session);
            if(!verified.ok){
                await makeReply(message,'⚠️ Verified BRC data অসম্পূর্ণ, তাই PDF তৈরি করা হয়নি।\nMissing: '+verified.missing.join(', ')+'\n\nপুরোনো Make validation অনুযায়ী required data সম্পূর্ণ না হওয়া পর্যন্ত PDF হবে না।');
                return true;
            }

            session.addressBn = addressBn;
            session.addressEn = addressEn;

            // V201: preserve the original two-line address behaviour: no reaction,
            // generate immediately. Reaction choices are ONLY for FULL_FORMAT input.
            if(inputClass!=='FULL_FORMAT'){
                console.log('[MAKE ADDRESS] LEGACY_TWO_LINE -> direct PDF (no reaction)');
                session.step='address_generating';
                await finalizeMakeAddressPdf(session,message,{reactionConfirmed:false});
                return true;
            }

            const plainBn=makeAddressWithoutLabels(addressBn), plainEn=makeAddressWithoutLabels(addressEn);
            const labeled='📍 PDF ঠিকানা যাচাই করুন — লেবেলসহ:\n\nবাংলা: '+addressBn+'\nEnglish: '+addressEn+'\n\nএই ঠিকানাটি চাইলে এই message-এ যেকোনো emoji Reaction দিন ðŸ˜€ðŸ˜‰ðŸ˜˜😜';
            const plain='📍 PDF ঠিকানা যাচাই করুন — লেবেল ছাড়া:\n\nবাংলা: '+plainBn+'\nEnglish: '+plainEn+'\n\nএই ঠিকানাটি চাইলে এই message-এ যেকোনো emoji Reaction দিন ðŸ˜€ðŸ˜‰ðŸ˜˜😜';
            const sentLabeled=await makeReply(message,labeled);
            const sentPlain=await makeReply(message,plain);
            session.addressReviewChoices={
                labeled:{id:String(sentLabeled?.id?._serialized||sentLabeled?.id?.id||''),addressBn,addressEn},
                plain:{id:String(sentPlain?.id?._serialized||sentPlain?.id?.id||''),addressBn:plainBn,addressEn:plainEn}
            };
            session.addressReviewMessageId=session.addressReviewChoices.labeled.id;
            session.step='address_review'; session.updatedAt=Date.now();
            return true;
        }
    } catch (error) {
        if (session?.cancelled || error?.code === 'MAKE_SESSION_CANCELLED') return true;
        console.log('❌ /make flow error:', error?.message || error);
        if (makeSessions.get(key) === session) makeSessions.delete(key);
        const rawErrMsg = String(error?.serverMessage || error?.message || 'Server error');
        const cleanErrMsg = rawErrMsg
            .replace(/^MAKE_SERVER_HTTP_ERROR:\s*\d+\s*[A-Za-z\s]*\.\s*/i, '')
            .replace(/^MAKE_SERVER_(?:TIMEOUT|CONNECTION_ERROR):\s*/i, '')
            .trim();
        const isBdrisOutage = ['BDRIS_SERVER_ERROR','BDRIS_SEARCH_ROUTE_404','SESSION_NOT_FOUND_OR_EXPIRED'].includes(String(error?.code||'')) || /BDRIS মূল সার্ভার|\/UBRNVerification\/Search.*HTTP 404|BDRIS returned HTTP (?:404|5\d\d)/i.test(cleanErrMsg);
        const userErrorText = isBdrisOutage
            ? `⚠️ BDRIS মূল সার্ভারে সাময়িক সমস্যা হচ্ছে।\n${cleanErrMsg || rawErrMsg}\n\n🔗 BDRIS সার্ভার নিজে পরীক্ষা করুন: https://everify.bdris.gov.bd/UBRNVerification/Search

সার্ভার ঠিক হলে আবার চেষ্টা করবেন। এখন অপেক্ষা করুন; এই মুহূর্তে নতুন করে /make শুরু করার প্রয়োজন নেই।`
            : String(error?.code||'') === 'BDRIS_NO_RECORD'
                ? `ℹ️ No Record: ${cleanErrMsg || rawErrMsg}\n\nBRN ও DOB মিলিয়ে নিশ্চিত হয়ে প্রয়োজন হলে পরে আবার চেষ্টা করুন।`
                : `❌ কাজটি সম্পন্ন হয়নি।\n${cleanErrMsg || rawErrMsg}\n\nআবার শুরু করতে /make লিখুন.`;
        await makeReply(message,userErrorText).catch(() => {});
        return true;
    }

    return false;
}

function cleanText(text) {
    return String(text || '')
        .replace(/\r/g, '')
        .trim();
}

function toBanglaDigits(value) {
    const english = '0123456789';
    const bangla = '০১২৩৪৫৬৭৮৯';
    return String(value ?? '').replace(/[0-9]/g, d => bangla[english.indexOf(d)]);
}

function normalizeDigits(text) {
    return normalizeMakeDigits(text);
}

function normalizeText(text) {
    return normalizeDigits(text)
        .toLowerCase()
        .replace(/[‐‑‒–—]/g, '-')
        .replace(/\s+/g, ' ')
        .replace(/\s*-\s*/g, '-')
        .trim();
}

function cleanNumber(number) {
    return String(number || '').replace(/\D/g, '');
}

function numberId(number) {
    return `${cleanNumber(number)}@c.us`;
}

function getSender(message) {
    return message.author || message.from;
}

function pendingKey(message) {
    return `${message.from}::${getSender(message)}`;
}


// ============================================================
// NOTICE BROADCAST
// ============================================================
// Office sends /নোটিশ -> bot asks for notice text -> next text is
// broadcast only to the nine configured NOTICE_RECIPIENTS.
const noticeDrafts = new Map();

function canonicalNumberForConfig(value) {
    const n = cleanNumber(String(value || '').split('@')[0]);
    if (!n) return '';
    if (/^01\d{9}$/.test(n)) return `88${n}`;
    return n.startsWith('88') ? n : n;
}

function isBotSelfMessage(message) {
    // IMPORTANT: fromMe=true can mean either a human message typed by the owner
    // or an automatic reply emitted by this bot. Only suppress messages that the
    // transport positively identifies as generated by this running bot.
    return !!message?.botGenerated;
}

async function isNoticeAuthorizedSender(message) {
    const incomingRaw = String(getSender(message) || message?.from || '').trim();
    const incoming = canonicalNumberForConfig(incomingRaw);

    const matchesConfigured = (value, configured) => {
        const raw = String(value || '').trim();
        const cfg = String(configured || '').trim();
        if (!raw || !cfg) return false;
        if (raw === cfg) return true;
        return canonicalNumberForConfig(raw) === canonicalNumberForConfig(cfg);
    };

    // First accept explicit Office phone numbers and known WhatsApp IDs.
    // This is important because WhatsApp Web can expose a phone contact as
    // an opaque @lid instead of the phone number.
    for (const office of getOffices()) {
        const ids = Array.isArray(office?.whatsappIds) ? office.whatsappIds : [];
        const officeNumber = String(office?.number || '').trim();
        const configured = [...ids, officeNumber].filter(Boolean);
        if (configured.some(id => matchesConfigured(incomingRaw, id))) return true;
    }

    const authorized = [
        ...(config.NOTICE_AUTHORIZED_SENDERS || []),
        ...(config.NOTICE_AUTHORIZED_SENDER_IDS || [])
    ];
    if (authorized.some(id => matchesConfigured(incomingRaw, id))) return true;

    // Fallback for Office accounts represented by @lid. Resolve the LID to
    // its contact phone number before rejecting /নোটিশ.
    if (String(incomingRaw).endsWith('@lid')) {
        try {
            const contact = await message.getContact();
            const candidates = [
                contact?.number,
                contact?.id?.user,
                contact?.phone,
                contact?.formattedName
            ].filter(Boolean).map(String);

            for (const candidate of candidates) {
                const normalizedCandidate = canonicalNumberForConfig(candidate);
                for (const office of getOffices()) {
                    const officeNumber = String(office?.number || '').trim();
                    if (officeNumber && normalizedCandidate === canonicalNumberForConfig(officeNumber)) {
                        console.log(`🔐 NOTICE OFFICE LID RESOLVED → ${incomingRaw} → ${officeNumber}`);
                        return true;
                    }
                }
                if (authorized.some(id => canonicalNumberForConfig(candidate) === canonicalNumberForConfig(id))) {
                    console.log(`🔐 NOTICE AUTHORIZED LID RESOLVED → ${incomingRaw} → ${candidate}`);
                    return true;
                }
            }
        } catch (e) {
            console.log(`⚠️ NOTICE LID CONTACT RESOLVE FAILED → ${incomingRaw} → ${e?.message || e}`);
        }
    }

    return false;
}

function noticeSessionKey(message) {
    return canonicalNumberForConfig(getSender(message) || message?.from);
}

function noticeDraftKeysForMessage(message, isSelf = false) {
    const senderNum = canonicalNumberForConfig(getSender(message) || message?.from || 'BOT') || String(message?.from || 'BOT').trim();
    const baseKey = noticeSessionKey(message);
    if (isSelf) {
        return [`SELF:${senderNum}`, 'SELF:BOT', baseKey].filter(Boolean);
    }
    return [baseKey].filter(Boolean);
}

function hasActiveNoticeDraft(message, isSelf = false) {
    const keys = noticeDraftKeysForMessage(message, isSelf);
    return keys.some(k => noticeDrafts.has(k));
}

async function handleNoticeCommand(message) {
    const isSelf = Boolean(message?.fromMe) || isBotSelfMessage(message);
    if (!isSelf && !(await isNoticeAuthorizedSender(message))) return false;

    const text = cleanText(message.body);
    const keys = noticeDraftKeysForMessage(message, isSelf);
    const primaryKey = keys[0] || noticeSessionKey(message);

    if (/^\/\s*(?:notice|নোটিশ)\s*$/iu.test(text)) {
        noticeDrafts.set(primaryKey, { createdAt: Date.now(), source: message.from });
        await message.reply('📝 নোটিশ লিখুন বা Paste করুন।');
        console.log(`📢 NOTICE INPUT OPENED → ${primaryKey}`);
        return true;
    }

    const matchedKey = keys.find(k => noticeDrafts.has(k));
    if (!matchedKey) return false;
    if (!text) return true;

    // Notice recipients are the explicitly configured customer list.
    // Do not derive recipients from caseStore: a customer may have no
    // completed case yet, and that must never reduce a Zone's notice list.
    const recipients = [...new Set((config.NOTICE_RECIPIENTS || [])
        .map(v => String(v || '').trim())
        .filter(Boolean))];

    let sent = 0;
    for (const recipient of recipients) {
        try {
            const rawRecipient = String(recipient).trim();
            if (!rawRecipient) continue;

            // Preserve WhatsApp @lid/@c.us IDs. Only plain phone numbers get @c.us.
            const target = rawRecipient.includes('@')
                ? rawRecipient
                : `${canonicalNumberForConfig(rawRecipient)}@c.us`;
            await client.sendMessage(target, text);
            sent++;
            console.log(`✅ NOTICE SENT → ${rawRecipient}`);
        } catch (error) {
            console.log(`❌ NOTICE SEND FAILED → ${recipient}: ${error?.message || error}`);
        }
    }

    for (const k of keys) noticeDrafts.delete(k);
    await message.reply(`✅ নোটিশ ${sent}/${recipients.length} জন Customer-এর কাছে পাঠানো হয়েছে।`);
    console.log(`📢 NOTICE BROADCAST COMPLETE → ${sent}/${recipients.length}`);
    return true;
}

async function isReplyToMessage(message, targetMessageId) {
    if (!targetMessageId) return false;

    try {
        if (message.hasQuotedMsg) {
            const quoted = await message.getQuotedMessage();
            if (quoted && quoted.id && quoted.id._serialized === targetMessageId) {
                return true;
            }
        }
    } catch (e) {
        console.log('⚠️ quoted-message check error:', e.message);
    }

    return false;
}

function isSameConversation(message, app) {
    if (!app) return false;

    const messageGroup = canonicalGroupId(message);
    const appGroup = String(app.groupId || app.source || '');

    const messageCustomer = canonicalCustomerId(message);
    const appCustomer = String(app.customerId || app.sender || '');

    if (
        messageCustomer &&
        appCustomer &&
        messageCustomer === appCustomer
    ) {
        if (!messageGroup || !appGroup || messageGroup === appGroup) {
            return true;
        }
    }

    return (
        String(app.source || '') === String(message.from || '') &&
        String(app.sender || '') === String(getSender(message) || '')
    );
}

function isUsableName(name) {
    if (!name) return false;
    const n = cleanText(name);
    if (n.length < 2) return false;
    if (/^(?:no|none|na|n\/a)$/i.test(n)) return false;
    return /[\u0980-\u09ffA-Za-z]/.test(n);
}

function missingApplicationFields(app, options = {}) {
    const missing = [];

    if (!app.applicationNumber) missing.push('আবেদন নম্বর');
    if (!isUsableName(app.name)) missing.push('নাম');
    if (!app.birthDate) missing.push('জন্ম তারিখ');
    if (!options.skipOffice && (!app.officeName || !app.target)) missing.push('অফিস');

    return missing;
}

async function askMissingFields(message, missing) {
    if (!missing.length) return null;

    // Do not repeat the same missing-field request for duplicate/retry text.
    // A new prompt is allowed only after one of the missing fields changes.
    const app = getCustomerApplications(message, { activeOnly: true })[0];
    const signature = missing.slice().sort().join('|');
    if (app && app.lastMissingPromptSignature === signature) return app.missingPromptId || null;

    const lines = missing.map((x, i) => `${i + 1}️⃣ ${x}`).join('\n');

    try {
        const reply = await message.reply(
            `⚠️ এখনো দরকার:\n${lines}\n\n` +
            `উপরের তথ্য এই মেসেজের Reply দিয়ে দিন।`
        );

        const id = reply && reply.id ? reply.id._serialized : null;
        if (app) {
            app.lastMissingPromptSignature = signature;
            app.missingPromptId = id;
        }
        return id;
    } catch (e) {
        console.log('❌ Missing-field prompt error:', e.message);
        return null;
    }
}

function todayKey(sender) {
    const date = new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Dhaka'
    });
    return `${date}:${sender}`;
}

function increaseFormatDailyCount() {
    const date = new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Dhaka'
    });
    const count = (formatDailyCounts.get(date) || 0) + 1;
    formatDailyCounts.set(date, count);
    return count;
}

function increaseDailyCount(sender) {
    const key = todayKey(sender);
    const count = (dailyCounts.get(key) || 0) + 1;
    dailyCounts.set(key, count);
    return count;
}


function serialEmojiDigits(value) {
    const digits = Array.from({length:10}, (_, n) => String.fromCodePoint(0x30+n, 0xFE0F, 0x20E3));
    return String(Math.max(0, Math.trunc(Number(value) || 0))).split('').map(ch => digits[Number(ch)] || ch).join('');
}

function officeSerialKey(target) {
  // Explicit ID mapping takes priority.
  if (typeof target === "string" && USER_OFFICE_ID_MAPPING[target]) {
    return USER_OFFICE_ID_MAPPING[target];
  }

    const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
    return `${date}:${cleanNumber(target)}`;
}

function normalizeOfficeCounterKey(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'OFFICE';
    const zoneMatch = s.match(/(?:অঞ্চল|zone|zon)\s*[-–—:：]?\s*([০-৯0-9]+)/i);
    if (zoneMatch) {
        const digits = String(zoneMatch[1] || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).padStart(2, '0');
        return `ZONE_${digits}`;
    }
    return s;
}
function nextOfficeSerial(target) {
    const key = normalizeOfficeCounterKey(target);
    if (!key) throw new Error('Office serial requires Office ID/target');
    // Persistent counter shared by V5.6 and V153 through identity_counts.json.
    if (typeof identityCounts.incrementDailyPersistent === 'function') {
        return identityCounts.incrementDailyPersistent('OFFICE_APPLICATION_SERIAL', key, 'GLOBAL');
    }
    return identityCounts.increment('OFFICE_APPLICATION_SERIAL', key, 'GLOBAL');
}
function resolveCustomerOfficeSerialScope(app, message) {
    const rawOffice = app?.officeId || app?.office || app?.target || app?.officeTarget || '';
    const cleaned = String(rawOffice || '').trim();
    if (!cleaned) return 'GLOBAL';
    if (typeof normalizeOfficeCounterKey === 'function') {
        const norm = String(normalizeOfficeCounterKey(cleaned) || '').trim();
        if (norm && norm !== 'OFFICE') return norm;
    }
    return cleaned;
}
function nextCustomerApplicationSerial(customerId, officeScope = 'GLOBAL') {
    const id = String(customerId || '').trim();
    if (!id) throw new Error('Customer serial requires WhatsApp sender ID');
    const scope = String(officeScope || 'GLOBAL').trim() || 'GLOBAL';
    if (typeof identityCounts.incrementDailyPersistent === 'function') {
        return identityCounts.incrementDailyPersistent('CUSTOMER_APPLICATION_SERIAL', id, scope);
    }
    return identityCounts.increment('CUSTOMER_APPLICATION_SERIAL', id, scope);
}
function increaseOfficeSubmissionCount(target) {
    const key = officeSerialKey(target);
    const count = (officeSubmissionCounts.get(key) || 0) + 1;
    officeSubmissionCounts.set(key, count);
    return count;
}

function increaseSubmissionCount(sender) {
    const key = todayKey(sender);
    const count = (submissionCounts.get(key) || 0) + 1;
    submissionCounts.set(key, count);
    return count;
}

function countMessageIdentity(message, type, extra='') {
    if (!message) return 0;
    const groupId = canonicalGroupId(message);
    const personalId = canonicalCustomerId(message);
    const id = type === 'GROUP' ? groupId : personalId;
    if (!id) return 0;
    const n=identityCounts.increment(type, id, extra);
    const workType=type==='APPLICATION_GROUP'||type==='APPLICATION_PERSONAL'?'application':(type==='GROUP'||type==='PERSONAL'?'document':'');
    if(workType) deliveryAccounting.add({type:'work',workType,customerJid:id,reference:String(extra||'')});
    return n;
}

function serialEmoji(count) {
    const map = ['0️⃣','1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣'];
    return map[count] || `🔢 ${count}`;
}

function getOffices() {
    const offices = config.OFFICES;
    if (Array.isArray(offices)) return offices;
    if (offices && typeof offices === 'object') return Object.values(offices);
    return [];
}

function isAllowedWorkGroup(from) {
    const allowed = [
        ...(config.WORK_GROUP_IDS || []),
        config.MAIN_GROUP_ID
    ].filter(Boolean);
    return [...new Set(allowed)].includes(String(from || ''));
}

// ============================================================
// APPLICATION PARSERS
// ============================================================

function extractApplicationNumber(text) {
    const normalized = normalizeDigits(text);
    const compactNine = '(?:2[\\s-]?)(?:[0-9][\\s-]?){8}';
    const patterns = [
        new RegExp(`আবেদন(?:পত্র|পত্রের)?\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[::=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`আবেদন\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[::=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`অ্যাপ্লিকেশন\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[::=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`application\\s*(?:no|number|id|code)\\s*[::=\-]?\\s*(${compactNine})`, 'i')
    ];
    for (const pattern of patterns) {
        const m = normalized.match(pattern);
        if (m) {
            const digits = m[1].replace(/[\s-]/g, '');
            if (digits.length === 9 && digits.startsWith('2')) return digits;
        }
    }
    const standalone = normalized.match(/(^|[^\d])(2[0-9]{8})(?!\d)/);
    if (standalone) return standalone[2];
    return null;
}

function extractBirthDate(text) {
    // V5 applicant DOB parser: label-first, Bengali/English digits and months,
    // OCR separators, and strict calendar validation. Dates labelled as
    // application/registration/issue/delivery/timestamp are never DOBs.
    const raw = normalizeDigits(cleanText(String(text || '')).replace(/\r/g, '\n'));
    if (!raw.trim()) return null;
    const lines = raw.split('\n').map(x => x.trim()).filter(Boolean);
    const dobLabel = /(?:^|[★☆*♦◆◾▪ï¸ðŸŽ‚ðŸ“…\s])(?:জন্ম\s*তারিখ|জন্মতারিখ|জন্মের\s*তারিখ|জন্ম\s*তাং|জন্মতাং|জন্ম\s*সাল|জন্মসাল|date\s*of\s*birth|date\s*off\s*birth|birth\s*date|birthdate|person\s*birth\s*date|d\s*\.\s*o\s*\.\s*b\.?|dob(?:\s*date)?)(?:\s*[★☆*♦◆◾▪ï¸ðŸŽ‚ðŸ“…]*)\s*[::=\-]?/i;
    const excluded = /(?:আবেদন\s*(?:তারিখ|দাখিল)|application\s*date|submitted\s*on|submission\s*date|registration\s*date|নিবন্ধন\s*তারিখ|issue\s*date|date\s*of\s*issue|ইস্যু\s*তারিখ|delivery\s*date|ডেলিভারি\s*তারিখ|timestamp|সময়|সময়)/i;
    const dateToken = /(?:\b(?:18|19|20|21)\d{2}\s*[\/\.\-]{1,3}\s*\d{1,2}\s*[\/\.\-]{1,3}\s*\d{1,2}\b|\b\d{1,2}\s*[\/\.\-]{1,3}\s*\d{1,2}\s*[\/\.\-]{1,3}\s*(?:18|19|20|21)\d{2}\b|\b\d{1,2}\s+[A-Za-z\u0980-\u09ff]+\s*-?\s*(?:18|19|20|21)\d{2}\b|\b[A-Za-z\u0980-\u09ff]+\s+\d{1,2},?\s*(?:18|19|20|21)\d{2}\b|(?<!\d)\d{8}(?!\d))/i;
    const tryDate = value => {
        const candidate = String(value || '').match(dateToken);
        if (!candidate) return null;
        // Normalize repeated separators for applicant chat text only. The shared
        // office matcher/OCR pipeline remains unchanged.
        const applicantDate = candidate[0].replace(/([/.\-])\1{1,}/g, '$1');
        const normalized = officeMatcher.normalizeBirthDate(applicantDate);
        if (!normalized) return null;
        const [year, month, day] = normalized.split('-');
        return `${day}/${month}/${year}`;
    };
    // Explicit DOB labels have priority. BRN (17 digits) and NID (10/13 digits)
    // are not date candidates; only a valid date token after the label is used.
    for (const line of lines) {
        if (!dobLabel.test(line) || excluded.test(line)) continue;
        const value = line.replace(dobLabel, ' ').replace(/\b(?:ইং|english|বাংলা)\b/ig, ' ');
        const found = tryDate(value);
        if (found) return found;
        // Some chats put the DOB value on the immediately following line.
        const idx = lines.indexOf(line);
        if (idx >= 0 && lines[idx + 1] && !excluded.test(lines[idx + 1])) {
            const next = tryDate(lines[idx + 1]);
            if (next) return next;
        }
    }
    // Label-free DOB is only a fallback for a single unambiguous date in the
    // application message. Never pick among multiple dates without a label.
    const candidates = [];
    for (const line of lines) {
        if (excluded.test(line) || /\b(?:brn|birth\s*(?:registration|c\.?\s*no)|nid|application\s*(?:no|number|date))\b|জন্ম\s*নিবন্ধন|নিবন্ধন\s*(?:নম্বর|নাম্বার)/i.test(line)) continue;
        const found = tryDate(line);
        if (found && !candidates.includes(found)) candidates.push(found);
    }
    return candidates.length === 1 ? candidates[0] : null;
}

function extractName(text) {
    const raw = cleanText(String(text || '')).replace(/\r/g, '\n');
    const lines = raw.split('\n').map(x => x.trim()).filter(Boolean);
    // Main applicant/child name labels only. Father/Mother labels are
    // deliberately excluded so a parent's name is never saved as applicant.
    const labelled = /^(?:[★☆*♦◆◾▪ï¸ðŸŽ‚ðŸ“…\s]*)(?:আবেদনকারীর\s*নাম|শিশুর\s*নাম|সন্তানের\s*নাম|নিবন্ধিত\s*ব্যক্তির\s*নাম|নাম\s*(?:বাংলায়|বাংলায়|বাংলা|ইংরেজিতে|ইংরেজি)|নিজের\s*নাম|ব্যক্তির\s*নাম|applicant'?s?\s*name|applicant\s*name|child'?s\s*name|name\s*of\s*(?:child|applicant)|full\s*name|name)\s*[:ঃ=\-]\s*(.+)$/i;
    const blocked = /^(?:পিতা|পিতার|বাবার|মাতা|মাতার|মায়ের|মায়ের|father'?s?|fathers|mother'?s?|mothers|farhers|dathers|পিতার\s*তথ্য|মাতার\s*তথ্য)\b/i;
    const noise = /^(?:আবেদন|application|নম্বর|অফিস|office|কার্যালয়|কার্যালয়ের|জন্ম|date|dob|পিতা|পিতার|মাতা|মাতার|father|mother|brn|nid|পিতার\s*তথ্য|মাতার\s*তথ্য)/i;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].replace(/^[★☆*♦◆◾▪ï¸ðŸŽ‚ðŸ“…\s]+/, '').trim();
        if (blocked.test(line)) continue;
        const m = line.match(labelled);
        if (m && isUsableName(m[1]) && !noise.test(m[1])) return m[1].trim();
        // Name: may be on the line after the label.
        if (/^(?:নাম|name|applicant'?s?\s*name|child'?s\s*name)\s*[:ঃ=\-]?\s*$/i.test(line) && !blocked.test(lines[i-1] || '')) {
            const next = lines[i + 1] || '';
            if (isUsableName(next) && !noise.test(next) && !/\d{4}/.test(next)) return next.trim();
        }
    }
    // Preserve conservative legacy fallback, but reject parent/metadata lines.
    const officeRe = /(?:^|\s)(?:zon|zone|জোন|জন|জুন|অঞ্চল)\s*[- ]?\s*(?:0?[0-9]|০?[০-৯]{1,2})(?:\s|$)/iu;
    for (const line of lines) {
        if (blocked.test(line) || noise.test(line)) continue;
        if (/^(?:★|♦|◾|▪️|🎂|📅)?\s*(?:DOB|Date\s*of\s*Birth|জন্ম\s*তারিখ)/i.test(line)) continue;
        if (/\b(?:application\s*(?:no|number|date)|registration\s*date|issue\s*date|delivery\s*date)\b/i.test(line)) continue;
        let candidate = line.replace(/^[★☆*♦◆◾▪ï¸ðŸŽ‚ðŸ“…\s]+/, '');
        candidate = candidate.replace(/(?:অফিস|office|কার্যালয়|কার্যালয়ের নাম)\s*[:ঃ=\-]?\s*[^\n,|]+/iu, ' ');
        candidate = candidate.replace(officeRe, ' ').replace(/\s+/g, ' ').trim();
        if (isUsableName(candidate) && !/^\d+$/.test(normalizeDigits(candidate)) && !/\d{8,}/.test(normalizeDigits(candidate))) return candidate;
    }
    return null;
}


// ============================================================
// TEXT -> JSON CONVERTER
// ============================================================

function isJsonConvertRequest(text) {
    const t = normalizeText(text);
    return (
        /^\/json(?:\s|$)/i.test(text) ||
        /^json\s*(?:convert|format|to\s*json)\s*[::]?/i.test(text) ||
        /^json\s*[::]/i.test(text) ||
        /^(?:json|জেসন)\s*(?:কর|কনভার্ট|convert)/i.test(text)
    );
}

function jsonConvertPayload(text) {
    return cleanText(text)
        .replace(/^\/json\s*/i, '')
        .replace(/^json\s*(?:convert|format|to\s*json)\s*[::]?\s*/i, '')
        .replace(/^json\s*[::]\s*/i, '')
        .replace(/^(?:json|জেসন)\s*(?:কর|কনভার্ট|convert)\s*[::]?\s*/i, '')
        .trim();
}

function getJsonAddressPresets() {
    return Array.isArray(config.JSON_ADDRESS_PRESETS) ? config.JSON_ADDRESS_PRESETS : [];
}

function getJsonAddressPreset(id) {
    const key = normalizeDigits(String(id || '')).trim();
    return getJsonAddressPresets().find(p => String(p.id) === key) || null;
}

function jsonAddressSelectionKey(message) {
    return `${message.from}::${getSender(message)}`;
}

function isJsonAddressMenuRequest(text) {
    const t = normalizeText(text);
    return /^(?:\/jsonaddress|\/jsonaddr|\/address|json\s+address|ঠিকানা\s+(?:json|লিস্ট|সিলেক্ট))/i.test(t);
}

function formatJsonAddressMenu() {
    const presets = getJsonAddressPresets();
    if (!presets.length) return '⚠️ কোনো JSON ঠিকানা preset সেট করা নেই। config.js-এর JSON_ADDRESS_PRESETS-এ ঠিকানা দিন।';
    const lines = ['📍 JSON ঠিকানা নির্বাচন করুন:', ''];
    for (const p of presets) {
        lines.push(`${p.id}️⃣ ${p.name}`);
    }
    lines.push('', 'যে নম্বরটি চান সেটি Reply করে দিন।');
    return lines.join('\n');
}

async function handleJsonAddressMenu(message) {
    if (!isJsonAddressMenuRequest(message.body || '')) return false;
    const presets = getJsonAddressPresets();
    if (presets.length) jsonAddressSelections.set(jsonAddressSelectionKey(message), '__PENDING__');
    await message.reply(formatJsonAddressMenu());
    return true;
}

async function handleJsonAddressSelection(message) {
    const raw = cleanText(message.body || '');
    if (!/^\d{1,2}$/.test(normalizeDigits(raw))) return false;
    const preset = getJsonAddressPreset(normalizeDigits(raw));
    if (!preset) return false;

    // Only a pending menu selection should consume a bare number.
    const key = jsonAddressSelectionKey(message);
    if (!jsonAddressSelections.has(key)) {
        // Allow direct selection after /jsonaddress in a short-lived workflow.
        // If there is no menu request, do not hijack normal numeric messages.
        return false;
    }
    jsonAddressSelections.set(key, preset.id);
    await message.reply(`✅ ${preset.name} নির্বাচন হয়েছে।\nএখন /json লিখে আপনার text পাঠান।`);
    return true;
}

async function handleJsonConvert(message) {
    if (!config.TEXT_TO_JSON_ENABLED) return false;
    if (isJsonAddressMenuRequest(message.body || '')) return await handleJsonAddressMenu(message);

    // A bare number is treated as an address selection only after the bot
    // has explicitly shown the JSON address menu.
    const key = jsonAddressSelectionKey(message);
    if (jsonAddressSelections.has(key) && await handleJsonAddressSelection(message)) return true;

    if (!isJsonConvertRequest(message.body || '')) return false;

    const payload = jsonConvertPayload(message.body || '');
    if (!payload) {
        await message.reply(
            'JSON করতে text দিন।\n\n' +
            'উদাহরণ:\n' +
            '/json\n' +
            'নাম: মোঃ আলাউদ্দিন\n' +
            'জন্ম তারিখ: 12/01/2003\n' +
            'পিতার নাম: মোঃ করিম\n' +
            'মাতার নাম: রোকেয়া বেগম\n\n' +
            'ঠিকানা বাছাই: /jsonaddress'
        );
        return true;
    }

    try {
        const selectedPresetId = jsonAddressSelections.get(key);
        const selectedPreset = selectedPresetId ? getJsonAddressPreset(selectedPresetId) : null;
        const converted = textToJson.convert(payload, {
            keepUnknown: config.JSON_KEEP_UNKNOWN !== false,
            addressPreset: selectedPreset || null
        });

        if (converted.error) {
            await message.reply(`⚠️ ${converted.error}`);
            return true;
        }

        const output = JSON.stringify(converted.json, null, 2);
        const max = Number(config.JSON_REPLY_MAX_CHARS || 5500);

        if (output.length <= max) {
            await message.reply('```json\n' + output + '\n```');
            if (selectedPreset) jsonAddressSelections.delete(key);
            return true;
        }

        // WhatsApp has practical message-size limits. Split large JSON safely.
        const chunks = [];
        for (let i = 0; i < output.length; i += max) {
            chunks.push(output.slice(i, i + max));
        }
        for (const chunk of chunks) {
            await message.reply('```json\n' + chunk + '\n```');
        }
        if (selectedPreset) jsonAddressSelections.delete(key);
        return true;
    } catch (e) {
        console.log('❌ TEXT TO JSON ERROR:', e.message);
        await message.reply('⚠️ Text থেকে JSON তৈরি করা যায়নি। Format/field দেখে আবার চেষ্টা করুন।');
        return true;
    }
}

function isBirthRegistrationFormat(text) {
    const raw = cleanText(text);
    const t = normalizeText(raw);

    // Application messages are NEVER Format messages.
    if (extractApplicationNumber(raw)) return false;
    if (!raw) return false;

    // Server-side pattern library is a secondary classifier. The legacy
    // structural rules below remain authoritative for compatibility.
    const libraryClass = messageClassifier.classifyText(raw);
    const librarySaysFormat = libraryClass.type === 'format' && libraryClass.confidence >= 0.60;

    // Normalize common decorative prefixes used in customer format messages.
    const stripped = raw
        .split('\n')
        .map(line => line
            .replace(/^[\s`*_~•♦✴️ðŸ”¹ðŸ”¸â–¶ï¸➡️â¬‡ï¸↓↑]+/u, '')
            .trim()
        )
        .join('\n');

    const hasDate =
        !!extractBirthDate(stripped) ||
        /date\s+of\s+birth\s*[::=-]?\s*\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4}/i.test(stripped);

    const hasChildOrder =
        /(?:বাবা\s*মা(?:য়|য়)?ের\s*কত\s*তম\s*সন্তান|কত\s*তম\s*সন্তান|child\s*order|কত\s*তম\s*শিশু)/i.test(stripped) ||
        /(?:\d{1,2}|[০-৯]{1,2})\s*(?:st|nd|rd|th)?\s*(?:child|শিশু|সন্তান)/i.test(stripped);

    const hasGender =
        /(?:লিঙ্গ|gender|sex)\s*[:ঃ=\-]/i.test(stripped) ||
        /(?:^|\n)\s*(?:male|female|পুরুষ|মহিলা|নারী)\s*$/im.test(stripped);

    const hasName =
        /(?:^|\n)\s*(?:নাম|name|নিজের নাম|child'?s name)\s*[:ঃ]/im.test(stripped);

    const hasEnglishName =
        /(?:english\s+name|father'?s\s+name|mother'?s\s+name)\s*[:ঃ=]/i.test(stripped);

    const hasFather =
        /(?:পিতার|পিতার নাম|বাবার নাম|father|father'?s\s+name)\s*(?:তথ্য|[:ঃ=\-])/i.test(stripped);

    const hasMother =
        /(?:মাতার|মাতার নাম|মায়ের নাম|মায়ের নাম|mother|mother'?s\s+name)\s*(?:তথ্য|[:ঃ=\-])/i.test(stripped);

    const hasAddress =
        /(?:গ্রাম|ডাকঘর|ওয়ার্ড|ওয়ার্ড|ইউনিয়ন|ইউনিয়ন|উপজেলা|জেলা|বিভাগ|পৌরসভা|village|post\s*office|postoffice|ward|union|upazila|district|division|post\s*code)\s*[:ঃ=\-]/i.test(stripped);

    const hasBirthPlace =
        /(?:জন্মস্থান|birth\s*place)\s*[:ঃ=\-]/i.test(stripped);

    const hasRegistrationWords =
        t.includes('নতুন নিবন্ধনের তথ্য') ||
        t.includes('জন্ম নিবন্ধনের তথ্য') ||
        t.includes('birth registration') ||
        t.includes('birth certificate') ||
        t.includes('জন্ম নিবন্ধনের জন্য চাহিত তথ্য');

    // Strong, explicit labeled format.
    if (hasDate && hasName && (hasFather || hasMother || hasEnglishName)) return true;
    if (hasDate && (hasName || hasEnglishName) && (hasFather || hasMother || hasAddress || hasChildOrder || hasGender || hasBirthPlace)) return true;

    if (hasRegistrationWords && hasDate) return true;

    // Common unlabeled format used by the customer:
    // Bangla name + English name + DOB + child order/gender + parents + address.
    const hasBanglaEnglishPair = stripped.split('\n').some((line, i, arr) => {
        const a = line.trim();
        const b = (arr[i + 1] || '').trim();
        return /[\u0980-\u09ff]/.test(a) && /[A-Za-z]/.test(b);
    });

    let score = 0;
    if (hasDate) score += 2;
    if (hasName) score++;
    if (hasEnglishName || hasBanglaEnglishPair) score++;
    if (hasChildOrder) score++;
    if (hasGender) score++;
    if (hasFather) score++;
    if (hasMother) score++;
    if (hasAddress) score++;
    if (hasBirthPlace) score++;

    // Require multiple independent signals, not just a random address/date.
    return librarySaysFormat || (score >= 5 && (hasDate && (hasFather || hasMother) && (hasAddress || hasName)));
}

// ============================================================
// OFFICE MATCHING
// ============================================================

function officeById(id) {
    // Zon-10 is represented by NORTH in config. Keep ZON_10 as a stable alias
    // because findOffice() and persisted application records use the zone ID.
    if (id === 'NORTH' || id === 'ZON_10') return config.NORTH_OFFICE || null;

    return getOffices().find(o => o.id === id) || null;
}

function hasExplicitNorthSignal(text) {
    const t = normalizeText(cleanText(text));
    return /(?:^|[^\p{L}\p{N}])(?:উত্তর|উত্তরের|উওর|উওরের|মধ্য\s*বাড্ডা|বাড্ডা|ঢাকা\s*উত্তর\s*সিটি|উত্তর\s*সিটি\s*কর্পোরেশন|উত্তর\s*সিটি|উত্তর\s*অফিস|উত্তর\s*জোন|উত্তর\s*অঞ্চল|উওর\s*অফিস|উওর\s*সিটি|উওর\s*জোন|উওর\s*অঞ্চল|north\s*city|\bnorth\b)(?![\p{L}\p{N}])/iu.test(t);
}
function hasExplicitSouthSignal(text) {
    const t = normalizeText(cleanText(text));
    return /(?:ঢাকা\s*দক্ষিণ\s*সিটি|দক্ষিণ\s*সিটি\s*কর্পোরেশন|দক্ষিণ\s*সিটি|দক্ষিণ\s*অফিস|দক্ষিণ\s*জোন|দক্ষিণ\s*অঞ্চল|south\s*city|\bsouth\b)/iu.test(t);
}
function findOffice(text, options = {}) {
    const raw = cleanText(text);
    const t = normalizeText(raw);
    const explicitNorth = hasExplicitNorthSignal(t);
    const explicitSouth = hasExplicitSouthSignal(t);

    // Explicit Zone/Office labels are resolved before the generic keyword scan.
    // Zon-10 must NEVER go to North unless an explicit North/উত্তর signal is present.
    const explicitZone = t.match(/(?:^|[^\p{L}\p{N}])(?:(?:zone?|জোন|অঞ্চল)\s*-?\s*0?([36789]|10)|(?:জন|জুন)\s*-?\s*0?([39]))(?![\p{L}\p{N}])/iu);
    if (explicitZone) {
        const rawN = explicitZone.slice(1).find(Boolean);
        const bn = '০১২৩৪৫৬৭৮৯';
        const n = String(rawN || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));
        if (n === '10') {
            if (explicitSouth && !explicitNorth) return officeById('ZON_10_SOUTH');
            if (explicitNorth && !explicitSouth) return officeById('NORTH');
            if (/(?:^|[^\p{L}\p{N}])অঞ্চল\s*-?\s*10(?![\p{L}\p{N}])/iu.test(t)) {
                return officeById('ZON_10_SOUTH');
            }
            return officeById('ZON_10_SOUTH') || null;
        }
        const id = ({'3':'ZON_03','6':'ZON_06','7':'ZON_07','8':'ZON_08'})[n];
        if (id) return officeById(id);
    }

    // Standalone/word-boundary "উত্তর" matches the North/Uttor office directly.
    // Note: in resolveOfficeSmart(), when local matches config.NORTH_OFFICE without
    // hasExplicitNorthSignal(), it remaps to ZON_10_SOUTH; ensure explicitNorth
    // recognizes standalone "উত্তর" / "উত্তরের" as well.
    if (/(?:^|[^\p{L}\p{N}])(?:উত্তর|উত্তরের|উওর|উওরের|মধ্য\s*বাড্ডা|বাড্ডা|উত্তর\s*অফিস|উত্তর\s*সিটি|উত্তর\s*জোন|উত্তর\s*অঞ্চল|উওর\s*অফিস|উওর\s*সিটি|উওর\s*জোন|উওর\s*অঞ্চল)(?![\p{L}\p{N}])/iu.test(t)) {
        return officeById('NORTH') || config.NORTH_OFFICE || null;
    }

    // The supplied Azimpur alias selects Zone 03 only without an explicit zone.
    if (/(?:^|[^\p{L}\p{N}])(?:azimpur|আজিমপুর)(?![\p{L}\p{N}])/iu.test(t)) {
        return officeById('ZON_03');
    }

    // Real-world customer shorthand: 'জুন ৩' / 'জুন-৩' / 'জুন ১০' etc.
    if (options.allowShort) {
        const junZone = t.match(/(?:জুন|jun)\s*[- ]?\s*0?([3678]|10)\b/i);
        if (junZone) {
            const n = junZone[1];
            if (n === '10') {
                if (explicitNorth && !explicitSouth) return officeById('NORTH');
                return officeById('ZON_10_SOUTH') || officeById('ZON_10');
            }
            const id = ({'3':'ZON_03','6':'ZON_06','7':'ZON_07','8':'ZON_08','10':'ZON_10'})[n];
            if (id) return officeById(id);
        }
    }

    // Explicit Mymensingh shorthand requested by the user.
    if (options.allowShort && /^(?:mymensingh|ময়মনসিংহ)$/i.test(t)) {
        return officeById('ZON_07');
    }

    // Exact numeric shorthand is accepted only for an office reply.
    if (options.allowShort) {
        const shortMap = {
            '8': 'ZON_08',
            '7': 'ZON_07',
            '3': 'ZON_03',
            '6': 'ZON_06',
            '৮': 'ZON_08',
            '৭': 'ZON_07',
            '৩': 'ZON_03',
            '৬': 'ZON_06'
        };

        const shortCandidates = [t, ...raw.split(/\r?\n/).map(line => normalizeText(line.trim()))];
        for (const candidate of shortCandidates) {
            if (shortMap[candidate]) return officeById(shortMap[candidate]);
        }
    }

    const north = config.NORTH_OFFICE;
    const northKeywords = new Set((north?.keywords || []).map(k => normalizeText(k)));

    for (const office of getOffices()) {
        for (const keyword of (office.keywords || [])) {
            const kn = normalizeText(keyword);
            if (!kn) continue;
            if (office === north || northKeywords.has(kn)) {
                if (!explicitNorth) continue;
            }
            if (t.includes(kn)) {
                return office;
            }
        }
    }

    if (north && explicitNorth) {
        for (const keyword of (north.keywords || [])) {
            const kn = normalizeText(keyword);
            if (kn && t.includes(kn)) {
                return north;
            }
        }
        return north;
    }

    return null;
}

function autoOfficeRoutingForSource(sourceId) {
    const sid = String(sourceId || '').trim();
    if (!sid) return null;
    const item = (config.AUTO_OFFICE_ROUTING_SOURCES || []).find(x =>
        String(x?.sourceId || '').trim() === sid
    );
    if (!item) return null;
    return {
        sourceId: sid,
        defaultOfficeId: String(item.defaultOfficeId || '').trim()
    };
}

function isAutoOfficeRoutingSource(message) {
    return !!autoOfficeRoutingForSource(message?.from);
}

// Group messages are processed only when the group is explicitly configured.
function configuredGroupIds() {
    const ids = new Set();
    const add = value => {
        const id = String(value || '').trim();
        if (id.endsWith('@g.us')) ids.add(id);
    };
    add(config.MAIN_GROUP_ID);
    add(config.FORMAT_GROUP_ID);
    add(config.DOCUMENT_LOG_GROUP_ID);
    for (const id of (config.WORK_GROUP_IDS || [])) add(id);
    for (const rule of (config.AUTO_OFFICE_ROUTING_SOURCES || [])) add(rule && rule.sourceId);
    for (const office of getOffices()) for (const id of (office.whatsappIds || [])) add(id);
    return ids;
}


function officeRoutingText(text) {
    // A 9-digit Application Number is an identifier, never an Office signal.
    // Strip it before local/AI Office resolution so embedded digits (e.g. 29)
    // cannot accidentally route an Application to a numeric Office.
    const normalized = normalizeDigits(String(text || ''));
    const applicationNumber = extractApplicationNumber(normalized);
    return applicationNumber
        ? normalized.replace(new RegExp(`(?<!\\d)${applicationNumber}(?!\\d)`, 'g'), ' ')
        : normalized;
}
async function resolveOfficeSmart(text, options = {}) {
    const officeText = officeRoutingText(text);
    const local = findOffice(officeText, options);
    if (local) {
        if (local === config.NORTH_OFFICE && !hasExplicitNorthSignal(officeText)) {
            return officeById('ZON_10_SOUTH') || null;
        }
        return local;
    }
    try {
        const picked = await officeAI.resolveOffice(config, officeText, getOffices());
        if (!picked || Number(picked.confidence || 0) < 0.70) return null;
        const office = officeById(picked.officeId);
        if (!office) return null;
        if (office === config.NORTH_OFFICE && !hasExplicitNorthSignal(officeText)) {
            return officeById('ZON_10_SOUTH') || null;
        }
        console.log(`🤖 OFFICE AI MATCH → ${office.id || picked.officeId} (${Math.round(picked.confidence*100)}%)`);
        return office;
    } catch (e) {
        console.log(`⚠️ OFFICE AI FALLBACK FAILED → ${e.message}`);
        return null;
    }
}

function isConfiguredGroupMessage(message) {
    const from = String(message?.from || '').trim();
    if (!from.endsWith('@g.us')) return true;
    return configuredGroupIds().has(from) || officeIdentity.customerGroup(config,from);
}

function autoOfficeForSource(message) {
    const rule = autoOfficeRoutingForSource(message?.from);
    if (!rule || !rule.defaultOfficeId) return null;
    return officeById(rule.defaultOfficeId);
}

function stripDatesFromOfficeText(text) {
    const norm = normalizeDigits(String(text || ''));
    return norm
        .replace(/(?:^|[^0-9])[0-3]?\d[./-][01]?\d[./-](?:19|20)\d{2}(?![0-9])/g, ' ')
        .replace(/(?:^|[^0-9])(?:19|20)\d{2}[./-][01]?\d[./-][0-3]?\d(?![0-9])/g, ' ');
}

function applicationOfficeForMessage(message, text) {
    // Strip application numbers and birth dates first so tokens like "7" inside
    // dates (e.g. 17/04/2020) are never mistaken for Zone 07, while explicit
    // keywords like "উত্তর" in the remaining text match cleanly.
    const cleaned = stripDatesFromOfficeText(officeRoutingText(text));
    return findOffice(cleaned, { allowShort: true }) || autoOfficeForSource(message);
}

function isGeneralGroupName(subject) {
    const s = normalizeText(subject);

    return (config.GENERAL_GROUP_NAMES || []).some(name => {
        return s === normalizeText(name) ||
               s.includes(normalizeText(name));
    });
}

function fixedOfficeForGroup(subject) {
    const s = normalizeText(subject);

    for (const item of (config.FIXED_GROUPS || [])) {
        for (const name of (item.names || [])) {
            const n = normalizeText(name);

            if (s === n || s.includes(n) || n.includes(s)) {
                return officeById(item.officeId);
            }
        }
    }

    return null;
}

// ============================================================
// FORMAT GROUP
// ============================================================

function findFormatGroup() {
    const configuredId = String(config.FORMAT_GROUP_ID || '').trim();
    if (!configuredId) return null;

    // FORMAT_GROUP_ID is authoritative. Do NOT call getChatById/getChats.
    // WhatsApp Web may throw Promise-was-collected during chat hydration,
    // even though sendMessage() can send directly to the configured ID.
    return {
        id: { _serialized: configuredId },
        name: config.FORMAT_GROUP_NAME || configuredId
    };
}

function formatSessionKey(message) {
    const gid = canonicalGroupId(message);
    const cid = canonicalCustomerId(message);
    return `FORMAT:${gid}:${cid}`;
}

function registerV153FormatOfficeMatch(payload){
    const owner=String(payload?.customerJid||'').trim();
    if(!officeIdentity.allowedOwner(config,client,owner))throw new Error('Original Customer/group ownership verification pending');
    const birthDate=officeMatcher.normalizeBirthDate(payload?.birthDate||'');
    if(!birthDate)throw new Error('Format DOB missing');
    // Format is intake/session context only. Never persist it as a return-image
    // candidate; only a completed V153 application handoff creates that mapping.
    return {recordType:'transient-format',customerChatId:owner,birthDate,formatSerial:String(payload?.formatSerial||''),createdAt:Number(payload?.createdAt||Date.now())};
}

// Persistent Format-to-customer image mappings were removed; successful Application handoffs own this database.

function saveFormatSession(message, data = {}) {
    const key = formatSessionKey(message);
    const current = formatSessions.get(key) || {};
    const session = {
        ...current,
        ...data,
        customerId: canonicalCustomerId(message) || current.customerId || '',
        groupId: canonicalGroupId(message) || current.groupId || '',
        source: message.from || current.source || '',
        sender: getSender(message) || current.sender || '',
        updatedAt: Date.now()
    };
    formatSessions.set(key, session);
    return session;
}

function expireFormatSessionForApplication(message, applicationNumber) {
    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    if (!cid) return false;

    const keys = [];
    const exactKey = `FORMAT:${gid}:${cid}`;
    if (formatSessions.has(exactKey)) keys.push(exactKey);

    for (const [key, session] of formatSessions.entries()) {
        if (!session) continue;
        if (
            String(session.customerId || '') === cid &&
            (!session.groupId || !gid || String(session.groupId) === gid)
        ) {
            if (!keys.includes(key)) keys.push(key);
        }
    }

    let expired = false;
    for (const key of keys) {
        const session = formatSessions.get(key);
        formatSessions.delete(key);
        expired = true;
        console.log(
            `⏹️ ${session?.formatSerial || 'জাম-০১'} SESSION EXPIRED → NEW APPLICATION STARTED → ${applicationNumber || ''}`.trim()
        );
    }

    return expired;
}

function expireApplicationSessionForNewStart(message, applicationNumber) {
    return markApplicationsInactiveForNewSession(message, applicationNumber);
}


function resolveFormatSession(message) {
    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    if (!cid) return null;

    const exact = formatSessions.get(`FORMAT:${gid}:${cid}`);
    if (exact && (!exact.groupId || !gid || exact.groupId === gid)) return exact;

    for (const session of formatSessions.values()) {
        if (!session) continue;
        if (String(session.customerId || '') === cid &&
            (!session.groupId || !gid || String(session.groupId) === gid)) {
            return session;
        }
    }
    return null;
}

async function sendFormatMediaToGroup(message, session) {
    try {
        const group = await findFormatGroup();
        if (!group) {
            console.log('⚠️ Format media skipped: Format Group পাওয়া যায়নি');
            return false;
        }

        const media = await message.downloadMedia();
        if (!media) return false;

        const label = session && session.formatSerial ? session.formatSerial : 'জাম-০১';
        await sendMediaSafely(group.id._serialized, media, {
            caption: label
        });

        console.log(`📄 FORMAT DOCUMENT SENT → ${label}`);

        // Format session ends immediately after its document is successfully
        // submitted. The next incoming Application starts a completely new
        // Application session; the next document must never remain attached
        // to the old Format session.
        if (session) {
            const cid = String(session.customerId || canonicalCustomerId(message) || '');
            const gid = String(session.groupId || canonicalGroupId(message) || '');
            if (cid) {
                const key = `FORMAT:${gid}:${cid}`;
                formatSessions.delete(key);

                // Also remove any equivalent fallback session keys for the same
                // customer/group, to prevent an old format session from being
                // resurrected by a later media event.
                for (const [k, value] of formatSessions.entries()) {
                    if (
                        value &&
                        String(value.customerId || '') === cid &&
                        (!value.groupId || String(value.groupId) === gid)
                    ) {
                        formatSessions.delete(k);
                    }
                }
            }
            console.log(`⏹️ ${label} SESSION OVER → FORMAT DOCUMENT SUBMITTED`);
        }

        return true;
    } catch (error) {
        console.log('❌ FORMAT DOCUMENT SEND ERROR:', error.message);
        return false;
    }
}

function ensureDashboardCustomer(message) {
    try {
        const personalId = String(canonicalCustomerId(message) || '').trim();
        const groupId = isGroupMessage(message) ? String(canonicalGroupId(message) || '').trim() : '';
        if (!personalId && !groupId) return null;
        const db = adminStore.ensure();
        let item = db.customers.find(x =>
            (personalId && String(x.personalId || '') === personalId) ||
            (groupId && String(x.groupId || '') === groupId)
        );
        if (!item) {
            item = {personalId, groupId, name:'', zone:'', formatRate:0, applicationRate:0, documentRate:0, updatedAt:Date.now()};
            db.customers.push(item);
        } else {
            if (personalId && !item.personalId) item.personalId = personalId;
            if (groupId && !item.groupId) item.groupId = groupId;
            item.updatedAt = Date.now();
        }
        adminStore.save(db);
        return item;
    } catch (e) {
        console.log('⚠️ CUSTOMER AUTO-CARD SAVE ERROR:', e.message);
        return null;
    }
}

async function sendFormatToOffice(message, sender, parsedFormat = null) {
    // Disabled: never forward formats or documents to FORMAT_OFFICE_NUMBER and never trigger external AI/API calls.
    return false;
}
async function __legacySendFormatToOfficeDisabled(message, sender, parsedFormat = null) {
    ensureDashboardCustomer(message);
    const officeRaw = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
    const target = `${officeRaw}@c.us`;
    const count = increaseFormatDailyCount();
    const formatIdentity = isGroupMessage(message) ? canonicalGroupId(message) : canonicalCustomerId(message);
    const formatCount = identityCounts.increment(
        isGroupMessage(message) ? 'FORMAT_GROUP' : 'FORMAT_PERSONAL',
        formatIdentity || message.from,
        ''
    );
    deliveryAccounting.add({type:'work',workType:'format',customerJid:String(formatIdentity || message.from || '')});
    const formatSerial = `জাম-${String(count).padStart(2, '0')}`;

    // Format is NOT sent to FORMAT_GROUP. It is sent only to the configured Office.
    // A separate 3-minute window starts now for up to MAX_DOCUMENTS documents.
    const formatSession = saveFormatSession(message, {
        formatSerial,
        createdAt: Date.now(),
        active: true,
        expectsDocument: true,
        applicationNumber: null,
        birthDate: parsedFormat?.dobRaw || parsedFormat?.birthDate || officeMatcher.normalizeBirthDate(message.body || ''),
        documentCount: 0,
        maxDocuments: config.MAX_DOCUMENTS || 6,
        documentDeadlineAt: Date.now() + (config.FORMAT_DOCUMENT_WINDOW_MS || 180000),
        formatCount
    });

    try {
        let media = null;
        if (message.hasMedia && documentTypeAllowed(message)) {
            media = await downloadMediaWithRetry(message);
        }

        const textBody = cleanText(message.body || '');
        const payload = textBody || '(ফরম্যাট টেক্সট পাওয়া যায়নি)';
        await client.sendMessage(target, `ফরম্যাট ${formatSerial}\n${payload}\nFormat Count: ${formatCount}`);

        if (media) {
            await sendMediaSafely(target, media, { caption: `${formatSerial}\nFormat Document 1/${config.MAX_DOCUMENTS || 6}` });
            const session = resolveFormatSession(message);
            if (session) {
                session.documentCount = 1;
                session.updatedAt = Date.now();
                saveFormatSession(message, session);
            }
        }
        // No customer-facing acknowledgement for Format submissions.
        console.log(`📄 FORMAT SENT TO OFFICE ONLY → ${target} → ${formatSerial}`);
        return true;
    } catch (error) {
        console.log('❌ FORMAT OFFICE SEND ERROR:', error.message);
        return false;
    }
}

async function sendFormatToGroup(message, sender) {
    const group = await findFormatGroup();

    if (!group) {
        await message.reply(
            '⚠️ Format Group পাওয়া যায়নি।\n' +
            'Bot যে group-এ একমাত্র member, সেটি ব্যবহার করা হবে।\n' +
            'একাধিক এমন group থাকলে config.js-এ FORMAT_GROUP_NAME দিন।'
        );
        return false;
    }

    const count = increaseFormatDailyCount();
    const formatIdentity = isGroupMessage(message) ? canonicalGroupId(message) : canonicalCustomerId(message);
    const formatCount = identityCounts.increment(isGroupMessage(message) ? 'FORMAT_GROUP' : 'FORMAT_PERSONAL', formatIdentity || message.from, '');
    const formatSerial = `জাম-${String(count).padStart(2, '0')}`;

    // Keep Format independent until a NEW application number arrives.
    // A later media message will use this session as Format Document.
    const formatSession = saveFormatSession(message, {
        formatSerial,
        createdAt: Date.now(),
        active: true,
        expectsDocument: true,
        applicationNumber: null,
        birthDate: officeMatcher.normalizeBirthDate(message.body || '')
    });

    // Format content itself must never be forwarded to any Office.
    // The configured Format Group receives only the submission marker.
    const submissionMarker = formatSerial;

    try {
        await client.sendMessage(group.id._serialized, submissionMarker);

        if (message.hasMedia) {
            const media = await message.downloadMedia();

            if (media) {
                await sendMediaSafely(
                    group.id._serialized,
                    media,
                    { caption: `${formatSerial}` }
                );
                // Every submitted Format is also delivered to the configured Office.
                const formatOffice = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
                await sendMediaSafely(
                    `${formatOffice}@c.us`,
                    media,
                    { caption: `${formatSerial}\nFormat Count: ${formatCount}` }
                );
            }
        } else {
            const formatOffice = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
            await client.sendMessage(`${formatOffice}@c.us`, `${formatSerial}\nFormat Count: ${formatCount}`);
        }
        // No customer-facing acknowledgement for Format submissions.
        console.log(`📄 FORMAT SENT → ${group.name} → ${formatSerial}`);
        return true;
    } catch (error) {
        console.log('❌ FORMAT GROUP SEND ERROR:', error.message);
        return false;
    }
}

// ============================================================
// APPLICATION MEMORY
// ============================================================

function saveApplication(message, data) {
    const app = { ...data };
    app.customerId = app.customerId || (message ? canonicalCustomerId(message) : '');
    app.groupId = app.groupId || (message ? canonicalGroupId(message) : '');
    app.source = app.source || (message ? message.from : '');
    app.sender = app.sender || (message ? getSender(message) : '');
    app.createdAt = app.createdAt || Date.now();
    app.updatedAt = Date.now();
    // Preserve exactly what the customer submitted so Office receives application no,
    // DOB, name and every other supplied line. Office Case links are never appended.
    if (message && !app.originalSubmissionText) app.originalSubmissionText = String(message.body || '').trim();
    if (message && !app.customerPhone) {
        const rk = message?.raw?.key || {};
        const alt = rk.remoteJidAlt || rk.participantAlt || '';
        const n = canonicalNumberForConfig(alt);
        if (n) app.customerPhone = n;
    }
    const key = app.applicationNumber
        ? `APP:${app.groupId || ''}:${app.customerId || ''}:${app.applicationNumber}`
        : pendingKey(message || { from: app.source || '', author: app.sender || '' });
    app.storeKey = key;
    applications.set(key, app);
    if (app.applicationNumber) applications.set(`APP:${app.applicationNumber}`, app);
    return app;
}

function getApplicationByNumber(message, applicationNumber) {
    if (!applicationNumber) return null;
    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    const exact = applications.get(`APP:${gid}:${cid}:${applicationNumber}`);
    if (exact && applicationMatchesMessage(exact, message)) return exact;

    // A repeated Application Number must resolve to the same customer session
    // even if WhatsApp changes the source representation between @lid/@c.us or
    // the message comes through the customer's configured group. Never create
    // a second session merely because the exact composite key was not found.
    for (const app of applications.values()) {
        if (!app || String(app.applicationNumber || '') !== String(applicationNumber)) continue;
        if (applicationMatchesMessage(app, message)) return app;
    }

    const fallback = applications.get(`APP:${applicationNumber}`);
    if (fallback && applicationMatchesMessage(fallback, message)) return fallback;
    return null;
}

function getCustomerApplications(message, { activeOnly = false } = {}) {
    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    if (!cid) return [];
    const unique = new Map();
    for (const app of applications.values()) {
        if (!app || !app.applicationNumber) continue;
        if (String(app.customerId || '') !== cid) continue;
        // Strictly separate group sessions from personal sessions.
        if (gid) {
            if (String(app.groupId || '') !== gid) continue;
        } else {
            if (String(app.groupId || '')) continue;
        }
        if (activeOnly && app.sessionActive !== true) continue;
        unique.set(String(app.applicationNumber), app);
    }
    return [...unique.values()];
}

function getApplication(message) {
    const apps = getCustomerApplications(message, { activeOnly: true });
    return apps.length === 1 ? apps[0] : null;
}

function extractApplicationNumbers(text) {
    const normalized = normalizeDigits(text);
    const found = [];
    const patterns = [
        /(?:আবেদনপত্র\s*)?নম্বর\s*[::\-]?\s*(2[0-9]{8})(?!\d)/gi,
        /application\s*(?:no|number|id)\s*[::\-]?\s*(2[0-9]{8})(?!\d)/gi
    ];
    for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(normalized))) found.push(match[1]);
    }
    const tokens = normalized.match(/(^|[^\d])(2[0-9]{8})(?!\d)/g) || [];
    for (const token of tokens) {
        const match = token.match(/(2[0-9]{8})/);
        if (match) found.push(match[1]);
    }
    return [...new Set(found)];
}

function markApplicationsInactiveForNewSession(message, keepNumber = null) {
    let changed = false;
    for (const app of getCustomerApplications(message)) {
        if (!keepNumber || String(app.applicationNumber) !== String(keepNumber)) {
            if (app.sessionActive !== false) {
                app.sessionActive = false;
                if (app.status !== 'document_limit_reached') app.status = 'session_closed';
                clearApplicationBatch(app);
                changed = true;
            }
        }
    }
    return changed;
}

function expireApplicationsForFormat(message) {
    const cid = canonicalCustomerId(message);
    if (!cid) return false;
    let changed = false;
    for (const app of getCustomerApplications(message)) {
        app.sessionActive = false;
        app.status = 'format_priority';
        changed = true;
    }
    for (const [key, batch] of applicationDocumentBatches.entries()) {
        if (String(key).includes(cid)) applicationDocumentBatches.delete(key);
    }
    return changed;
}

// ============================================================
// SEND TO OFFICE
// ============================================================

async function sendToTarget(target, text) {
    const rawTarget = String(target || '').trim();
    if (!rawTarget) return false;
    const isGroupOrJid = /@(?:g\.us|lid|c\.us|s\.whatsapp\.net)$/i.test(rawTarget);
    let targetId = '';
    let logLabel = '';
    if (isGroupOrJid) {
        targetId = rawTarget.replace(/@s\.whatsapp\.net$/i, '@c.us');
        logLabel = targetId;
    } else {
        const number = cleanNumber(rawTarget);
        if (!number) return false;
        const normalized = number.startsWith('880')
            ? number
            : (number.startsWith('0') ? `88${number}` : number);
        targetId = `${normalized}@c.us`;
        logLabel = normalized;
    }

    try {
        await client.sendMessage(targetId, text);
        console.log(`✅ Office message sent → ${logLabel}`);
        return true;
    } catch (error) {
        console.log(`❌ Office send error → ${logLabel}:`, error.message);
        return false;
    }
}

async function downloadMediaWithRetry(message) {
    ensureSerializedMessageId(message);
    const retries = Math.max(3, Number(config.MEDIA_DOWNLOAD_RETRIES || 6));
    let lastError = null;
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            const media = await message.downloadMedia();
            if (media?.data) return media;
        } catch (error) {
            lastError = error;
            console.log(`⚠️ Media download retry ${attempt}/${retries} → ${error?.message || error}`);
        }
        if (attempt < retries) await new Promise(resolve => setTimeout(resolve, Math.min(5000, 1000 + (attempt - 1) * 750)));
    }
    throw lastError || new Error('Media download returned empty media');
}

// Rebuild the media payload before sending.  WhatsApp Web sometimes returns a
// media wrapper whose internal id is undefined; passing that wrapper directly
// to sendMessage triggers the "getter must include an id" error.
function rebuildSendableMedia(media) {
    if (!media || typeof media.data !== 'string' || !media.data.trim()) {
        throw new Error('Invalid downloaded media object');
    }
    return {
        mimetype: String(media.mimetype || 'application/octet-stream'),
        data: String(media.data),
        filename: String(media.filename || (String(media.mimetype || '') === 'application/pdf' ? 'document.pdf' : 'media.bin'))
    };
}

async function sendMediaSafely(target, media, options = {}) {
    const rawTarget = String(target || '').trim();
    if (!rawTarget) throw new Error('Missing WhatsApp media target');
    const isJid = /@(?:g\.us|lid|c\.us|s\.whatsapp\.net)$/i.test(rawTarget);
    let targetId;
    if (isJid) {
        targetId = rawTarget.replace(/@s\.whatsapp\.net$/i, '@c.us');
    } else {
        const number = cleanNumber(rawTarget);
        if (!number) throw new Error('Invalid WhatsApp media target');
        const normalized = number.startsWith('880') ? number : (number.startsWith('0') ? '88' + number : number);
        targetId = normalized + '@c.us';
    }
    const sendable = rebuildSendableMedia(media);
    console.log('MEDIA SEND TARGET: ' + targetId);
    return client.sendMessage(targetId, sendable, options);
}

async function forwardMedia(message, target, serial = null, documentNo = null, app = null) {
    ensureSerializedMessageId(message);
    const rawTarget = cleanNumber(target);
    const normalizedTarget = rawTarget.startsWith('880') ? rawTarget : (rawTarget.startsWith('0') ? `88${rawTarget}` : rawTarget);
    const targetIds = [`${normalizedTarget}@c.us`];

    const officeSerial = serial == null ? '00' : String(serial).padStart(2, '0');
    const docNo = documentNo == null ? '00' : String(documentNo).padStart(2, '0');
    const caption = `${app?.applicationNumber || ''} Documents`;

    let media;
    try {
        media = rebuildSendableMedia(await downloadMediaWithRetry(message));
    } catch (error) {
        console.log(`❌ Media download failed → ${error?.stack || error?.message || error}`);
        return false;
    }

    for (const targetId of targetIds) {
        try {
            if (!targetId || typeof targetId !== 'string') {
                throw new Error('Invalid WhatsApp target ID');
            }
            // Do not pass sendMediaAsDocument:false here.  On newer WhatsApp
            // Web builds that option can trigger the undefined-id getter.
            await sendMediaSafely(targetId, media, { caption });
            console.log(`✅ Office document sent → ${normalizedTarget} → ${docNo}/6 → serial ${officeSerial}`);
            return true;
        } catch (error) {
            console.log(`⚠️ Media send failed → ${targetId}: ${error?.message || error}`);
        }
    }
    console.log(`❌ Media send failed after all targets → ${normalizedTarget}`);
    return false;
}

// ============================================================
// OFFICE IMAGE -> CUSTOMER MATCHING
// ============================================================

// V305: Office receipt metadata is independent from customer mappings.
// Store no image bytes here; pending image files remain in delivery accounting.
function persistOfficeImageReceipt(message, office, info) {
    try {
        const file=path.join(__dirname,'office-image-receipts.json');
        let rows=[];
        try { const data=JSON.parse(fs.readFileSync(file,'utf8')); if(Array.isArray(data)) rows=data; } catch (_) {}
        const now=Date.now(), retention=5*86400000;
        rows=rows.filter(x=>x && Number(x.receivedAt||0)+retention>now);
        const id=String(message?.id?._serialized||message?.raw?.key?.id||'');
        if (!rows.some(x=>x.messageId===id && id)) rows.push({
            messageId:id,sourceJid:String(message.from||''),officeId:String(office.id||''),
            officeNumber:String(office.number||''),birthDate:officeMatcher.normalizeBirthDate(info.birthDate||''),
            names:Array.isArray(info.names)?info.names:[],receivedAt:now,expiresAt:now+retention
        });
        const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(rows,null,2));fs.renameSync(tmp,file);
    } catch(e) { console.log('[V305 OFFICE RECEIPT PERSIST FAILED]',e.message); }
}

function officeMatchDbPath() {
    return path.resolve(
        __dirname,
        config.OFFICE_MATCH_DB_FILE || 'office-match-applications.json'
    );
}

function officeMatchRecordKey(record) {
    const owner=String(record.customerChatId||'');
    if(record.recordType==='format'){
        // Serial resets daily. DOB + creation time keep earlier Formats intact.
        return ['format',record.formatSerial||'',owner,officeMatcher.normalizeBirthDate(record.birthDate)||'',Number(record.createdAt||0)].join(':');
    }
    return ['application',record.applicationNumber||record.createdAt||'',owner].join(':');
}

function loadOfficeMatchApplications() {
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) return;
    const file = officeMatchDbPath();
    const candidates = [file, `${file}.bak`];
    let rows = null;
    for (const candidate of candidates) {
        if (!fs.existsSync(candidate)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
            if (!Array.isArray(parsed)) throw new Error('Expected array');
            rows = parsed;
            if (candidate !== file) console.log('⚠️ Office-match database recovered from backup');
            break;
        } catch (e) {
            console.log(`⚠️ Office-match database unreadable (${path.basename(candidate)}): ${e.message}`);
        }
    }
    if (!rows) {
        console.log(`📚 Office-match database not found/readable: ${file}`);
        return;
    }
    const now = Date.now();
    const retention = Math.min(Number(config.OFFICE_MATCH_RETENTION_MS || 5 * 86400000), 5 * 86400000);
    for (const app of rows) {
        // Office-return matching is restricted to confirmed successful applications.
    // Legacy Format and pending/in-progress application records are never candidates.
    if (!app || app.recordType !== 'application' || app.successful !== true || app.applicationStatus !== 'successful' || !app.customerChatId || !app.applicationNumber || !app.birthDate || !app.officeId) continue;
        if (String(app.customerChatId).endsWith('@g.us') && !officeIdentity.customerGroup(config,app.customerChatId)) continue;
        const baseAt = Number(app.createdAt || app.updatedAt || 0);
        const expiresAt = Math.min(Number(app.expiresAt || baseAt + retention), baseAt + 5 * 86400000);
        if (!expiresAt || expiresAt <= now) continue;
        app.expiresAt = expiresAt;
        const key = officeMatchRecordKey(app);
        const old = officeMatchApplications.get(key);
        if (!old || Number(app.updatedAt || 0) >= Number(old.updatedAt || 0)) officeMatchApplications.set(key, app);
    }
    console.log(`📚 Office-match database loaded: ${officeMatchApplications.size} | ${file}`);
}

// V219: V153 successful application reaction handoffs must enter the same
// persistent Office-return lookup as native V5.6 applications.
function registerV153ReactionOfficeMatch(payload) {
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) throw new Error('Office image matching disabled');
    const applicationNumber = String(payload?.applicationNumber || '').trim();
    const birthDate = officeMatcher.normalizeBirthDate(payload?.birthDate || '');
    const customerChatId = String(payload?.customerJid || '').trim();
    if (!/^\d{9}$/.test(applicationNumber) || !birthDate || !/^[^@\s]+@(lid|s\.whatsapp\.net|c\.us|g\.us)$/.test(customerChatId)) {
        throw new Error('V153 mapping requires 9-digit application, valid DOB and original customer JID');
    }
    // The saved application chat owns this reaction handoff. The reacting
    // account/fromMe flag must never replace or suppress a real customer chat.
    loadOfficeMatchApplications();
    if (!officeIdentity.allowedOwner(config,client,customerChatId)) {
        console.log(`[V333 REACTION OWNER BLOCKED] app=${applicationNumber} owner=${customerChatId}`);
        return {recordType:'skipped-self-or-unconfigured-group',applicationNumber,birthDate};
    }
    const now = Date.now();
    const bnCand = String(payload?.nameBn || payload?.applicantNameBn || '').trim();
    const enCand = String(payload?.nameEn || payload?.applicantNameEn || payload?.name || '').trim();
    const officeId = String(payload?.officeId || '').trim();
    const oname = String(payload?.officeName || '').trim();
    const onum = cleanNumber(payload?.officeNumber || payload?.target || '');
    if (!officeId) throw new Error('Successful V153 mapping requires an exact Office ID');
    const record = {
        recordType: 'application', successful: true, applicationStatus: 'successful', applicationNumber, birthDate, customerChatId,
        groupId:customerChatId.endsWith('@g.us')?customerChatId:'',
        customerId: customerChatId, name: bnCand || enCand,
        nameBn: bnCand, nameEn: enCand,
        nameCandidates: [...new Set([bnCand, enCand].filter(Boolean))],
        officeId, officeName: oname, officeNumber: onum,
        deliveredCount: Number(payload?.deliveredCount || 0),
        createdAt: now, updatedAt: now, expiresAt: now + 5 * 86400000
    };
    const key = officeMatchRecordKey(record);
    officeMatchApplications.set(key, record);
    // Use the same disk-merge/backup writer for V153 handoffs too.
    if (!saveOfficeMatchApplications()) {
        officeMatchApplications.delete(key);
        throw new Error('V153 mapping persistence failed; disk permission/space পরীক্ষা করুন');
    }
    console.log(`[V219 OFFICE MATCH SAVED] app=${applicationNumber} dob=${birthDate} office=${record.officeId} customer=${customerChatId}`);
    return record;
}

function saveOfficeMatchApplications() {
    const file = officeMatchDbPath();
    const tmp = `${file}.${process.pid}.tmp`;
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Merge disk records first: a second bot instance must not erase mappings
        // that this instance has not yet loaded. Retention is always 5 days.
        loadOfficeMatchApplications();
        const records = [...officeMatchApplications.values()];
        if (records.length === 0 && fs.existsSync(file)) {
            try {
                const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (Array.isArray(existing) && existing.length > 0) {
                    console.log('⚠️ Refusing to overwrite non-empty office-match DB with empty array');
                    return true;
                }
            } catch (_) {}
        }
        const json = JSON.stringify(records, null, 2);
        fs.writeFileSync(tmp, json, 'utf8');
        if (fs.existsSync(file)) {
            // A backup is kept for interrupted writes or malformed JSON.
            try { JSON.parse(fs.readFileSync(file, 'utf8')); fs.copyFileSync(file, `${file}.bak`); }
            catch (e) { console.log('⚠️ Office-match primary corrupt; backup preserved:', e.message); }
        }
        fs.renameSync(tmp, file);
        console.log(`💾 OFFICE MATCH PERSISTED → ${records.length} records`);
        return true;
    } catch (e) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
        console.log('❌ Office-match database save error:', e.message);
        return false;
    }
}

async function enrichApplicationFromDocument(app, message) {
    if (!app || !message || !message.hasMedia) return false;
    try {
        const media = await downloadMediaWithRetry(message);
        if (!media) return false;
        const info = await officeMatcher.analyzeMedia(media, config);

        // Document OCR is enrichment only. Ownership is decided by the
        // application/session rules; never let OCR silently replace an
        // already supplied customer DOB or application number.
        if (!app.birthDate && info.birthDate) {
            const canonical = officeMatcher.normalizeBirthDate(info.birthDate);
            if (canonical) {
                const [year, month, day] = canonical.split('-');
                app.birthDate = `${day}/${month}/${year}`;
            }
        }
        if (!isUsableName(app.name) && Array.isArray(info.names) && info.names.length) {
            app.name = info.names[0];
        }
        if (!app.birthRegistrationNumber && info.birthRegistrationNumber) {
            app.birthRegistrationNumber = String(info.birthRegistrationNumber);
        }
        app.updatedAt = Date.now();
        return true;
    } catch (e) {
        console.log(`⚠️ DOCUMENT ENRICHMENT FAILED → ${app.applicationNumber || 'NONE'}: ${e.message}`);
        return false;
    }
}


const pendingBotLidThumbsDownMap = new Map();

function normalizePersonNameForMatch(v) {
    return String(v || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getPersonNameMatchScore(info, record) {
    const docNames = [
        info?.name, info?.nameBn, info?.nameEn,
        ...(Array.isArray(info?.nameCandidates) ? info.nameCandidates : [])
    ].map(normalizePersonNameForMatch).filter(Boolean);

    const recNames = [
        record?.name, record?.nameBn, record?.nameEn,
        ...(Array.isArray(record?.nameCandidates) ? record.nameCandidates : [])
    ].map(normalizePersonNameForMatch).filter(Boolean);

    if (!docNames.length || !recNames.length) return 0;
    let best = 0;
    for (const a of docNames) {
        for (const b of recNames) {
            if (a === b) return 1;
            if (a.includes(b) || b.includes(a)) {
                best = Math.max(best, 0.85);
            } else {
                const sa = new Set(a.split(' ').filter(Boolean));
                const sb = new Set(b.split(' ').filter(Boolean));
                const inter = [...sa].filter(w => sb.has(w)).length;
                const union = new Set([...sa, ...sb]).size || 1;
                best = Math.max(best, inter / union);
            }
        }
    }
    return best;
}

function getBotOwnLidJid() {
    const raw =
        (typeof client !== 'undefined' && (client?.sock?.user?.lid || client?.user?.lid || client?.sock?.user?.id || client?.user?.id)) ||
        '';
    const digits = String(raw).split('@')[0].split(':')[0].replace(/\D/g, '');
    return digits ? `${digits}@lid` : '';
}

async function extractApplicantNameWithAi(app, messageBody = '') {
    try {
        const gateway = require('./ai_provider_gateway');
        const text = [
            messageBody,
            app?.rawText,
            app?.applicationNumber ? `Application No: ${app.applicationNumber}` : '',
            app?.birthDate ? `DOB: ${app.birthDate}` : ''
        ].filter(Boolean).join('\n').trim();
        if (!text || typeof gateway.generateJson !== 'function') return null;

        const res = await gateway.generateJson({
            task: 'application-applicant-name',
            parts: [],
            prompt: `Extract ONLY applicant name from text.\nReturn strict JSON: {"nameBn":"","nameEn":"","name":""}\n\n${text}`,
            legacyGeminiFn: typeof callMakeGemini === 'function' ? callMakeGemini : null
        });
        const data = (res && typeof res === 'object' && res.data && typeof res.data === 'object')
            ? res.data
            : (res && typeof res === 'object' ? res : null);
        if (!data) return null;

        const nameBn = String(data.nameBn || '').trim();
        const nameEn = String(data.nameEn || '').trim();
        const name = String(data.name || nameBn || nameEn || '').trim();
        const usableFn = typeof isUsableName === 'function' ? isUsableName : (v => typeof v === 'string' && v.trim().length > 1);
        const nameCandidates = [...new Set([name, nameBn, nameEn].filter(usableFn))];
        return (name || nameBn || nameEn) ? { name, nameBn, nameEn, nameCandidates } : null;
    } catch (_) {
        return null;
    }
}

async function routeDuplicateDobNameToBotLid({ office, media, info, candidates }) {
    const botLid = getBotOwnLidJid();
    if (!botLid || typeof client?.sendMessage !== 'function') return false;

    const lines = candidates.map((r, i) => {
        const id = r.customerChatId || r.customerId || r.customerPhone || '-';
        const nm = r.name || r.nameBn || r.nameEn || '-';
        const appNo = r.applicationNumber || r.formatSerial || '-';
        return `${i + 1}. ${nm} | App: ${appNo} | ID: ${id}`;
    }).join('\n');

    const sent = await client.sendMessage(botLid, {
        image: media?.buffer || media,
        mimetype: media?.mimetype || 'image/jpeg',
        caption: `⚠️ একই DOB ও নামে একাধিক আইডি মিলেছে (১১:৫০ উইন্ডো):\n${lines}\n\nযে আইডিতে পাঠাতে চান সেটি থেকে 👎 রিঅ্যাকশন দিন।`
    });

    const msgId = sent?.key?.id || sent?.id?._serialized || '';
    if (msgId) {
        pendingBotLidThumbsDownMap.set(msgId, {
            createdAt: Date.now(),
            office,
            media,
            info,
            candidates
        });
    }
    return true;
}

async function handleThumbsDownDelivery(msg) {
    const rx = msg?.message?.reactionMessage || msg?.raw?.message?.reactionMessage;
    if (!rx || String(rx.text || '').trim() !== '👎') return false;

    const targetMsgId = String(rx.key?.id || '').trim();
    const pending = targetMsgId ? pendingBotLidThumbsDownMap.get(targetMsgId) : null;
    if (!pending) return false;

    const reactorJid = String(
        msg?.key?.participant ||
        msg?.key?.participantAlt ||
        msg?.sender ||
        msg?.participant ||
        rx.key?.participant ||
        msg?.key?.remoteJid ||
        msg?.from ||
        ''
    ).trim();
    if (!reactorJid) return false;

    const reactorDigits = reactorJid.split('@')[0].split(':')[0].replace(/\D/g, '');
    const matchedRec = (pending.candidates || []).find(c => {
        const ids = [c?.customerChatId, c?.customerId, c?.customerPhone, c?.groupId].filter(Boolean);
        return ids.some(id => String(id).split('@')[0].split(':')[0].replace(/\D/g, '') === reactorDigits);
    });

    const targetRecord = matchedRec
        ? { ...matchedRec, customerChatId: reactorJid, customerId: reactorJid }
        : { ...(pending.candidates?.[0] || {}), customerChatId: reactorJid, customerId: reactorJid };

    const ok = await sendMatchedOfficeCertificate(
        { from: reactorJid, id: { _serialized: targetMsgId } },
        targetRecord,
        pending.office,
        pending.media,
        pending.info
    );
    if (ok) {
        pendingBotLidThumbsDownMap.delete(targetMsgId);
    }
    return ok;
}


const LOCKED_DOB_DB_FILE = path.join(__dirname, 'lockedDeliveredDobs.json');
const lockedDeliveredDobMap = new Map();

function loadLockedDeliveredDobs() {
    try {
        if (!fs.existsSync(LOCKED_DOB_DB_FILE)) return;
        const raw = JSON.parse(fs.readFileSync(LOCKED_DOB_DB_FILE, 'utf8'));
        lockedDeliveredDobMap.clear();
        if (raw && typeof raw === 'object') {
            for (const [dobKey, meta] of Object.entries(raw)) {
                const k = String(dobKey || '').trim();
                if (k) lockedDeliveredDobMap.set(k, meta || { lockedAt: Date.now() });
            }
        }
    } catch (e) {
        console.log('⚠️ LOAD LOCKED DOB FAILED →', e?.message || e);
    }
}

function saveLockedDeliveredDobs() {
    try {
        const obj = {};
        for (const [k, v] of lockedDeliveredDobMap.entries()) {
            obj[k] = v;
        }
        fs.writeFileSync(LOCKED_DOB_DB_FILE, JSON.stringify(obj, null, 2), 'utf8');
    } catch (e) {
        console.log('⚠️ SAVE LOCKED DOB FAILED →', e?.message || e);
    }
}

function normalizeDobLockKey(dobRaw) {
    if (!dobRaw) return '';
    return (typeof officeMatcher?.normalizeBirthDate === 'function'
        ? officeMatcher.normalizeBirthDate(dobRaw)
        : String(dobRaw || '')
    ).trim();
}

function normalizeApplicationLockKey(applicationNumber) {
    return String(applicationNumber || '').trim();
}

function isDobLocked(dobRaw, applicationNumber) {
    loadLockedDeliveredDobs();
    const dobKey = normalizeDobLockKey(dobRaw);
    const appKey = normalizeApplicationLockKey(applicationNumber);
    if (!dobKey || !appKey) return false;

    // Application Number is the unique delivery identity. Legacy DOB-keyed
    // entries are inspected by their stored applicationNumber, never by DOB alone.
    for (const meta of lockedDeliveredDobMap.values()) {
        if (!meta || typeof meta !== 'object') continue;
        const lockedApp = normalizeApplicationLockKey(meta.applicationNumber);
        const lockedDob = normalizeDobLockKey(meta.dob || '');
        if (lockedApp && lockedApp === appKey && (!lockedDob || lockedDob === dobKey)) {
            return true;
        }
    }
    return false;
}

function lockDeliveredDob(dobRaw, meta = {}) {
    const dobKey = normalizeDobLockKey(dobRaw);
    const appKey = normalizeApplicationLockKey(meta.applicationNumber);
    if (!dobKey || !appKey) {
        console.log(`⚠️ DELIVERY LOCK NOT CREATED → missing DOB/Application Number (dob=${dobKey || '-'}, app=${appKey || '-'})`);
        return false;
    }
    loadLockedDeliveredDobs();
    const lockKey = `APP:${appKey}`;
    lockedDeliveredDobMap.set(lockKey, {
        dob: dobKey,
        lockedAt: Date.now(),
        targetJid: String(meta.targetJid || '').trim(),
        applicationNumber: appKey,
        officeId: String(meta.officeId || '').trim()
    });
    saveLockedDeliveredDobs();
    console.log(`🔒 APPLICATION LOCKED → app=${appKey} dob=${dobKey} (target=${meta.targetJid || '-'})`);
    return true;
}

function unlockDeliveredDob(dobRaw) {
    loadLockedDeliveredDobs();
    const rawStr = String(dobRaw || '').trim();
    if (!rawStr) return false;
    if (/^(?:all|\*)$/i.test(rawStr)) {
        const count = lockedDeliveredDobMap.size;
        lockedDeliveredDobMap.clear();
        saveLockedDeliveredDobs();
        console.log(`🔓 ALL DOB LOCKS CLEARED → ${count} entry(s)`);
        return count > 0;
    }
    const k = normalizeDobLockKey(rawStr);
    if (!k) return false;
    let removed = 0;
    for (const [lockKey, meta] of lockedDeliveredDobMap.entries()) {
        const lockedDob = normalizeDobLockKey(meta?.dob || lockKey);
        if (lockKey === k || lockedDob === k) {
            lockedDeliveredDobMap.delete(lockKey);
            removed++;
        }
    }
    if (!removed) return false;
    saveLockedDeliveredDobs();
    console.log(`🔓 DOB UNLOCKED → ${k} (${removed} application lock(s))`);
    return true;
}

function rememberApplicationForOfficeMatch(message, app) {
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) return;
    if (!app || !app.applicationNumber) return;

    const customerChatId =
        String(app.customerChatId || app.customerId || '').trim() ||
        (message ? officeIdentity.mappingOwner(config, message) : '') ||
        String(app.sender || app.source || '').trim();
    if (!customerChatId) {
        console.log(`[APPLICATION OWNER MISSING] app=${app.applicationNumber}`);
        return;
    }
    if (!officeIdentity.allowedOwner(config, client, customerChatId)) {
        console.log('[V337 APPLICATION OWNER BLOCKED]', customerChatId);
        return;
    }

    const applicationNumber = String(app.applicationNumber).trim();
    const normalizedDob = officeMatcher.normalizeBirthDate(app.birthDate || '') || null;
    const messageBody = String(message?.body || '');
    const candidates = [
        ...(Array.isArray(app.nameCandidates) ? app.nameCandidates : []),
        app.nameBn,
        app.nameEn,
        app.name,
        messageBody ? extractName(messageBody) : ''
    ].filter(isUsableName);

    const now = Date.now();
    const officeId = String(app.officeId || app.officeName || '').trim() || 'OFFICE';
    const record = {
        recordType: 'application',
        successful: true,
        applicationStatus: 'successful',
        applicationNumber,
        birthDate: normalizedDob,
        customerChatId,
        groupId: customerChatId.endsWith('@g.us') ? customerChatId : (app.groupId || ''),
        customerId: app.customerId || customerChatId,
        customerPhone: app.customerPhone || (() => {
            const rk = message?.raw?.key || {};
            return canonicalNumberForConfig(rk.remoteJidAlt || rk.participantAlt || '') || '';
        })(),
        name: app.name || candidates[0] || '',
        nameBn: app.nameBn || '',
        nameEn: app.nameEn || '',
        nameCandidates: [...new Set(candidates)],
        officeId,
        officeName: app.officeName || officeId,
        officeNumber: cleanNumber(app.officeNumber || app.target || ''),
        deliveredCount: Number(app.deliveredCount || 0),
        createdAt: app.createdAt || now,
        updatedAt: now,
        expiresAt: Number(app.createdAt || now) + 5 * 86400000
    };

    const key = officeMatchRecordKey(record);
    const previous = officeMatchApplications.get(key);
    if (previous) {
        record.birthDate = normalizedDob || previous.birthDate || null;
        record.customerPhone = record.customerPhone || previous.customerPhone || '';
        record.name = record.name || previous.name || '';
        record.nameBn = record.nameBn || previous.nameBn || '';
        record.nameEn = record.nameEn || previous.nameEn || '';
        record.officeId = (app.officeId || previous.officeId || record.officeId);
        record.officeName = (app.officeName || previous.officeName || record.officeName);
        record.nameCandidates = [...new Set([
            ...(previous.nameCandidates || []),
            ...record.nameCandidates
        ])];
        record.createdAt = previous.createdAt || record.createdAt;
        record.expiresAt = Math.min(
            Number(previous.expiresAt || record.expiresAt),
            Number(record.createdAt) + 5 * 86400000
        );
    }

    officeMatchApplications.set(key, record);
    if (!saveOfficeMatchApplications()) {
        officeMatchApplications.delete(key);
        if (previous) officeMatchApplications.set(key, previous);
        throw new Error('Office application mapping save failed');
    }

    console.log(
        `[APPLICATION SAVED] ${applicationNumber} | DOB=${record.birthDate || 'PENDING'} | ID=${customerChatId}`
    );
    return record;
}

function officeBusinessDateKeyDhaka(nowMs = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Dhaka',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(new Date(nowMs));
    const map = {};
    for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = p.value;
    }
    const year = Number(map.year || 1970);
    const month = Number(map.month || 1);
    const day = Number(map.day || 1);
    const hour = Number(map.hour || 0);
    // Bangladesh operational day rolls over at 03:00 Asia/Dhaka.
    // Hours 00:00..02:59 still belong to the previous operational date.
    const shiftDays = hour < 3 ? -1 : 0;
    const utcAnchor = new Date(Date.UTC(year, month - 1, day + shiftDays, 12, 0, 0));
    return utcAnchor.toISOString().slice(0, 10);
}

function officeMatchSerial(record) {
    const bdDateKey = officeBusinessDateKeyDhaka();
    const jidKey = String(record?.customerChatId || record?.customerId || '').trim();
    const key = `OFFICE_MATCH:${bdDateKey}:${jidKey}`;

    const fileCount = Number(officeTargetDeliveryCounts.get(key) || 0);
    const memCount = Number(dailyCounts.get(key) || 0);
    const n = Math.max(fileCount, memCount) + 1;

    dailyCounts.set(key, n);
    officeTargetDeliveryCounts.set(key, n);
    try {
        saveTargetDeliverySerials();
    } catch (_) {}

    return serialEmoji(n);
}

async function resolveCustomerDeliveryTarget(record) {
    const rawGroup = String(record?.groupId || '').trim();
    const rawChat = String(record?.customerChatId || '').trim();
    const raw = rawGroup.endsWith('@g.us') ? rawGroup : rawChat;
    if (!officeIdentity.allowedOwner(config,client,raw)) return '';

    // Office Return must go back to the EXACT WhatsApp JID that created the
    // saved application/format mapping. A WhatsApp @lid is already a valid
    // destination ID; never try to derive a phone/@c.us target from it.
    // Converting opaque LIDs via contact.id.user can produce bogus targets
    // such as `46@c.us`, which sends nowhere (or risks the wrong recipient).
    if (raw.endsWith('@g.us')) {
        console.log(`🔗 OFFICE RETURN EXACT GROUP JID → ${raw}`);
        return raw;
    }
    if (raw.endsWith('@lid')) {
        console.log(`🔗 OFFICE RETURN EXACT JID → ${raw}`);
        return raw;
    }

    if (raw.endsWith('@c.us')) return raw;
    if (raw.includes('@')) return raw;

    // Legacy records may contain only a plain phone number. Only those old
    // records are normalized to @c.us.
    const number = canonicalNumberForConfig(raw);
    return number ? `${number}@c.us` : '';
}

function sanitizeCertificatePersonName(val, lang = 'any') {
    let txt = String(val || '').replace(/[\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!txt) return '';
    txt = txt.replace(/[\uFFFD]+/g, '').replace(/\s+/g, ' ').trim();
    const nonNamePhrases = /(?:birth\s*registration\s*number|birtn\s*registrauion\s*number|date\s*of\s*birth|det\s*of\s*brt|date\s*of\s*registration|date\s*of\s*issuance|issue\s*date|registration\s*date|permanent\s*address|place\s*of\s*birth|registered\s*person\s*name|government\s*of\s*the\s*people|registrar|city\s*corporation|sex\s*:?\s*(?:male|female)|জন্ম\s*নিবন্ধন\s*সনদ|নিবন্ধিত\s*ব্যক্তির\s*নাম|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|নিবন্ধনের\s*তারিখ|ইস্যু\s*তারিখ)/i;
    if (nonNamePhrases.test(txt)) return '';
    const junk = /^(?:সরকার|সরকার্ক|বাংলাদেশ|বাংলাদেশী|জন্ম\s*নিবন্ধন|সনদ|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|ঠিকানা|জন্মস্থান|মাতা|পিতা|লিঙ্গ|birth|registration|certificate|date|sex|gender|male|female|nationality|bangladeshi|address|place\s*of\s*birth|zone|dhaka|ward|district|নাচ|রপৃর|দে\s*শপ\s*পা|চার\s*এলি\s*পাটা\s*আনা|ডল\.?\s*\d+|\d+)$/i;
    if (lang === 'bn') {
        let bnPart = txt.replace(/name\s*:\s*[A-Za-z][A-Za-z .]{1,60}$/i, '').trim();
        bnPart = bnPart.replace(/^(?:[:ঃ\-\s]+|নিবন্ধিত\s*ব্যক্তির\s*নাম|registered\s*person\s*name|নাম\s*\(বাংলা\)|name\s*\(en\)|নাম|name)\s*[:ঃ\-]?\s*/i, '').trim();
        const bnOnly = bnPart.replace(/[A-Za-z0-9:ঃ/\-()]+/g, ' ').replace(/\s+/g, ' ').trim();
        const words = bnOnly.split(/\s+/).filter(Boolean);
        const totalChars = bnOnly.replace(/\s+/g, '').length;
        const tooShortWords = words.length > 0 && words.every(w => w.length <= 2);
        if (!bnOnly || totalChars < 4 || words.length < 2 || words.length > 5 || tooShortWords || junk.test(bnOnly) || nonNamePhrases.test(bnOnly)) return '';
        return bnOnly;
    }
    if (lang === 'en') {
        let enPart = txt.replace(/[\u0980-\u09ff:ঃ/\-'()]+/g, ' ').replace(/\s+/g, ' ').trim();
        enPart = enPart.replace(/^(?:registered\s*person\s*name|name\s*\(en\)|\bname\b)\s*[:\-]?\s*/i, '').trim();
        const words = enPart.split(/\s+/).filter(Boolean);
        const totalChars = enPart.replace(/[^A-Za-z]/g, '').length;
        const tooShortWords = words.length > 0 && words.every(w => w.length <= 2);
        if (!/^[A-Za-z][A-Za-z .]{1,55}$/.test(enPart) || totalChars < 3 || words.length < 1 || words.length > 5 || tooShortWords || junk.test(enPart) || nonNamePhrases.test(enPart) || /^(?:sex|male|female|gender|name)$/i.test(enPart)) return '';
        return enPart;
    }
    return !txt || txt.length < 3 || junk.test(txt) || nonNamePhrases.test(txt) ? '' : txt;
}

function formatOfficeBrnTableFromInfo(info = {}, record = null) {
    const rawLines = String(info?.rawText || '').split(/\r?\n/).map(x => String(x || '').trim()).filter(Boolean);
    let nameBn = sanitizeCertificatePersonName(info?.nameBn || '', 'bn');
    let nameEn = sanitizeCertificatePersonName(info?.nameEn || '', 'en');
    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        const prev = i > 0 ? rawLines[i - 1] : '';
        const next = i + 1 < rawLines.length ? rawLines[i + 1] : '';
        const hasNameWord = /(?:^|\b)(?:name|নাম)(?:\b|$)/i.test(line);
        if (hasNameWord) {
            const parts = line.split(/(?:name\s*\(en\)|\bname\b|নাম\s*\(বাংলা\)|\bনাম\b)/i);
            const leftSide = parts[0] || '';
            const rightSide = parts.slice(1).join(' ') || '';
            if (!nameBn) {
                nameBn = sanitizeCertificatePersonName(leftSide, 'bn') || sanitizeCertificatePersonName(prev, 'bn');
            }
            if (!nameEn) {
                nameEn = sanitizeCertificatePersonName(rightSide, 'en') || sanitizeCertificatePersonName(next, 'en');
            }
        }
    }
    if (!nameBn || !nameEn) {
        for (let i = 0; i < rawLines.length; i++) {
            const line = rawLines[i];
            const next = rawLines[i + 1] || '';
            if (!nameBn && /নিবন্ধিত\s*ব্যক্তির\s*নাম|নাম\s*\(বাংলা\)|নাম\s*:/i.test(line)) {
                const afterColon = line.split(/[:ঃ]/).slice(1).join(':');
                nameBn = sanitizeCertificatePersonName(afterColon, 'bn') || sanitizeCertificatePersonName(next, 'bn');
            }
            if (!nameEn && /registered\s*person\s*name|name\s*\(en\)/i.test(line)) {
                const mEn = line.match(/(?:registered\s*person\s*name|name\s*\(en\))\s*[:\-]?\s*([A-Za-z][A-Za-z .]{1,60})/i);
                nameEn = sanitizeCertificatePersonName(mEn && mEn[1] ? mEn[1] : next, 'en');
            }
        }
    }
    const namesArr = Array.isArray(info?.names) ? info.names.map(x => String(x || '').trim()).filter(Boolean) : [];
    if (!nameBn) {
        for (const cand of namesArr) {
            const cleaned = sanitizeCertificatePersonName(cand, 'bn');
            if (cleaned) { nameBn = cleaned; break; }
        }
    }
    if (!nameEn) {
        for (const cand of namesArr) {
            const cleaned = sanitizeCertificatePersonName(cand, 'en');
            if (cleaned) { nameEn = cleaned; break; }
        }
    }
    if (!nameBn) nameBn = sanitizeCertificatePersonName(record?.nameBn || record?.name || '', 'bn');
    if (!nameEn) nameEn = sanitizeCertificatePersonName(record?.nameEn || '', 'en');
    const brnDigits = String(info?.birthRegistrationNumber || '').replace(/\D/g, '');
    const brn = /^\d{17}$/.test(brnDigits) ? brnDigits : '';
    const dobNorm = String(info?.birthDate || record?.birthDate || '').trim();
    let dobSlash = '';
    const ym = dobNorm.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
    if (ym) dobSlash = `${ym[3]}/${ym[2]}/${ym[1]}`;
    else if (/^\d{2}\/\d{2}\/\d{4}$/.test(dobNorm)) dobSlash = dobNorm;
    const linesOut = [];
    if (nameBn) linesOut.push(`নাম (বাংলা): ${nameBn}`);
    if (nameEn) linesOut.push(`Name (EN): ${nameEn}`);
    if (brn) linesOut.push(`BRN: ${brn}`);
    if (dobSlash) linesOut.push(`DOB: ${dobSlash}`);
    return { text: linesOut.join('\n'), nameBn, nameEn, brn, dob: dobSlash };
}

function recordHasDeliveredBrn(record, brn, dobNorm) {
    if (!record || !brn) return false;
    const cleanBrn = String(brn).replace(/\D/g, '');
    if (!/^\d{17}$/.test(cleanBrn)) return false;
    const list = Array.isArray(record.deliveredBrns) ? record.deliveredBrns : [];
    return list.some(item => {
        if (!item) return false;
        const b = String(typeof item === 'string' ? item : item.brn || '').replace(/\D/g, '');
        const d = typeof item === 'string' ? '' : String(item.dob || '').trim();
        return b === cleanBrn && (!dobNorm || !d || d === dobNorm);
    });
}

function attachDeliveredBrnToRecord(record, brn, dobNorm, tableObj = {}) {
    if (!record || !brn) return false;
    const cleanBrn = String(brn).replace(/\D/g, '');
    if (!/^\d{17}$/.test(cleanBrn)) return false;
    if (!Array.isArray(record.deliveredBrns)) record.deliveredBrns = [];
    const exists = record.deliveredBrns.some(item => {
        const b = String(typeof item === 'string' ? item : item.brn || '').replace(/\D/g, '');
        const d = typeof item === 'string' ? '' : String(item.dob || '').trim();
        return b === cleanBrn && (!dobNorm || !d || d === dobNorm);
    });
    if (!exists) {
        record.deliveredBrns.push({
            brn: cleanBrn,
            dob: dobNorm || '',
            nameBn: tableObj.nameBn || '',
            nameEn: tableObj.nameEn || '',
            deliveredAt: Date.now()
        });
        record.updatedAt = Date.now();
        const key = officeMatchRecordKey(record);
        officeMatchApplications.set(key, record);
        saveOfficeMatchApplications();
    }
    return !exists;
}

function formatEmojiSerial(n) {
    const digitsMap = { '0': '0️⃣', '1': '1️⃣', '2': '2️⃣', '3': '3️⃣', '4': '4️⃣', '5': '5️⃣', '6': '6️⃣', '7': '7️⃣', '8': '8️⃣', '9': '9️⃣' };
    const numStr = String(Math.max(1, Number(n) || 1));
    const em = [...numStr].map(ch => digitsMap[ch] || ch).join('');
    return `${em}✅`;
}

function canonicalOfficeDeliveryKey(raw) {
    const value = String(raw || "").trim().replace(/^OFFICE_(?:ID|NUMBER|NAME):/i, "");
    if (!value) return "OFFICE_UNKNOWN";
    const normalized = typeof normalizeOfficeZoneToken === "function"
        ? String(normalizeOfficeZoneToken(value) || "").trim()
        : String(normalizeOfficeCounterKey(value) || "").trim();
    const zone = normalized.match(/^(?:ZON|ZONE)_?(\d{1,2})$/i);
    if (zone) return "ZONE_" + String(Number(zone[1])).padStart(2, "0");
    return normalized || "OFFICE_UNKNOWN";
}

function officeDeliveryCounterScope(office, record = {}) {
    const officeId = String(office?.id || record?.officeId || "").trim();
    if (officeId) return canonicalOfficeDeliveryKey(officeId);
    const officeNumber = String(office?.number || record?.officeNumber || "").trim();
    if (officeNumber) return canonicalOfficeDeliveryKey(officeNumber);
    const officeName = String(office?.name || record?.officeName || "").trim();
    if (officeName) return canonicalOfficeDeliveryKey(officeName);
    return "OFFICE_UNKNOWN";
}

function nextTargetDeliverySerial(targetJid, officeHint = "") {
    const bdDateKey = officeBusinessDateKeyDhaka();
    const jidKey = String(targetJid || "").trim() || "CUSTOMER_UNKNOWN";
    const offKey = canonicalOfficeDeliveryKey(officeHint);
    const key = bdDateKey + "::" + offKey + "::" + jidKey;
    loadTargetDeliverySerials();
    let previous = Number(officeTargetDeliveryCounts.get(key) || 0);
    const aliases = [];
    for (const [storedKey, storedValue] of officeTargetDeliveryCounts.entries()) {
        const parts = String(storedKey).split("::");
        if (parts.length !== 3 || parts[0] !== bdDateKey || parts[2] !== jidKey) continue;
        if (canonicalOfficeDeliveryKey(parts[1]) !== offKey) continue;
        const count = Number(storedValue || 0);
        if (Number.isFinite(count) && count > 0) previous = Math.max(previous, Math.floor(count));
        if (storedKey !== key) aliases.push(storedKey);
    }
    for (const alias of aliases) officeTargetDeliveryCounts.delete(alias);
    const cur = previous + 1;
    officeTargetDeliveryCounts.set(key, cur);
    saveTargetDeliverySerials();
    console.log("🔢 OFFICE RETURN SERIAL → date=" + bdDateKey + " office=" + offKey + " customer=" + jidKey + " previous=" + previous + " next=" + cur);
    return cur;
}
async function sendMatchedOfficeCertificate(message, record, office, media, info = null) {
    if (!media) return false;
    const deliveryTarget = await resolveCustomerDeliveryTarget(record);
    if (!deliveryTarget) return false;
    const tableObj = formatOfficeBrnTableFromInfo(info || {}, record);
    const serialNum = nextTargetDeliverySerial(deliveryTarget, officeDeliveryCounterScope(office, record));
    const serialLine = formatEmojiSerial(serialNum);
    const caption = [tableObj.text, serialLine].filter(Boolean).join('\n');
    await sendMediaSafely(deliveryTarget, media, { caption });
    const dobNorm = officeMatcher.normalizeBirthDate(info?.birthDate || record.birthDate) || '';
    lockDeliveredDob(dobNorm || record.birthDate, {
        targetJid: deliveryTarget,
        applicationNumber: record.applicationNumber || record.formatSerial || '',
        officeId: office?.id || office?.number || ''
    });
    if (tableObj.brn) {
        attachDeliveredBrnToRecord(record, tableObj.brn, dobNorm, tableObj);
    }
    // Persist only after WhatsApp accepted the outgoing media; use a stable source-message/customer key.
    const sourceMediaId = String(message?.id?._serialized || message?.raw?.key?.id || '').trim();
    deliveryAccounting.add({type:'delivered',deliveryKey:sourceMediaId ? JSON.stringify([sourceMediaId,deliveryTarget]) : undefined,officeId:String(office?.id||office?.number||''),officeName:office?.name||'',customerJid:deliveryTarget,customerPhone:record.customerPhone||'',applicationNumber:record.applicationNumber||'',formatSerial:record.formatSerial||'',formatName:record.formatName||record.formatSerial||'',applicantName:tableObj.nameBn||tableObj.nameEn||record.applicantName||record.nameBn||record.nameEn||record.name||record.customerName||'',serviceType:record.applicationNumber?'application':'format',dob:dobNorm,brn:tableObj.brn||'',deliverySerial:serialNum});
    console.log(`📤 OFFICE CERTIFICATE MATCHED → ${record.applicationNumber || record.formatSerial || record.recordType || 'customer'} → ${deliveryTarget} → serial=${serialNum}${tableObj.brn ? ' → brn=' + tableObj.brn : ''}`);
    return true;
}

function extractOfficeApplicationNumber(text) {
    // Customer/application intake uses exactly 9 digits. Office image/PDF
    // matching intentionally does NOT depend on any application/reference
    // number found in the image or caption.
    const raw = digits(String(text || ''));
    const m = raw.match(/(?<!\d)\d{9}(?!\d)/);
    return m ? m[0] : null;
}

function findOfficeMatchRecordByApplicationNumber(applicationNumber, officeId = null) {
    if (!applicationNumber) return null;
    const matches = [...officeMatchApplications.values()].filter(record =>
        String(record?.applicationNumber || '') === String(applicationNumber)
    );
    if (!matches.length) return null;
    if (officeId) {
        const sameOffice = matches.find(r => String(r.officeId || '') === String(officeId));
        if (sameOffice) return sameOffice;
    }
    return matches.length === 1 ? matches[0] : null;
}

function normalizeOfficeZoneToken(val) {
    const raw = String(val || '').trim().toLowerCase();
    if (!raw) return '';
    const m = raw.match(/(?:zon(?:e)?|অঞ্চল|জোন)\s*[-_:\s]*([0-9০-৯]{1,2})/i);
    if (m) {
        const bn = '০১২৩৪৫৬৭৮৯';
        const num = String(m[1]).replace(/[০-৯]/g, d => String(bn.indexOf(d)));
        return 'ZON_' + String(Number(num)).padStart(2, '0');
    }
    if (/^(north|zon_10|zon-10|zone-10|উত্তর)$/i.test(raw)) return 'ZON_10_NORTH';
    if (/zon_10_south|zon-10.*south|দক্ষিণ/i.test(raw)) return 'ZON_10_SOUTH';
    return raw.replace(/[^a-z0-9\u0980-\u09FF]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
}

function isZone06Office(office) {
    const toks = incomingOfficeTokens(office);
    return toks.includes('ZON_06');
}

function recordOfficeTokens(record) {
    return [
        record?.officeId,
        record?.officeName,
        record?.zone
    ].map(normalizeOfficeZoneToken).filter(Boolean);
}

function incomingOfficeTokens(office) {
    return [
        office?.id,
        office?.name,
        office?.number
    ].map(normalizeOfficeZoneToken).filter(Boolean);
}

function officeIdentityKeys(officeOrRecord, senderRaw = '') {
    const phoneCandidates = [
        officeOrRecord?.number,
        officeOrRecord?.officeNumber,
        officeOrRecord?.customerPhone,
        officeOrRecord?.phone
    ].map(v => String(canonicalNumberForConfig(v || '') || '').trim()).filter(Boolean);

    const idCandidates = [
        ...(Array.isArray(officeOrRecord?.whatsappIds) ? officeOrRecord.whatsappIds : []),
        officeOrRecord?.customerChatId,
        officeOrRecord?.customerId,
        officeOrRecord?.source,
        officeOrRecord?.sender,
        senderRaw
    ].map(v => String(v || '').trim()).filter(Boolean);

    const normalizedIds = [];
    for (const rawId of idCandidates) {
        normalizedIds.push(rawId.toLowerCase());
        const canonPhone = String(canonicalNumberForConfig(rawId) || '').trim();
        if (canonPhone) phoneCandidates.push(canonPhone);
    }

    return {
        phones: [...new Set(phoneCandidates)],
        ids: [...new Set(normalizedIds)]
    };
}

function hasSameOfficeContactIdentity(incomingOffice, record, senderRaw = '') {
    const incKeys = incomingOfficeTokens(incomingOffice);
    const recKeys = recordOfficeTokens(record);
    if (incKeys.length && recKeys.length && incKeys.some(t => recKeys.includes(t))) {
        return true;
    }

    const incId = officeIdentityKeys(incomingOffice, senderRaw);
    const recId = officeIdentityKeys(record);
    if (incId.phones.length && recId.phones.length && incId.phones.some(p => recId.phones.includes(p))) {
        return true;
    }
    if (incId.ids.length && recId.ids.length && incId.ids.some(i => recId.ids.includes(i))) {
        return true;
    }
    return false;
}

function officeIdentityMatchesRecord(info, record, config, incomingOffice = null) {
    if (!record) return false;
    const expectedDob = officeMatcher.normalizeBirthDate(record.birthDate);
    const actualDob = officeMatcher.normalizeBirthDate(info?.birthDate);
    if (actualDob && expectedDob && actualDob !== expectedDob) return false;
    if (actualDob && !expectedDob) return false;

    if (!isZone06Office(incomingOffice)) {
        const incToks = incomingOfficeTokens(incomingOffice);
        const recToks = recordOfficeTokens(record);
        if (incToks.length && recToks.length) {
            const sameZone = incToks.some(t => recToks.includes(t));
            const sameContact = hasSameOfficeContactIdentity(incomingOffice, record);
            if (!sameZone && !sameContact) return false;
        }
    }
    return true;
}

async function queueOfficeMedia(officeKey, job) {
    const key = String(officeKey || 'OFFICE');
    const previous = officeMediaQueues.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(job);
    officeMediaQueues.set(key, current);
    try { return await current; }
    finally { if (officeMediaQueues.get(key) === current) officeMediaQueues.delete(key); }
}

const officeDobManualPromptMap = new Map();

function quotedTargetIdOfAdapter(message){
    const raw=message?.raw?.message||{};
    const ctx=raw.extendedTextMessage?.contextInfo||raw.imageMessage?.contextInfo||raw.documentMessage?.contextInfo||raw.videoMessage?.contextInfo||{};
    return String(ctx.stanzaId||'');
}
async function handleManualOfficeDobReply(message){
    if(!message?.fromMe) return false;
    const targetId=quotedTargetIdOfAdapter(message);
    const pendingId=officeDobManualPromptMap.get(targetId);
    if(!pendingId) return false;
    const dob=officeMatcher.normalizeBirthDate(cleanText(message.body||''));
    if(!dob){ await send(message.from,'পূর্ণ জন্মতারিখ দিন: DD/MM/YYYY'); return true; }
    const pending=deliveryAccounting.getPending(pendingId);
    if(!pending){ officeDobManualPromptMap.delete(targetId); return true; }
    deliveryAccounting.updatePending(pendingId,{dob});
    // Candidate lookup is intentionally exact full-DOB and still obeys the hard 5-day map.
    const candidates=global.__BDRIS_MANUAL_OFFICE_CANDIDATES(pendingId);
    if(!candidates.length){ await send(message.from,`⚠️ ${dob} জন্মতারিখে ৫ দিনের কোনো Customer mapping পাওয়া যায়নি। Control Center থেকে pending image manually মিলাতে পারবেন।`); return true; }
    if(candidates.length>1){
        await send(message.from,`⚠️ ${dob} জন্মতারিখে ${candidates.length}টি mapping মিলেছে। ভুল ID-তে না পাঠিয়ে image Pending রাখা হয়েছে—Control Center → Unmatched/Failed থেকে সঠিক Customer নির্বাচন করে পাঠান।`);
        return true;
    }
    const result=await global.__BDRIS_MANUAL_OFFICE_SEND_TARGET(pendingId,candidates[0].jid,candidates[0].applicationNumber||'');
    officeDobManualPromptMap.delete(targetId);
    await send(message.from,`✅ ${dob} → ১টি exact Customer mapping-এ Office image পাঠানো হয়েছে।`);
    return !!result?.ok;
}

async function handleOfficeImageMatch(message, resolvedOffice = null) {
    reloadRuntimeConfigIfChanged();
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) return false;
    if (config.OFFICE_DOB_MATCH_DELIVERY_ENABLED === false) return false;
    if (!message.hasMedia) return false;

    const office = resolvedOffice || await resolveOfficeByIncomingChat(message.from, message);
    if (!office) return false;

    // Every Office configured in Dashboard/Config is a trusted Office source.
    // AUTO_OFFICE_ROUTING_SOURCES are Customer -> Office mappings and are never
    // used to decide whether an incoming sender is an Office.

    // CRITICAL LOOP GUARD: an image sent BY THIS BOT/account into an Office chat
    // is an outgoing routing copy, not an Office-returned certificate. Baileys
    // can surface that group message again as a media upsert with fromMe=true.
    // Never OCR, DOB-match, or forward our own outgoing copy to a customer.
    if (message.fromMe === true) {
        console.log(`⏭️ OFFICE OUTGOING MEDIA IGNORED → own message is not an Office return → ${message.from || ''} → ${message.id?._serialized || ''}`);
        return true;
    }

    const msgMime = String(message?.mimetype || message?.raw?.message?.documentMessage?.mimetype || message?.raw?.message?.imageMessage?.mimetype || '').toLowerCase();
    const hasAudioOrVideo = Boolean(message?.raw?.message?.audioMessage || message?.raw?.message?.videoMessage || msgMime.startsWith('audio/') || msgMime.startsWith('video/'));
    if (hasAudioOrVideo || (msgMime && !msgMime.startsWith('image/') && !msgMime.includes('pdf'))) {
        console.log(`⏭️ OFFICE NON-DOC/IMAGE MEDIA IGNORED → mime=${msgMime || 'audio/video'} → ${message.from || ''} → ${message.id?._serialized || ''}`);
        return true;
    }

    const mediaId = message.id && message.id._serialized ? message.id._serialized : null;
    if (mediaId && officeMatchedMedia.has(mediaId)) return true;
    if (mediaId) officeMatchedMedia.add(mediaId);

    return queueOfficeMedia(office.id || office.number, async () => {
      try {
        const media = await downloadMediaWithRetry(message);
        if (!media) return true;
        const dlMime = String(media.mimetype || '').toLowerCase();
        if (!dlMime.startsWith('image/') && !dlMime.includes('pdf')) {
            console.log(`⏭️ OFFICE DOWNLOADED NON-IMAGE/PDF SKIPPED → mime=${dlMime || 'unknown'} → ${message.from || ''}`);
            return true;
        }
        deliveryAccounting.add({type:'received',deliveryKey:mediaId||undefined,officeId:office.id||'',officeName:office.name||'',sourceJid:String(message.from||'')});

        const info = {kind:String(media.mimetype||'').includes('pdf')?'pdf':'image',birthDate:null,names:[],rawText:'',birthRegistrationNumber:null,nameBn:'',nameEn:''};
        const guardMod = require('./office_dob_paddle_guard');
        // Gemini is primary for both office image and PDF DOB/identity extraction. Local CPU PaddleOCR runs only when AI fails.
        {
            const isPdfMedia = String(media.mimetype||'').toLowerCase().includes('pdf');
            if (typeof officeAI?.extractOfficeImageIdentity === 'function') {
                try {
                    const aiDob = await officeAI.extractOfficeImageIdentity(config, media);
                    if (aiDob?.dob) {
                        const normAiDob = officeMatcher.normalizeBirthDate(aiDob.dob) || aiDob.dob;
                        info.birthDate = normAiDob;
                        info.birthRegistrationNumber=aiDob.brn;
                        info.nameBn=sanitizeCertificatePersonName(aiDob.nameBn,'bn')||aiDob.nameBn;
                        info.nameEn=sanitizeCertificatePersonName(aiDob.nameEn,'en')||aiDob.nameEn;
                        info.names=[info.nameBn,info.nameEn].filter(Boolean);
                        ocrUsage.recordExtraction('success','gemini',isPdfMedia?'office-pdf-dob':'office-image-dob');
                        console.log(isPdfMedia?'[OFFICE PDF GEMINI PRIMARY]':'[OFFICE IMAGE GEMINI PRIMARY]', JSON.stringify({dob:normAiDob,confidence:Math.round((aiDob.confidence||0)*100)}));
                    }
                } catch (e) { console.log(isPdfMedia?'[OFFICE PDF GEMINI PRIMARY FAILED]':'[OFFICE IMAGE GEMINI PRIMARY FAILED]', e.message); }
            }
            if (!info.birthDate) {
                try {
                    const lines = await makePaddleRead(media, 'identity');
                    const lineArr = Array.isArray(lines) ? lines : [];
                    if (lineArr.length && !info.rawText) info.rawText = lineArr.join('\n');
                    if (!info.birthRegistrationNumber && lineArr.length) info.birthRegistrationNumber = officeMatcher.extractBirthRegistrationNumber(lineArr.join('\n'));
                    const extracted = await guardMod.extract(lineArr);
                    const effectiveBrn = info.birthRegistrationNumber || extracted.brn || '';
                    if (effectiveBrn && !info.birthRegistrationNumber) info.birthRegistrationNumber = effectiveBrn;
                    if (extracted.dob) {
                        info.birthDate = effectiveBrn ? guardMod.normalizeDobWithBrn(extracted.dob, effectiveBrn) : extracted.dob;
                        ocrUsage.recordExtraction('success','paddle','office-image-dob');
                        console.log('[OFFICE DOB LOCAL PADDLE FALLBACK]', JSON.stringify({dob:info.birthDate,reason:extracted.reason}));
                    } else console.log('[OFFICE DOB LOCAL PADDLE FALLBACK REVIEW]', JSON.stringify({reason:extracted.reason}));
                } catch (err) { console.log('[OFFICE DOB LOCAL PADDLE FALLBACK FAILED]', JSON.stringify({error:err.message})); }
            }
            if (!info.birthDate) ocrUsage.recordExtraction('failed','none','office-image-dob');
        }

        if ((!info.names || !info.names.length) && info.rawText) {
            try {
                const extractedNames = officeMatcher.extractNamesFromOCR(info.rawText);
                if (Array.isArray(extractedNames) && extractedNames.length) info.names = extractedNames;
            } catch (_) {}
        }
        if (info.birthDate && (!info.names || !info.names.length)) {
            try {
                const nameOCR = await officeMatcher.analyzeMedia(media, config);
                const fbNames = Array.isArray(nameOCR?.names) ? nameOCR.names : [];
                if (fbNames.length) info.names = fbNames;
                if (!info.birthRegistrationNumber && nameOCR?.birthRegistrationNumber) {
                    info.birthRegistrationNumber = nameOCR.birthRegistrationNumber;
                }
                if (nameOCR?.rawText) {
                    info.rawText = info.rawText ? `${info.rawText}\n${nameOCR.rawText}` : nameOCR.rawText;
                }
            } catch (e) { console.log('[V305 OFFICE NAME OCR FAILED]', e.message); }
        }
        if (info.rawText) {
            try {
                const reExtracted = officeMatcher.extractNamesFromOCR(info.rawText);
                if (Array.isArray(reExtracted) && reExtracted.length) {
                    const merged = [...new Set([...reExtracted, ...(info.names || [])])];
                    const hasGoodBn = merged.some(x => sanitizeCertificatePersonName(x, 'bn'));
                    const hasGoodEn = merged.some(x => sanitizeCertificatePersonName(x, 'en'));
                    if (hasGoodBn || hasGoodEn) info.names = merged;
                }
            } catch (_) {}
        }
                if ((!info.names || !info.names.length) && info.rawText) {
            const rawNameLines = String(info.rawText || '').split(/\r?\n/).map(x => String(x || '').trim()).filter(Boolean);
            const directNames = [];
            for (let i = 0; i < rawNameLines.length; i++) {
                const ln = rawNameLines[i];
                const nxt = rawNameLines[i + 1] || '';
                const bnCand = sanitizeCertificatePersonName(ln, 'bn') || sanitizeCertificatePersonName(nxt, 'bn');
                const enCand = sanitizeCertificatePersonName(ln, 'en') || sanitizeCertificatePersonName(nxt, 'en');
                if (bnCand && !directNames.includes(bnCand)) directNames.push(bnCand);
                if (enCand && !directNames.includes(enCand)) directNames.push(enCand);
            }
            if (directNames.length) info.names = directNames;
        }
        console.log(`🔎 OFFICE ${info.kind.toUpperCase()} RECEIVED → ${office.name} → ${office.id} → +${office.number}`);
        console.log('🔍 OFFICE DOC DOB:', info.birthDate || 'none');
        console.log('🔍 OFFICE DOC NAMES:', info.names || []);
        console.log('🔍 OFFICE MESSAGE BODY:', String(message.body || '').trim() || '(none)');
        const curTblPre = formatOfficeBrnTableFromInfo(info, null);
        if (!curTblPre.nameBn && typeof officeAI?.extractOfficeImageNames === 'function') {
            try {
                const aiNames = await officeAI.extractOfficeImageNames(config, media);
                const cleanAiBn = sanitizeCertificatePersonName(aiNames?.nameBn || '', 'bn');
                const cleanAiEn = sanitizeCertificatePersonName(aiNames?.nameEn || '', 'en');
                if (cleanAiBn || cleanAiEn) {
                    if (cleanAiBn) info.nameBn = cleanAiBn;
                    if (cleanAiEn && !curTblPre.nameEn) info.nameEn = cleanAiEn;
                    const mergedNames = [cleanAiBn, cleanAiEn, ...(Array.isArray(info.names) ? info.names : [])].filter(Boolean);
                    info.names = [...new Set(mergedNames)];
                    console.log(`🤖 OFFICE IMAGE BN NAME AI FALLBACK → bn=${cleanAiBn || '-'} | en=${cleanAiEn || '-'}`);
                }
            } catch (e) {
                console.log(`⚠️ OFFICE IMAGE BN NAME AI FALLBACK FAILED → ${e.message}`);
            }
        }
        persistOfficeImageReceipt(message,office,info);
        try {
            const tblAll = formatOfficeBrnTableFromInfo(info, null);
            const dobShow = info.birthDate || tblAll.dob || '-';
            const brnShow = info.birthRegistrationNumber || tblAll.brn || '-';
            const plainAll = [
                tblAll.nameBn ? `নাম (বাংলা): ${tblAll.nameBn}` : '',
                tblAll.nameEn ? `Name (EN): ${tblAll.nameEn}` : '',
                brnShow && brnShow !== '-' ? `BRN: ${brnShow}` : '',
                dobShow && dobShow !== '-' ? `DOB: ${dobShow}` : '',
                `অফিস: ${office.name || office.id || '-'}`
            ].filter(Boolean).join('\n');
            deliveryAccounting.recordOcrPlainText({
                officeId: office.id || '',
                officeName: office.name || '',
                sourceJid: String(message.from || ''),
                nameBn: tblAll.nameBn || '',
                nameEn: tblAll.nameEn || '',
                brn: brnShow !== '-' ? brnShow : '',
                dob: dobShow !== '-' ? dobShow : '',
                status: info.birthDate ? 'OCR_READ' : 'DOB_NOT_READ',
                plainText: plainAll
            });
        } catch (_) {}

        // Office image/PDF ownership is DOB-first. No 17-digit/reference
        // number is used. The Office DOB alone determines the match.
        if (!info.birthDate) {
            console.log(`⛔ OFFICE ${info.kind.toUpperCase()} MATCH BLOCKED → DOB NOT READ`);
            const pendingId=deliveryAccounting.storePending(media,{officeId:office.id||'',officeName:office.name||'',dob:'',sourceJid:String(message.from||''),reason:info.paddleUnsafe?'dob-ambiguous':'dob-not-read',destinationSnapshots:[]});
            try {
                const selfJid=String(client?.sock?.user?.id||client?.user?.id||'').replace(/:\d+@/,'@');
                if(selfJid){
                    const promptText=`⚠️ Office image থেকে DOB পড়া যায়নি।\nPending: ${pendingId}\nএই message-এ Reply করে পূর্ণ জন্মতারিখ লিখুন (DD/MM/YYYY)। একই DOB একাধিক Customer হলে Bot auto-send করবে না; Control Center থেকে সঠিক ID নির্বাচন করতে হবে।`;
                    const prompt=typeof client?.sendMessage==='function'
                        ? await client.sendMessage(selfJid,promptText)
                        : await client?.sock?.sendMessage(selfJid,{text:promptText});
                    const promptId=String(prompt?.key?.id||prompt?.id?._serialized||'');
                    if(promptId) officeDobManualPromptMap.set(promptId,pendingId);
                }
            } catch(e){ console.log('⚠️ OFFICE DOB MANUAL PROMPT FAILED →',e.message); }
            return true;
        }

        // Office certificate ownership is determined by DOB only. Do not
        // filter candidates by Zone/Office: the same customer may submit a
        // Format/Application through a different Office, and the user
        // explicitly requires all saved Application + Format DOB records to
        // participate in matching.
        const now = Date.now();
        const nowDate = new Date(now);
        const today1150 = new Date(
            nowDate.getFullYear(),
            nowDate.getMonth(),
            nowDate.getDate(),
            11, 50, 0, 0
        ).getTime();
        const windowStartMs = now >= today1150
            ? today1150
            : new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1, 11, 50, 0, 0).getTime();
        const windowEndMs = windowStartMs + 24 * 60 * 60 * 1000;
        const isIn1150Window = r => {
            const stamp = Number(r?.updatedAt || r?.createdAt || 0);
            return !!stamp && stamp >= windowStartMs && stamp < windowEndMs;
        };
        loadOfficeMatchApplications(); // include records written before a restart
        const zone06Mode = isZone06Office(office);
        const incomingRawJid = String(message?.from || '').trim();
        const sameNumberOffices = officeIdentity.phone(office.number) ? getOffices().filter(o => officeIdentity.phone(o.number) === officeIdentity.phone(office.number)) : [];
        const sharedOfficeLid = incomingRawJid.endsWith('@lid') && sameNumberOffices.length > 1;
        if (sharedOfficeLid) console.log('🔎 SHARED OFFICE LID → ' + incomingRawJid + ' → ' + sameNumberOffices.length + ' offices share number; application DOB/name matching will decide owner');
        const incZoneToks = incomingOfficeTokens(office);
        const senderFromMsg = String(message?.sender || message?.participant || '').trim();
        const records = [...officeMatchApplications.values()].filter(r => {
            if (r.recordType !== 'application' || r.successful !== true || r.applicationStatus !== 'successful') return false;
            if (!r.birthDate || !officeMatcher.normalizeBirthDate(r.birthDate)) return false;
            if (!officeIdentity.allowedOwner(config,client,r.customerChatId)) return false;
            if (!zone06Mode && !sharedOfficeLid) {
                const recZoneToks = recordOfficeTokens(r);
                if (incZoneToks.length && recZoneToks.length && !incZoneToks.some(t => recZoneToks.includes(t))) {
                    const sameContact = hasSameOfficeContactIdentity(office, r, senderFromMsg);
                    if (!sameContact) return false;
                }
            }
            return true;
        });
        let result = officeMatcher.chooseMatch
            ? officeMatcher.chooseMatch(info, records, config)
            : { status: 'none', candidates: [] };
        // Shared Office LID: never trust the first configured Office.
        // Match OCR name + DOB against every saved successful application.
        // The matched DB record's officeId/officeName remains authoritative.
        if (sharedOfficeLid) {
            const actualDobs = officeMatcher.normalizeBirthDateVariants(info?.birthDate);
            const ocrNames = Array.isArray(info?.names) ? info.names.filter(Boolean) : [];
            const threshold = Number(config.OFFICE_MATCH_NAME_THRESHOLD || 0.72);
            const margin = Number(config.OFFICE_MATCH_MIN_MARGIN || 0.10);
            const scoredAll = (actualDobs.length && ocrNames.length ? records : [])
                .filter(r => officeMatcher.normalizeBirthDateVariants(r.birthDate).some(d => actualDobs.includes(d)))
                .map(record => ({ record, nameScore: officeMatcher.nameScore(ocrNames, record), officeName: String(record.officeName || record.officeId || '').trim() }))
                .sort((a, b) => b.nameScore - a.nameScore);
            const best = scoredAll[0]; const second = scoredAll[1];

            if (best && best.nameScore >= threshold && (!second || best.nameScore - second.nameScore >= margin)) {
                result = { status: 'matched', match: { record: best.record, score: best.nameScore, nameScore: best.nameScore }, matches: [{ record: best.record, score: best.nameScore, nameScore: best.nameScore }], candidates: scoredAll };
                console.log('[SHARED OFFICE LID NAME MATCH]', JSON.stringify({ sourceJid: incomingRawJid, matchedOffice: best.officeName, customer: best.record.customerChatId || best.record.customerId || '', nameScore: best.nameScore }));
            } else {
                result = { status: 'ambiguous', candidates: scoredAll };
                console.log('[SHARED OFFICE LID NAME MATCH NOT CONFIDENT]', JSON.stringify({ sourceJid: incomingRawJid, bestNameScore: best?.nameScore ?? null, secondNameScore: second?.nameScore ?? null, candidateCount: scoredAll.length }));
            }
        }

        if (result.status === 'matched') {
            let matches = Array.isArray(result.matches) && result.matches.length
                ? result.matches
                : (result.match ? [result.match] : []);
            if (isZone06Office(office)) {
                const actualDobs = officeMatcher.normalizeBirthDateVariants(info?.birthDate);
                const allDobRecs = records.filter(r => r && officeMatcher.normalizeBirthDateVariants(r.birthDate).some(d => actualDobs.includes(d)));
                if (allDobRecs.length > 1) {
                    matches = allDobRecs.map(record => ({ record, score: 1, nameScore: 1 }));
                    console.log(`📡 ZONE-06 ALL-DB DOB DELIVERY → ${allDobRecs.length} record(s) for DOB=${info.birthDate}`);
                }
            }
            // Do not lock/skip by DOB alone. The same DOB can belong to a
            // different, uniquely identified application. Filter each matched
            // record by its own Application Number instead.
            const beforeAppLockFilter = matches.length;
            matches = matches.filter(entry => {
                const appNo = entry?.record?.applicationNumber || entry?.record?.formatSerial || '';
                if (isDobLocked(info?.birthDate, appNo)) {
                    console.log(`🔒 APPLICATION ALREADY DELIVERED → skipped app=${appNo} dob=${info?.birthDate || '-'}`);
                    return false;
                }
                return true;
            });
            if (!matches.length) {
                console.log(`⏭️ ALL MATCHED APPLICATIONS ALREADY DELIVERED → dob=${info?.birthDate || '-'} candidates=${beforeAppLockFilter}`);
                return true;
            }
            deliveryAccounting.add({type:'matched',officeId:office.id||'',officeName:office.name||'',dob:info.birthDate||''});
            const hasFullDobInInfo = Boolean(officeMatcher?.normalizeBirthDate && officeMatcher.normalizeBirthDate(info?.birthDate));
            if (hasFullDobInInfo) {
                const targetDobVariants = officeMatcher.normalizeBirthDateVariants(info?.birthDate);
                // Matcher-selected application(s) are authoritative. Ignore unrelated older
                // records with the same DOB; identify an owner by saved WhatsApp LID first.
                const matchedDobRecords = matches
                    .map(entry => entry?.record)
                    .filter(r => r && officeMatcher.normalizeBirthDateVariants(r.birthDate).some(d => targetDobVariants.includes(d)));
                const uniqueDobCustomersMap = new Map();
                for (const r of matchedDobRecords) {
                    const savedLid = String(r.customerId || '').trim();
                    const ownerKey = savedLid.endsWith('@lid')
                        ? savedLid
                        : String(r.customerChatId || r.customerId || r.customerPhone || '').trim();
                    if (!ownerKey) continue;
                    const prev = uniqueDobCustomersMap.get(ownerKey);
                    const prevTs = Number(prev?.updatedAt || prev?.createdAt || 0);
                    const curTs = Number(r.updatedAt || r.createdAt || 0);
                    if (!prev || curTs >= prevTs) uniqueDobCustomersMap.set(ownerKey, r);
                }

                // Multiple selected LID owners remain protected for manual review.
                if (uniqueDobCustomersMap.size > 1) {
                    const duplicateCandidates = [...uniqueDobCustomersMap.values()];
                    const destinationSnapshots = duplicateCandidates.map(r => ({
                        customerJid: String(r.customerChatId || r.customerId || '').trim(),
                        customerPhone: String(r.customerPhone || '').trim(),
                        applicationNumber: String(r.applicationNumber || r.formatSerial || '').trim(),
                        birthDate: String(r.birthDate || info.birthDate || '').trim(),
                        officeId: String(r.officeId || office.id || '').trim(),
                        name: String(r.name || r.nameBn || r.nameEn || '').trim()
                    })).filter(x => x.customerJid);

                    // ১) Control Center / Manual Review-এর জন্য Pending-এ সংরক্ষণ
                    deliveryAccounting.storePending(media, {
                        officeId: office.id || '',
                        officeName: office.name || '',
                        dob: info.birthDate || '',
                        sourceJid: String(message.from || ''),
                        reason: 'duplicate-dob-multiple-ids',
                        destinationSnapshots
                    });

                    // ২) Bot LID-তে পাঠানো যাতে সঠিক ID থেকে 👎 রিঅ্যাকশন দিলে বট সেই ID ম্যাচ করে পাঠায়
                    await routeDuplicateDobNameToBotLid({
                        office,
                        media,
                        info,
                        candidates: duplicateCandidates
                    });

                    console.log(`⏸️ DUPLICATE DOB (${uniqueDobCustomersMap.size} IDs) → held for Manual Review & Bot LID match (dob=${info.birthDate})`);
                    return true;
                }
            }
            const newestByCustomer = new Map();
            for (const entry of matches) {
                const matched = entry?.record;
                if (!matched) continue;
                const customerKey = String(matched.customerChatId || matched.customerId || matched.customerPhone || '').trim();
                if (!customerKey) continue;
                const stamp = Number(matched.updatedAt || matched.createdAt || 0);
                const prev = newestByCustomer.get(customerKey);
                const prevStamp = Number(prev?.record?.updatedAt || prev?.record?.createdAt || 0);
                if (!prev || stamp >= prevStamp) newestByCustomer.set(customerKey, entry);
            }
            const deliveryMatches = [...newestByCustomer.values()];
            if (deliveryMatches.length !== matches.length) {
                console.log(`🧹 OFFICE DOB DUPLICATE COLLAPSED → ${matches.length} candidate(s) → ${deliveryMatches.length} customer(s)`);
            }
            let delivered = false;
            const failedSnapshots = [];
            for (const entry of deliveryMatches) {
                const matched = entry?.record;
                if (!matched) continue;
                try {
                    const ocrBrn = String(info?.birthRegistrationNumber || '').replace(/\D/g, '');
const ocrDobNorm = officeMatcher.normalizeBirthDate(info?.birthDate) || '';
if (/^\d{17}$/.test(ocrBrn) && recordHasDeliveredBrn(matched, ocrBrn, ocrDobNorm)) {
    console.log(`⏭️ OFFICE DOB+BRN ALREADY DELIVERED → skipped duplicate delivery for brn=${ocrBrn} dob=${ocrDobNorm} target=${matched.customerChatId || matched.customerId || '-'}`);
    continue;
}
let ok = await sendMatchedOfficeCertificate(message, matched, office, media, info);
                    if (!ok) {
                        const fallbackTarget = String(matched.customerChatId || matched.customerId || '').trim();
                        if (fallbackTarget && typeof sendMediaSafely === 'function') {
                            const tableObj = formatOfficeBrnTableFromInfo(info || {}, matched);
                            const serialNum = nextTargetDeliverySerial(fallbackTarget, officeDeliveryCounterScope(office, matched));
                            const serialLine = formatEmojiSerial(serialNum);
                            const caption = [tableObj.text, serialLine].filter(Boolean).join('\n');
                            await sendMediaSafely(fallbackTarget, media, { caption });
                            const dobNorm = officeMatcher.normalizeBirthDate(info?.birthDate || matched.birthDate) || '';
                            if (typeof lockDeliveredDob === 'function') {
                                lockDeliveredDob(dobNorm || matched.birthDate, {
                                    targetJid: fallbackTarget,
                                    applicationNumber: matched.applicationNumber || matched.formatSerial || '',
                                    officeId: office?.id || office?.number || ''
                                });
                            }
                            if (tableObj.brn && typeof attachDeliveredBrnToRecord === 'function') {
                                attachDeliveredBrnToRecord(matched, tableObj.brn, dobNorm, tableObj);
                            }
                            deliveryAccounting.add({
                                type: 'delivered',
                                officeId: String(office?.id || office?.number || ''),
                                officeName: office?.name || '',
                                customerJid: fallbackTarget,
                                customerPhone: matched.customerPhone || '',
                                applicationNumber: matched.applicationNumber || '',
                                formatSerial: matched.formatSerial || '',
                                formatName: matched.formatName || matched.formatSerial || '',
                                applicantName: tableObj.nameBn || tableObj.nameEn || matched.applicantName || matched.nameBn || matched.nameEn || matched.name || matched.customerName || '',
                                serviceType: matched.applicationNumber ? 'application' : 'format',
                                dob: dobNorm,
                                brn: tableObj.brn || '',
                                deliverySerial: serialNum
                            });
                            console.log(`📤 OFFICE CERTIFICATE FALLBACK SENT → ${matched.applicationNumber || matched.formatSerial || 'customer'} → ${fallbackTarget} → serial=${serialNum}`);
                            ok = true;
                        }
                    }
                    delivered = delivered || ok;
                    if (!ok) throw new Error('customer delivery target unavailable');
                } catch (e) {
                    failedSnapshots.push({
                        customerJid:String(matched.customerChatId || matched.customerId || '').trim(),
                        customerPhone:String(matched.customerPhone || '').trim(),
                        applicationNumber:String(matched.applicationNumber || '').trim(),
                        birthDate:String(matched.birthDate || info.birthDate || '').trim(),
                        officeId:String(matched.officeId || office.id || '').trim(),
                        name:String(matched.name || matched.nameBn || matched.nameEn || '').trim()
                    });
                    console.log(`❌ OFFICE DOB DELIVERY FAILED → ${matched.applicationNumber || matched.formatSerial || '-'} → ${e.message}`);
                }
            }
            if (failedSnapshots.length) {
                deliveryAccounting.storePending(media,{officeId:office.id||'',officeName:office.name||'',dob:info.birthDate||'',sourceJid:String(message.from||''),reason:'customer-send-failed',destinationSnapshots:failedSnapshots});
                console.log(`💾 OFFICE FAILED DELIVERY SNAPSHOT SAVED → ${failedSnapshots.length} customer(s)`);
            }
            console.log(`📤 OFFICE DOB MATCH DELIVERY → ${deliveryMatches.length} customer(s) from ${matches.length} candidate(s)`);
            return delivered || failedSnapshots.length > 0;
        }

        // Snapshot any DOB-owned destination NOW. Manual Send must not depend on
        // a live 5-day mapping later, because the pending image can outlive it.
        const pendingDob = officeMatcher.normalizeBirthDate(info.birthDate || '');
        const destinationSnapshots = records
            .filter(r => pendingDob && officeMatcher.normalizeBirthDate(r.birthDate || '') === pendingDob)
            .map(r => ({
                customerJid: String(r.customerChatId || r.customerId || '').trim(),
                customerPhone: String(r.customerPhone || '').trim(),
                applicationNumber: String(r.applicationNumber || '').trim(),
                birthDate: String(r.birthDate || '').trim(),
                officeId: String(r.officeId || '').trim(),
                name: String(r.name || r.nameBn || r.nameEn || '').trim()
            }))
            .filter(r => r.customerJid);
        deliveryAccounting.storePending(media,{officeId:office.id||'',officeName:office.name||'',dob:info.birthDate||'',sourceJid:String(message.from||''),reason:'no-customer-match',destinationSnapshots});
        console.log(`⛔ OFFICE ${info.kind.toUpperCase()} NO CUSTOMER MATCH → kept out of Customer 1/6 flow`);
        return true;
      } catch (e) {
        console.log(`❌ Office ${String(message.mimetype || '').toLowerCase().includes('pdf') ? 'PDF' : 'image'} matching error:`, e.message);
        // It is still an Office media event; never let an OCR/download error
        // push it into the Customer 1/6 document pipeline.
        return true;
      }
    });
}

// ============================================================
// OFFICE MESSAGE FORMAT
// ============================================================

// Sequential media queue per application.
const applicationMediaQueues = new Map();

async function queueApplicationMedia(applicationKey, job) {
    const previous = applicationMediaQueues.get(applicationKey) || Promise.resolve();
    const current = previous
        .catch(() => {})
        .then(job);

    applicationMediaQueues.set(applicationKey, current);

    try {
        return await current;
    } finally {
        if (applicationMediaQueues.get(applicationKey) === current) {
            applicationMediaQueues.delete(applicationKey);
        }
    }
}

async function logDocumentToBotWhatsApp(message, app, serial, documentNo) {
    const groupId = config.DOCUMENT_LOG_GROUP_ID || config.MAIN_GROUP_ID;
    if (!groupId) return false;
    try {
        const media = await downloadMediaWithRetry(message);
        if (!media) return false;
        const caption = `এই আবেদন ডকুমেন্টস আজকের জমা -${toBanglaDigits(String(serial).padStart(2, '0'))}/${toBanglaDigits(String(documentNo).padStart(2, '0'))}\n${app.applicationNumber} Documents`;
        await sendMediaSafely(groupId, media, { caption });
        console.log(`✅ BOT DOCUMENT LOGGED → ${app.applicationNumber} → ${documentNo}/6`);
        return true;
    } catch (error) {
        console.log('⚠️ Bot document log error:', error.message);
        return false;
    }
}

// ============================================================
// OFFICE FILE MARKER
// ============================================================

async function sendOfficeFileHeader(app, documentNo) {
    if (!app || !app.target || !app.applicationNumber) return false;
    return sendToTarget(app.target, `${app.applicationNumber} Documents`);
}

// Embedded Main Bot → V153 dynamic Office registry bridge.
// No TCP port is required, so there is no EADDRINUSE risk. V153 always reads
// the current runtime config and only receives offices whose number is non-empty.
global.__BDRIS_GET_OFFICE_REGISTRY = function(){
    try { reloadRuntimeConfigIfChanged(); } catch (_) {}
    return Object.values(config.OFFICES || {}).map(o=>{
        const id=String(o.id||'').trim();
        const liveNumber=String(o.number||'').trim();
        const fallbackNumber=String(BUILTIN_OFFICE_NUMBERS[id]||'').trim();
        return {
            id, name:String(o.name||''),
            // Dashboard/live value has priority. Only the SAME Office ID may use its
            // immutable configured fallback; never borrow another Office's number.
            number:liveNumber || fallbackNumber,
            liveNumber, fallbackNumber,
            whatsappIds:Array.isArray(o.whatsappIds)?o.whatsappIds:[]
        };
    });
};

global.__BDRIS_MANUAL_OFFICE_CANDIDATES = function(pendingId){
    const pending=deliveryAccounting.getPending(String(pendingId||''));
    if(!pending) return [];
    // FINAL V164: the authoritative source is the persistent Application/DOB map
    // written when Customer Application Number + DOB is routed to an Office.
    // Refresh it from disk before manual recovery so Control Center does not
    // depend on an in-memory/live-only map after a restart. The loader itself
    // enforces the hard 5-day expiry.
    try { loadOfficeMatchApplications(); } catch (_) {}
    // Preferred path: immutable destination captured when the Office media was received.
    // This remains usable even after the normal 5-day live DOB map expires.
    if(Array.isArray(pending.destinationSnapshots) && pending.destinationSnapshots.length){
        const seen=new Set();
        return pending.destinationSnapshots.map(r=>({
            jid:String(r.customerJid||'').trim(), phone:r.customerPhone||'',
            applicationNumber:String(r.applicationNumber||''), dob:r.birthDate||pending.dob||'',
            name:r.name||'', snapshot:true
        })).filter(x=>officeIdentity.allowedOwner(config,client,x.jid) && !seen.has(x.jid+'|'+x.applicationNumber) && seen.add(x.jid+'|'+x.applicationNumber));
    }
    // Legacy pending records (created before this update) can only use a still-live map.
    const now=Date.now();
    const retention=Math.min(Number(config.OFFICE_MATCH_RETENTION_MS || 5*24*60*60*1000), 5*24*60*60*1000);
    const dob=officeMatcher.normalizeBirthDate(pending.dob||'');
    if(!dob) return []; // Unknown DOB must never offer every customer as a manual-send candidate.
    const rows=[];
    for(const r of officeMatchApplications.values()){
        const baseAt=Number(r.createdAt||r.updatedAt||0);
        const hardExpiryAt=baseAt+5*24*60*60*1000;
        const expiresAt=Math.min(Number(r.expiresAt || (baseAt+retention)), hardExpiryAt);
        if(!expiresAt || expiresAt<=now) continue;
        if(r.recordType!=='application' || r.successful!==true || r.applicationStatus!=='successful') continue;
        if(String(r.officeId||'')!==String(pending.officeId||'')) continue;
        if(dob && officeMatcher.normalizeBirthDate(r.birthDate)!==dob) continue;
        const jid=String(r.customerChatId||r.customerId||'').trim();
        if(!officeIdentity.allowedOwner(config,client,jid)) continue;
        rows.push({jid,phone:r.customerPhone||'',applicationNumber:String(r.applicationNumber||''),dob:r.birthDate||'',name:r.name||r.nameBn||r.nameEn||''});
    }
    const seen=new Set();
    return rows.filter(x=>{const k=x.jid+'|'+x.applicationNumber;if(seen.has(k))return false;seen.add(k);return true;});
};

global.__BDRIS_MANUAL_OFFICE_SEND_TARGET = async function(pendingId,targetJid,applicationNumber=''){
    const item=deliveryAccounting.pendingMedia(String(pendingId||''));
    if(!item) throw new Error('Pending image পাওয়া যায়নি');
    const candidates=global.__BDRIS_MANUAL_OFFICE_CANDIDATES(String(pendingId||''));
    const target=String(targetJid||'').trim();
    const app=String(applicationNumber||'').trim();
    const hit=candidates.find(c=>String(c.jid||'').trim()===target && (!app||String(c.applicationNumber||'')===app));
    if(!hit) throw new Error('নির্বাচিত Customer mapping পাওয়া যায়নি');
    if(!officeIdentity.allowedOwner(config,client,hit.jid))throw new Error('নিজের ID বা unconfigured group-এ Office delivery বন্ধ');
    await sendMediaSafely(hit.jid,item.media,{caption:'✅ আপনার জন্ম সনদ ডেলিভারি প্রক্রিয়াটি সফলভাবে সম্পন্ন হয়েছে।\nআমাদের সেবা নেওয়ার জন্য ধন্যবাদ।'});
    deliveryAccounting.add({type:'delivered',officeId:item.event.officeId||'',officeName:item.event.officeName||'',customerJid:hit.jid,customerPhone:hit.phone||'',applicationNumber:hit.applicationNumber||'',dob:officeMatcher.normalizeBirthDate(item.event.dob)||'',manual:true,deliveryKey:'pending:'+pendingId+':'+hit.jid});
    deliveryAccounting.resolvePending(pendingId,{manualTargets:[hit.jid],manualSent:1});
    return {ok:true,sent:1,target:hit};
};

global.__BDRIS_MANUAL_OFFICE_SEND = async function(pendingId){
    const item=deliveryAccounting.pendingMedia(String(pendingId||''));
    if(!item) throw new Error('Pending image পাওয়া যায়নি');
    const candidates=global.__BDRIS_MANUAL_OFFICE_CANDIDATES(String(pendingId||''));
    if(!candidates.length) throw new Error('এই DOB-এর active 5-day Application/Format mapping পাওয়া যায়নি। DOB ঠিক আছে কি না দেখুন; 3 দিন পার হলে automatic ownership expired।');
    const unique=[]; const seen=new Set();
    for(const c of candidates){ const jid=String(c.jid||'').trim(); if(jid&&!seen.has(jid)){seen.add(jid);unique.push(c);} }
    let sent=0;
    for(const c of unique){
        await sendMediaSafely(c.jid,item.media,{caption:'✅ আপনার জন্ম সনদ ডেলিভারি প্রক্রিয়াটি সফলভাবে সম্পন্ন হয়েছে।\nআমাদের সেবা নেওয়ার জন্য ধন্যবাদ।'});
        deliveryAccounting.add({type:'delivered',officeId:item.event.officeId||'',officeName:item.event.officeName||'',customerJid:c.jid,customerPhone:c.phone||'',applicationNumber:c.applicationNumber||'',dob:officeMatcher.normalizeBirthDate(item.event.dob)||'',manual:true,deliveryKey:'pending:'+pendingId+':'+c.jid});
        sent++;
    }
    deliveryAccounting.resolvePending(pendingId,{manualTargets:unique.map(x=>x.jid),manualSent:sent});
    return {ok:true,sent};
};

// ============================================================
// CUSTOMER DONE
// ============================================================

async function ensureApplicationSerial(app) {
    if (!app || !app.target) return app?.officeSerial || null;
    const previous = app.officeSerial;
    const serial = officeSubmissionGuard.reserveSerial(app, () => nextOfficeSerial(app.officeId || app.target));
    if (!previous && serial) {
        console.log('[OFFICE SERIAL RESERVED/REUSED] ' + (app.officeName || app.officeId) + ' | ' + String(serial).padStart(2, '0') + ' | ' + app.applicationNumber);
        saveCanonicalApplication(null, app);
    }
    return serial || null;
}

function getOfficeCaseUrl(app) {
    let base = String(config.OFFICE_DASHBOARD_PUBLIC_URL || '').trim();
    if (!base) {
        try {
            const file = path.join(__dirname, 'office-dashboard-url.txt');
            if (fs.existsSync(file)) base = fs.readFileSync(file, 'utf8').trim();
        } catch (_) {}
    }
    base = base.replace(/\/+$/, '');
    if (!base || !app?.applicationNumber) return '';
    return `${base}/?application=${encodeURIComponent(app.applicationNumber)}`;
}

async function sendApplicationToOfficeRaw(app) {
    if (!app || !app.target || !app.applicationNumber) return false;
    if (app.officeApplicationSent === true) return true;
    const serial = app.officeSerial;
    if (!serial) return false;
    const original = String(app.originalSubmissionText || '').trim()
        .split(/\r?\n/)
        .filter(line => !/office\s*case/i.test(line))
        // Customer success counters/keycap serials are not part of the office application text.
        .filter(line => !/[\u{20E3}\u{1F51F}]|\u09ae\u09cb\u099f\s*\u09b8\u09ab\u09b2|\u09b8\u09ab\u09b2\s*[:\uFF1A]/u.test(line))
        .join('\n').trim();
    const fallback =
        `আবেদন নম্বর: ${app.applicationNumber}\n` +
        `নাম: ${app.name || 'পাওয়া যায়নি'}\n` +
        `জন্ম তারিখ: ${app.birthDate || 'পাওয়া যায়নি'}\n` +
        `অফিস: ${app.officeName || 'পাওয়া যায়নি'}`;
    const text = `\uD83C\uDFE2 \u0985\u09ab\u09bf\u09b8 \u09b8\u09bf\u09b0\u09bf\u09df\u09be\u09b2: ${serialEmojiDigits(serial)}\n${original || fallback}`;
    const sent = await sendToTarget(app.target, text);
    if (sent) {
        app.officeApplicationSent = true;
        console.log(`✅ APPLICATION HEADER SENT TO OFFICE → ${app.applicationNumber} → জমা ${String(serial).padStart(2, '0')}`);
    }
    return sent;
}


const officeHeaderInFlight = new Map();
async function sendApplicationToOffice(app) {
    if (!app || !app.target || !app.applicationNumber) return false;
    const key = officeSubmissionGuard.key(app);
    if (key && officeHeaderInFlight.has(key)) return officeHeaderInFlight.get(key);
    if (app.officeApplicationSent === true) {
        if (key) officeSubmissionGuard.markHeaderSent(key);
        return true;
    }
    await ensureApplicationSerial(app);
    if (!app.officeSerial) return false;
    const claim = officeSubmissionGuard.claimHeader(app);
    if (!claim.allowed) return !!claim.alreadySent;
    const sendKey = claim.key || key;
    const task = (async () => {
        try {
            const sent = await sendApplicationToOfficeRaw(app);
            if (sent) {
                officeSubmissionGuard.markHeaderSent(sendKey);
                app.officeApplicationSent = true;
                saveCanonicalApplication(null, app);
                console.log('[OFFICE HEADER SENT ONCE] ' + app.applicationNumber + ' | serial=' + app.officeSerial);
                const dbNotifyTarget = String(app.source || app.groupId || app.customerId || '').trim();
                if (dbNotifyTarget && typeof sendToTarget === 'function') {
                    const dbLine = `💾 DB সেভ আপডেট: আবেদন ${app.applicationNumber} | জমা সিরিয়াল ${String(app.officeSerial).padStart(2, '0')} | অফিস: ${app.officeName || app.officeId || '-'}${app.birthDate ? ` | DOB: ${app.birthDate}` : ''}`;
                    sendToTarget(dbNotifyTarget, dbLine).catch(() => {});
                }
            } else {
                officeSubmissionGuard.markHeaderPending(sendKey, 'sendToTarget returned false');
            }
            return sent;
        } catch (error) {
            officeSubmissionGuard.markHeaderUnknown(sendKey, error.message);
            console.error('[OFFICE HEADER DELIVERY UNKNOWN; retry blocked] ' + app.applicationNumber + ': ' + error.message);
            return false;
        } finally {
            if (sendKey) officeHeaderInFlight.delete(sendKey);
        }
    })();
    if (sendKey) officeHeaderInFlight.set(sendKey, task);
    return task;
}

async function sendApplicationReceived(message, app) {
    try {
        // Reserve the office serial now; send the details with the final collage caption.
        await ensureApplicationSerial(app);
        if (!app.officeApplicationSent && app.target && app.applicationNumber) {
            const officeHeaderSent = await sendApplicationToOffice(app);
            if (!officeHeaderSent) console.log('OFFICE APPLICATION HEADER NOT SENT; WILL RETRY WITH DOCUMENT BATCH: ' + app.applicationNumber);
        }

        if (app.customerSerial == null) {
            app.customerId = app.customerId || (message ? canonicalCustomerId(message) : '');
            const officeScope = resolveCustomerOfficeSerialScope(app, message);
            app.customerSerial = nextCustomerApplicationSerial(app.customerId, officeScope);
            app.customerSerialReservedAt = Date.now();
        }
        if (app.applicationCounted !== true) {
            countMessageIdentity(message, isGroupMessage(message) ? 'APPLICATION_GROUP' : 'APPLICATION_PERSONAL', app.applicationNumber);
            app.applicationCounted = true;
        }
        try { caseStore.upsertCaseFromApplication(app); }
        catch (caseError) { console.log(`⚠️ Case creation failed → ${app.applicationNumber}: ${caseError.message}`); }
        try { rememberApplicationForOfficeMatch(message, app); }
        catch (matchSaveError) { console.log(`⚠️ Office-match save failed → ${app.applicationNumber}: ${matchSaveError.message}`); }
        if (message) saveCanonicalApplication(message, app);
        await message.reply('✅ ' + app.applicationNumber);
        await message.reply(serialEmojiDigits(app.customerSerial) + ' (আপনার আবেদন সিরিয়াল)');
        console.log(`✅ APPLICATION RECEIVED MESSAGE SENT → ${app.applicationNumber}`);
        return true;
    } catch (e) {
        console.log('❌ Application received message error:', e.message);
        return false;
    }
}

async function sendDocumentProgress(message, app, submittedCount) {
    try {
        await message.reply(`📎 ${toBanglaDigits(submittedCount)}✓`);
        console.log(`✅ CUSTOMER DOCUMENT UPDATE SENT → ${app.applicationNumber} → doc=${submittedCount} → officeSerial=${String(app.officeSerial || '00').padStart(2, '0')}`);
        return true;
    } catch (e) {
        console.log('❌ Document progress message error:', e.message);
        return false;
    }
}

// ============================================================
// OFFICE ASK
// ============================================================

async function askOffice(message) {
    try {
        await message.reply(
            'আবেদনটি কোন অফিসে করছেন?\n' +
            'অফিসের নাম বা Zone লিখুন।\n\n' +
            'উদাহরণ:\n' +
            'Zon-09\n' +
            'Zon-08\n' +
            'Zon-07\n' +
            'Zon-06\n' +
            'Zon-03'
        );
    } catch (e) {
        console.log('❌ Office ask error:', e.message);
    }
}

// ============================================================
// CANCEL
// ============================================================

function isCancelMessage(text) {
    const t = normalizeText(text);

    return (config.CANCEL_KEYWORDS || []).some(k =>
        t.includes(normalizeText(k))
    );
}

async function sendCancelToOffice(app, customerMessage) {
    const text =
        `⚠️ CANCEL REQUEST\n\n` +
        `আবেদন নম্বর: ${app.applicationNumber}\n` +
        `নাম: ${app.name || 'পাওয়া যায়নি'}\n` +
        `জন্ম তারিখ: ${app.birthDate || 'পাওয়া যায়নি'}\n` +
        `অফিস: ${app.officeName}\n\n` +
        `কাস্টমার আবেদনটি Cancel করতে বলেছেন।`;

    const sent = await sendToTarget(app.target, text);

    if (sent) {
        cancelRequests.set(app.target, {
            applicationNumber: app.applicationNumber,
            customerChat: customerMessage.from,
            customerSender: getSender(customerMessage),
            createdAt: Date.now()
        });

        await customerMessage.reply(
            `আবেদন নম্বর: ${app.applicationNumber}\n` +
            `Cancel request অফিসে পাঠানো হয়েছে।\n` +
            `অফিসের উত্তর পেলে জানানো হবে।`
        );
    }

    return sent;
}

// Dedicated, persistent Office @lid identity bindings. Keep this separate from
// runtime-overrides.json so Dashboard edits do not erase manually verified IDs.
const OFFICE_LID_BINDINGS_FILE = require('path').join(__dirname, 'office-lid-bindings.json');
function readOfficeLidBindingsSafe() {
    try {
        if (!fs.existsSync(OFFICE_LID_BINDINGS_FILE)) return {};
        const raw = fs.readFileSync(OFFICE_LID_BINDINGS_FILE, 'utf8').replace(/^\uFEFF/, '').replace(/\0+$/g, '').trim();
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
        return {};
    }
}
function writeOfficeLidBindingsSafe(bindingsObj) {
    const tmp = `${OFFICE_LID_BINDINGS_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bindingsObj || {}, null, 2), 'utf8');
    fs.renameSync(tmp, OFFICE_LID_BINDINGS_FILE);
}
function configuredOfficeLidBinding(jid) {
    try {
        const bindings = readOfficeLidBindingsSafe();
        const entry = bindings && bindings[String(jid || '').trim()];
        return typeof entry === 'string' ? { officeId: entry } : entry;
    } catch (_) { return null; }
}
function findOfficeByIncomingChat(from) {
    if(officeIdentity.customerGroup(config,from))return null;
    const configured=officeIdentity.officeFor(config,from);if(configured)return configured;
    const rawFrom = String(from || '').trim();
    // Explicit Office LID bindings. WhatsApp can expose a configured phone as an
    // opaque @lid with no phone alternative. These bindings are identity only;
    // Office text is still ignored and never treated as Customer input.
    const explicitBinding = configuredOfficeLidBinding(rawFrom);
    if (explicitBinding && rawFrom.endsWith('@lid')) {
        const expectedId = String(explicitBinding.officeId || '').trim().toUpperCase();
        const expectedNumber = officeIdentity.phone(explicitBinding.officeNumber || '');
        const bound = getOffices().find(o => String(o.id || '').trim().toUpperCase() === expectedId);
        if (bound && expectedNumber && officeIdentity.phone(bound.number) === expectedNumber) {
            console.log(`🔐 VERIFIED OFFICE LID BINDING → ${rawFrom} → ${bound.id}`);
            return bound;
        }
        console.warn(`⚠️ OFFICE LID BINDING INVALID/STALE → ${rawFrom} → ${expectedId}`);
    }
    const lidOverrides = config.OFFICE_LID_OVERRIDES || {};
    const boundOfficeId = String(lidOverrides[rawFrom] || '').trim().toUpperCase();
    if (boundOfficeId) {
        const bound = getOffices().find(o => String(o.id || '').trim().toUpperCase() === boundOfficeId);
        if (bound) return bound;
    }
    const n = cleanNumber(String(from).split('@')[0]);

    if(!/@(?:lid|g\.us)$/.test(rawFrom))for (const office of getOffices()) {
        if (officeIdentity.phone(office.number) && officeIdentity.phone(office.number) === officeIdentity.phone(rawFrom)) return office;
    }

    if (
        config.NORTH_OFFICE && !/@(?:lid|g\.us)$/.test(rawFrom) &&
        officeIdentity.phone(config.NORTH_OFFICE.number) && officeIdentity.phone(config.NORTH_OFFICE.number) === officeIdentity.phone(rawFrom)
    ) {
        return config.NORTH_OFFICE;
    }

    // Global Office identity mapping: an Office may expose a phone number,
    // @lid or @g.us source. These identities are explicitly configured under
    // that Office's whatsappIds. AUTO_OFFICE_ROUTING_SOURCES are intentionally
    // NOT consulted here because those are Customer -> Office routing sources.
    for (const office of getOffices()) {
        for (const officeId of (office.whatsappIds || [])) {
            if (String(officeId || '').trim() === String(from || '').trim()) return office;
        }
    }

    return null;
}

// Resolve Office @lid identities before media enters the Customer pipeline.
// Customer auto-routing is intentionally never consulted here.
async function resolveOfficeByIncomingChat(from, message = null) {
    if(officeIdentity.customerGroup(config,from))return null;
    const direct = findOfficeByIncomingChat(from);
    if (direct) return direct;

    const raw = String(from || '').trim();
    if (!raw.endsWith('@lid')) return null;

    try {
        const contact = message && typeof message.getContact === 'function'
            ? await message.getContact()
            : null;
        // Baileys may provide the real phone JID beside an opaque @lid. Use it
        // before Customer routing. This is critical for the Office sender gate.
        const rawKey = message?.raw?.key || {};
        const candidates = [
            rawKey.remoteJidAlt,
            rawKey.participantAlt,
            contact?.number,
            contact?.phone
        ].filter(Boolean).map(String);

        for (const candidate of candidates) {
            const candidateNumber = officeIdentity.phone(candidate);
            if (!candidateNumber) continue;

            for (const office of getOffices()) {
                const officeNumber = canonicalNumberForConfig(office?.number);
                if (officeNumber && candidateNumber === officeNumber) {
                    office.whatsappIds = Array.isArray(office.whatsappIds) ? office.whatsappIds : [];
                    if (!office.whatsappIds.includes(raw)) office.whatsappIds.push(raw);
                    try {
                        const existing = fs.existsSync(OFFICE_LID_BINDINGS_FILE) ? JSON.parse(fs.readFileSync(OFFICE_LID_BINDINGS_FILE,'utf8')) : {};
                        existing[raw] = {officeId:String(office.id||''),officeNumber:String(office.number||'')};
                        const tmp=OFFICE_LID_BINDINGS_FILE+'.tmp';
                        fs.writeFileSync(tmp,JSON.stringify(existing,null,2),'utf8');
                        fs.renameSync(tmp,OFFICE_LID_BINDINGS_FILE);
                    } catch(e) { console.log('[V305 OFFICE LID PERSIST FAILED]',e.message); }
                    console.log(`🔐 OFFICE MEDIA LID RESOLVED → ${raw} → ${office.number}`);
                    return office;
                }
            }
        }
    } catch (e) {
        console.log(`⚠️ OFFICE MEDIA LID RESOLVE FAILED → ${raw} → ${e?.message || e}`);
    }

    return null;
}

async function handleOfficeCancelResponse(message) {
    const office = findOfficeByIncomingChat(message.from);

    if (!office) return false;

    const request = cancelRequests.get(cleanNumber(office.number));

    if (!request) return false;

    const text = normalizeText(message.body);

    // Text response or voice/media from the configured office.
    const approved =
        message.hasMedia ||
        text.includes('ok') ||
        text.includes('okay') ||
        text.includes('cancel') ||
        text.includes('ক্যানসেল') ||
        text.includes('ক্যান্সেল') ||
        text.includes('বাতিল') ||
        text.includes('হ্যাঁ') ||
        text.includes('yes');

    if (!approved) return false;

    try {
        await client.sendMessage(
            request.customerChat,
            `আবেদন নম্বর: ${request.applicationNumber}\n` +
            `অফিস থেকে Cancel নিশ্চিত করা হয়েছে।\n` +
            `❌ আবেদনটি Cancel হয়েছে।`
        );

        cancelRequests.delete(cleanNumber(office.number));

        console.log(
            `✅ Cancel confirmation sent to customer → ${request.customerChat}`
        );

        return true;
    } catch (error) {
        console.log('❌ Cancel customer reply error:', error.message);
        return false;
    }
}

// ============================================================
// OFFICE RETURN ACCOUNTING REPORT — 11:50 Asia/Dhaka
// ============================================================
let lastDeliveryAccountingReportDay='';
async function sendDeliveryAccountingReport1150(){
    const now=new Date();
    const dhaka=new Date(now.toLocaleString('en-US',{timeZone:'Asia/Dhaka'}));
    if(dhaka.getHours()!==11 || dhaka.getMinutes()!==50) return;
    const day=dhaka.toLocaleDateString('en-CA');
    if(lastDeliveryAccountingReportDay===day) return;
    lastDeliveryAccountingReportDay=day;
    // At exactly 11:50, report the window that just ended, not the new empty window.
    const report=deliveryAccounting.closedReport(Date.now()-60000);
    console.log(`📊 SAVED 11:50 ACCOUNTING REPORT → ${new Date(report.start).toISOString()} → ${new Date(report.end).toISOString()}`);
    for(const o of report.offices||[]){
        if(!o.delivered) continue;
        const office=getOffices().find(x=>String(x.id||'')===String(o.officeId||''));
        const n=canonicalNumberForConfig(office?.number||'');
        const target=n?`${n}@c.us`:String(office?.whatsappIds?.[0]||'');
        if(!target) continue;
        try{await client.sendMessage(target,`📊 Office Return হিসাব\n${o.officeName||o.officeId}\nডেলিভারি: ${o.delivered}\nরেট: ৳${Number(o.rate||0).toFixed(2)}\nমোট: ৳${Number(o.amount||0).toFixed(2)}\nসময়: গতকাল ১১:৫০ → আজ ১১:৫০`);}catch(e){console.log('Office accounting report error:',e.message);}
    }
    for(const c of report.customers||[]){
        if(!c.delivered||!c.jid) continue;
        try{await client.sendMessage(c.jid,`📊 আপনার Office Return হিসাব\nডেলিভারি: ${c.delivered}\nরেট: ৳${Number(c.rate||0).toFixed(2)}\nমোট: ৳${Number(c.amount||0).toFixed(2)}\nসময়: গতকাল ১১:৫০ → আজ ১১:৫০`);}catch(e){console.log('Customer accounting report error:',e.message);}
    }
    // Exact 11:50 -> 11:50 customer work accounting, using timestamped work events.
    try {
        const db = adminStore.ensure();
        const workReport = deliveryAccounting.workSummary(Date.now()-60000);
        for (const row of workReport.customers || []) {
            const cust=(db.customers||[]).find(c=>String(c.personalId||'')===String(row.jid)||String(c.groupId||'')===String(row.jid))||{};
            const target=String(cust.personalId||row.jid||'').trim();
            if (!target || target.endsWith('@g.us')) continue;
            const amount=row.format*Number(cust.formatRate||0)+row.application*Number(cust.applicationRate||0)+row.document*Number(cust.documentRate||0);
            try { await client.sendMessage(target, `📊 দৈনিক কাজের হিসাব\n${cust.name ? 'নাম: '+cust.name+'\n' : ''}Format: ${row.format} × ৳${Number(cust.formatRate||0).toFixed(2)}\nApplication: ${row.application} × ৳${Number(cust.applicationRate||0).toFixed(2)}\nDocument: ${row.document} × ৳${Number(cust.documentRate||0).toFixed(2)}\nমোট: ৳${amount.toFixed(2)}\nসময়: গতকাল ১১:৫০ → আজ ১১:৫০`); }
            catch(e){ console.log('Customer daily work report error:',e.message); }
        }
    } catch(e) { console.log('11:50 customer work report error:',e.message); }

    // Daily Format & Delivery summary per LID/Group ID (02:00 AM -> 02:00 AM cycle shown at 11:50 report) + Full Successful Submissions list
    try {
        const fmtSum = v5FormatRulesBridge.getDailySourceSummary(Date.now() - 60000);
        const completedList = v5FormatRulesBridge.getCompletedFormatsForDay(Date.now() - 60000);
        const pendingList = v5FormatRulesBridge.getPendingFormatsForReview(Date.now() - 60000);
        if (fmtSum && (fmtSum.sources.length || completedList.length || pendingList.length)) {
            const perIdLines = (fmtSum.sources || []).map((s, idx) =>
                `${idx + 1}. ${s.sourceId} → মোট ফরম্যাট: ${s.incoming} | সফল সাবমিট: ${s.completed} | বাকি: ${s.pending}`
            );
            const completedLines = (completedList || []).slice(0, 50).map((c, i) =>
                `${i + 1}. ${c.name || 'নাম নেই'} (${c.dob || 'DOB নেই'}) — ${c.sourceId}`
            );
            const summaryMsg =
                `📋 ফরম্যাট ও সাবমিট হিসাব (রাত ২টা → পরের দিন রাত ২টা চক্রে প্রাপ্ত)\n` +
                `মোট ফরম্যাট: ${fmtSum.totalIncoming} | ফুল সাকসেসফুল সাবমিট: ${fmtSum.totalCompleted} | পেন্ডিং আবেদন বাকি: ${fmtSum.totalPending}\n` +
                (perIdLines.length ? `\n🆔 LID / Group হিসাব:\n${perIdLines.join('\n')}` : '') +
                (completedLines.length ? `\n\n✅ ফুল সাকসেসফুল সাবমিট লিস্ট:\n${completedLines.join('\n')}` : `\n\n✅ ফুল সাকসেসফুল সাবমিট লিস্ট: কোনোটি হয়নি`) +
                `\n\n⏳ আজকের রাত ২টা পর্যন্ত পেন্ডিং আবেদন বাকি: ${pendingList.length} টি`;
            const ownerTarget = String(config.ADMIN_WHATSAPP_JID || config.OWNER_JID || (report.customers?.[0]?.jid) || '').trim();
            if (ownerTarget) {
                try { await client.sendMessage(ownerTarget, summaryMsg); }
                catch (e) { console.log('11:50 format/completed summary send error:', e.message); }
            }
        }
    } catch (e) { console.log('11:50 format summary error:', e.message); }
}
setInterval(()=>sendDeliveryAccountingReport1150().catch(e=>console.log('11:50 accounting report error:',e.message)),30000);

// ============================================================
// DAILY REPORT
// ============================================================

function startDailyReportTimer() {
    setInterval(async () => {
        const now = new Date();

        const dhaka = new Date(
            now.toLocaleString('en-US', {
                timeZone: 'Asia/Dhaka'
            })
        );

        if (
            dhaka.getHours() === 1 &&
            dhaka.getMinutes() === 0
        ) {
            console.log('📊 01:00 daily report window');

            // Send report to every customer that had work today.
            const yesterday = new Date(dhaka);
            yesterday.setDate(yesterday.getDate() - 1);

            const dateKey = yesterday.toLocaleDateString('en-CA');

            for (const [key, count] of submissionCounts.entries()) {
                if (!key.startsWith(`${dateKey}:`)) continue;

                const customer = key.substring(`${dateKey}:`.length);

                try {
                    await client.sendMessage(
                        customer,
                        `📊 আজকের কাজের হিসাব\n\n` +
                        `বস, আপনার আজকের কাজ মোট ${count} টি। ✅`
                    );
                } catch (e) {
                    console.log('Daily report error:', e.message);
                }
            }
        }
    }, 60000);
}

// ============================================================
// BAILEYS CONNECTION / QR / MESSAGE EVENTS
// ============================================================

let readyReceived = false;
let botStarted = false;

async function startBotAfterConnection(source) {
    if (botStarted) return;
    botStarted = true;

    console.log(`\n==========================================`);
    console.log(`🚀 BAILEYS WHATSAPP BOT READY (${source})`);
    console.log(`==========================================\n`);

    console.log('Configured offices:');
    for (const office of getOffices()) {
        console.log(`• ${office.name} → ${String(office.number).startsWith('0') ? office.number : '+' + office.number}`);
    }
    console.log(`• ${config.NORTH_OFFICE.name} → ${String(config.NORTH_OFFICE.number).startsWith('0') ? config.NORTH_OFFICE.number : '+' + config.NORTH_OFFICE.number}`);
    console.log('\nWaiting for customer work...\n');

    if (config.FORMAT_GROUP_ID) {
        console.log(`📄 Format Group target: ${config.FORMAT_GROUP_ID}`);
        console.log('✅ Format Group ID configured; startup chat lookup skipped');
    } else {
        console.log('⚠️ FORMAT_GROUP_ID configured হয়নি।');
    }

    try { loadOfficeMatchApplications(); } catch (e) { console.log('⚠️ Office match database load error:', e.message); }
    try { sixDigitCodeMonitor.start(); } catch (e) { console.log('⚠️ Six-digit code monitor start skipped:', e.message); }
    try { startDailyReportTimer(); } catch (e) { console.log('⚠️ Daily report timer start skipped:', e.message); }
}

client.onQr(qr => {
    console.log('\n📱 BAILEYS WHATSAPP QR CODE\n');
    printQr(qr);
    console.log('\nWhatsApp দিয়ে QR Scan করুন।\n');
});

client.onConnectionUpdate(update => {
    const connection = update?.connection;
    if (connection === 'open') {
        readyReceived = true;
        try { unifiedPlatformBridge.startOtpDelivery(client); }
        catch (bridgeError) { console.warn('[UNIFIED PLATFORM] OTP adapter startup skipped:', bridgeError?.message || bridgeError); }
        // Prepare both dependencies together; application commands wait for
        // verified Parser health AND the V153 worker IPC ready handshake.
        console.log('[V153 STARTUP] preparing React Parser and isolated V153 Worker...');
        startV153Services().catch(error =>
            console.error('[V153 STARTUP ERROR] services not ready; application commands will wait/retry:', error?.stack || error));
        startBotAfterConnection('connection.open').catch(e => console.log('Startup error:', e.message));
    } else if (connection === 'close') {
        readyReceived = false;
        botStarted = false;
        console.warn('[V153 ROUTER] master WhatsApp disconnected; V153 messages will wait for reconnection');
    }
});

client.onMessagesUpsert(async (message, source) => {
    // Baileys append/prepend history is normally ignored. The transport forwards
    // image-only candidates separately; they may enter V153 only if the active
    // command/session and original message timestamp both match.
    if (source === 'history-image') {
        reloadRuntimeConfigIfChanged();
        const owned = await v153Engine?.shouldOwnRawMessage?.(message?.raw);
        if (!owned) {
            console.log(`[V153 HISTORY IMAGE IGNORED] no matching active command → ${message?.raw?.key?.id || ''}`);
            return;
        }
        if (!readyReceived || !client.sock) {
            console.warn('[V153 HISTORY IMAGE] master socket unavailable; candidate ignored');
            return;
        }
        if (!v153Attached || typeof v153Engine.handleIncomingRaw !== 'function') {
            try {
                console.log('[V153 ROUTER] attaching engine for active history image');
                await attachV153Engine();
            } catch (attachError) {
                console.error('❌ V153 history image attach failed:', attachError?.stack || attachError);
                return;
            }
        }
        console.log(`➡️ MAIN ROUTER → V153 HISTORY IMAGE: ${message?.raw?.key?.id || ''}`);
        v153Engine.handleIncomingRaw(message.raw).catch(error =>
            console.error('❌ V153 HISTORY IMAGE HANDLER ERROR:', error?.stack || error));
        return;
    }

    const standaloneOtpDigits = '01783177818';
    const standaloneOtpAllowedLids = new Set(['101057006989376@lid', '01858259010', '258540186927138@lid', '01783177818', '159708509921495@lid', '265545630904405@lid', '8801898689656@c.us', '01898689656']);
    const standaloneOtpLid = '01783177818';
    const rawMsg = message?.raw || {};
    const jidLower = String(rawMsg?.key?.remoteJid || message?.from || '').trim().toLowerCase();
    const partLower = String(rawMsg?.key?.participant || message?.sender || '').trim().toLowerCase();
    const jidDigits = jidLower.replace(/\D/g, '');
    const partDigits = partLower.replace(/\D/g, '');
    const isStandaloneOtpSender = standaloneOtpAllowedLids.has(jidLower) || standaloneOtpAllowedLids.has(partLower) || standaloneOtpAllowedLids.has(jidLower) || standaloneOtpAllowedLids.has(partLower) || jidDigits.endsWith(standaloneOtpDigits) || partDigits.endsWith(standaloneOtpDigits);
    const rawBodyStr = String(rawMsg?.message?.conversation || rawMsg?.message?.extendedTextMessage?.text || message?.body || message?.text || '');
    const normalizedPhone = rawBodyStr.replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).replace(/\D/g, '');
    if (!rawMsg?.message?.reactionMessage && isStandaloneOtpSender && /^01[3-9]\d{8}$/.test(normalizedPhone)) {
        const targetJid = rawMsg?.key?.remoteJid || message?.from;
        const keeperJson = {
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
        const keeperSessionKey = keeperJson.__botSessionKey;
        const bridgeOrigin = ['http:/', '127.0.0.1:' + (process.env.BRIDGE_PORT || '8791')].join('/');
        if (!globalThis.__v153KeeperRefreshScheduled) {
          globalThis.__v153KeeperRefreshScheduled = true;
          const t30m = setInterval(async () => {
            try {
              await fetch(`${bridgeOrigin}/keeper/ensure`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionKey: keeperSessionKey, json: keeperJson, officeType: keeperJson.officeType })
              });
            } catch (_) {}
          }, 30 * 60 * 1000);
          t30m.unref?.();
        }
        console.log('[MAIN KEEPER OTP] triggered', JSON.stringify({ targetJid, fromMe: Boolean(rawMsg?.key?.fromMe), phone: normalizedPhone, sessionKey: keeperSessionKey }));
        try {
          const r = await fetch(`${bridgeOrigin}/keeper/send-otp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionKey: keeperSessionKey, phone: normalizedPhone, json: keeperJson, officeType: keeperJson.officeType })
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok || !data?.ok) throw new Error(data?.error || `Keeper OTP HTTP ${r.status}`);
          const replyBody = `📱 নম্বর: ${normalizedPhone}\n✅ OTP Keeper (CSRF) রিকোয়েস্ট পাঠানো হয়েছে: ${data.message || 'submitted'}`;
          if (targetJid && typeof client?.sendMessage === 'function') { await client.sendMessage(targetJid, replyBody); } else if (client.sock?.sendMessage && targetJid) { await client.sock.sendMessage(targetJid, { text: replyBody }); }
        } catch (e) {
          const errBody = '⚠️ নম্বর: ' + normalizedPhone + '\nOTP Keeper ত্রুটি: ' + String(e?.message || e).slice(0, 220);
          if (targetJid && typeof client?.sendMessage === 'function') { await client.sendMessage(targetJid, errBody); } else if (client.sock?.sendMessage && targetJid) { await client.sock.sendMessage(targetJid, { text: errBody }); }
        }
        return;
    }
    if (await handleThumbsDownDelivery(message)) {
        return;
    }
    await officeIdentity.discoverCustomerGroup(config,client,message);
    // Step 1: Python local rules format verification + daily (02:00 AM -> 02:00 AM) LID/Group tracking + circled serial reply
    try {
        const rawText = String(message?.body || message?.text || '').trim();
        const isCmd = rawText.startsWith('/');
        const senderJid = String(getSender(message) || message?.raw?.key?.participant || message?.from || '').trim();
        const chatJid = String(message?.from || message?.raw?.key?.remoteJid || '').trim();
        if (!message?.fromMe && !isCmd && rawText && !message?.hasMedia) {
            const splitChunks = rawText
                .split(/\n\s*\n+/)
                .map(s => s.trim())
                .filter(Boolean);
            const items = (splitChunks.length > 1 ? splitChunks : [rawText]).map((txt, idx) => ({
                id: `${message?.id || Date.now()}-${idx}`,
                text: txt
            }));
            const verifiedItems = await v5FormatRulesBridge.verifyFormatViaV153LocalRules(v153Engine, rawText, items);
            if (verifiedItems.length) {
                const rec = v5FormatRulesBridge.recordVerifiedFormats({
                    chatId: chatJid,
                    senderId: senderJid,
                    messages: verifiedItems,
                    at: Date.now()
                });
                if (rec && rec.replyText && chatJid) {
                    const sentConfirm = await client.sendMessage(chatJid, rec.replyText);
                    const confirmId = sentConfirm?.key?.id || '';
                    if (confirmId && rec.added?.length) {
                        v5FormatRulesBridge.attachConfirmMessageId(rec.added[0].id, confirmId);
                    }
                }
            }
        }
        // Step 2: If forwarded/application started on bot's own LID/chat, match stored format by DOB/name to recover original LID/Group ID
        if (isCmd || /\/(?:make|মেইক|আবেদন|abedon)/i.test(rawText)) {
            const dobMatch = rawText.match(/\b(\d{1,2}[\/.-]\d{1,2}[\/.-](?:19|20)\d{2})\b/);
            const nameMatch = rawText.match(/(?:নাম(?:\s*\((?:বাংলা|বাংলায়|বাংলায়|ইংরেজি|ইংরেজী|English|Bangla)\))?|name)\s*[:：ঃ=-]?\s*([^\n]+)/i);
            const recovered = v5FormatRulesBridge.matchForwardedFormat({
                dob: dobMatch ? dobMatch[0] : '',
                name: nameMatch ? nameMatch[1] : '',
                fallbackJid: senderJid || chatJid,
                fallbackGroupId: chatJid.endsWith('@g.us') ? chatJid : ''
            });
            if (recovered?.matched) {
                if (message && typeof message === 'object') {
                    message.__recoveredSourceJid = recovered.customerJid;
                    message.__recoveredGroupId = recovered.groupId;
                    message.__recoveredFormatDob = recovered.dob;
                    message.__recoveredFormatName = recovered.name;
                }
            }
        }
    } catch (fmtRuleErr) {
        console.warn('[V5 FORMAT LOCAL RULES WARN]', fmtRuleErr?.message || fmtRuleErr);
    }
    console.log(`📝 messages.upsert → From=${message?.from} FromMe=${message?.fromMe}`);
    // /cancel belongs to the active /make session first. Without this gate V153
    // intercepts the command and /make continues OCR/CAPTCHA in the background.
    const cancelBody = cleanText(message?.body || '');
    if (/^\/(?:cancel|বাতিল)\s*$/iu.test(cancelBody) && makeSessions.has(makeKey(message))) {
        routeIncomingEvent(message, `make-cancel:${source}`).catch(e =>
            console.error('[MAKE CANCEL ROUTE ERROR]', e?.message || e));
        return;
    }
    reloadRuntimeConfigIfChanged();
    if (!(await ensurePlatformAccountForCommand(message))) return;
    // Stamp a per-message owner proof only after the master socket validates the
    // fromMe sender's PN/LID mapping. V153 persists this proof on that session;
    // group JIDs alone are never treated as owner identities.
    if (await isTrustedBotOwnAccountMessage(message)) {
        if (message?.raw && typeof message.raw === 'object') message.raw.__ownerBypassVerified = true;
        console.log('[UNIFIED PLATFORM] Verified owner sender on incoming message; passing session-scoped bypass proof to V153');
    }
    // V153 owns only its explicit BDRIS workflow (or an already-active V153 session).
    // Everything else remains under the original V5.6 router, preventing duplicate handling.
    if (await v153Engine?.shouldOwnRawMessage?.(message?.raw)) {
        if (!readyReceived || !client.sock) {
            console.warn('[V153 ROUTER] skipped command while master socket disconnected (no unsafe send)');
            return;
        }
        if (!v153ServicesReady || !v153Attached || typeof v153Engine.handleIncomingRaw !== 'function') {
            try {
                console.log('[V153 ROUTER] waiting for verified React Parser + V153 Worker readiness');
                await startV153Services();
            } catch (attachError) {
                console.error('❌ V153 command attach failed:', attachError?.stack || attachError);
                if (message?.raw?.key?.remoteJid && client.sock?.sendMessage) {
                    client.sock.sendMessage(message.raw.key.remoteJid, {text:'⚠️ আবেদন Engine এখনো প্রস্তুত নয়। WhatsApp Bot সচল আছে; V153 startup log পরীক্ষা করে আবার কমান্ড দিন।'}).catch(e=>console.error('V153 unavailable notification failed:',e.message));
                }
                return;
            }
        }
        console.log('➡️ MAIN ROUTER → V153: '+String(message?.body || message?.text || '').slice(0,80));
        v153Engine.handleIncomingRaw(message.raw).catch(e=>{
            console.error('❌ V153 HANDLER ERROR:',e?.stack||e);
            if(message?.raw?.key?.remoteJid && client.sock?.sendMessage) client.sock.sendMessage(message.raw.key.remoteJid,{text:'⚠️ আবেদন কমান্ড প্রসেস করতে সমস্যা হয়েছে: '+String(e?.message||e).slice(0,160)}).catch(()=>{});
        });
        return;
    }
    routeIncomingEvent(message, `messages.upsert:${source}`).catch(e => {
        console.log(`❌ messages.upsert route error: ${e?.message || e}`);
    });
});

// ============================================================
// MAIN MESSAGE HANDLER
// ============================================================


// ============================================================
// CANONICAL CUSTOMER/GROUP APPLICATION LOOKUP
// ============================================================

function canonicalCustomerId(message) {
    return String(
        message.customerId ||
        message.senderId ||
        message.author ||
        (
            message.from &&
            !String(message.from).endsWith('@g.us')
                ? message.from
                : ''
        ) ||
        ''
    ).trim();
}

function isGroupMessage(message) {
    return String(message?.from || '').trim().endsWith('@g.us');
}

function isPersonalMessage(message) {
    return !isGroupMessage(message);
}

// IMPORTANT: Group ID and Personal ID are different routing identities.
// Never manufacture a Group ID for a personal chat from a wrapper-provided
// message.groupId value. A group application must stay inside that exact
// group; a personal application must stay in the personal chat.
function canonicalGroupId(message) {
    return isGroupMessage(message) ? String(message.from || '').trim() : '';
}

function applicationMatchesMessage(app, message) {
    if (!app) return false;

    const cid = canonicalCustomerId(message);
    const gid = canonicalGroupId(message);
    const appCid = String(app.customerId || app.sender || '').trim();
    const appGid = String(app.groupId || '').trim();

    if (!cid || !appCid || appCid !== cid) return false;

    // Group application: exact Group ID is mandatory.
    if (gid) return !!appGid && appGid === gid;

    // Personal application: it must NOT inherit or match a group-bound app.
    return !appGid;
}



function saveCanonicalApplication(message, app) {
    if (!app) return app;
    app.customerId = app.customerId || (message ? canonicalCustomerId(message) : '');
    app.groupId = app.groupId || (message ? canonicalGroupId(message) : '');
    app.source = app.source || (message ? message.from : '');
    app.sender = app.sender || (message ? getSender(message) : '');
    app.updatedAt = Date.now();
    if (message) {
        const bodyName = extractName(message.body);
        if (isUsableName(bodyName)) {
            app.nameCandidates = Array.isArray(app.nameCandidates) ? app.nameCandidates : [];
            if (!app.nameCandidates.includes(bodyName)) app.nameCandidates.push(bodyName);
        }
    }
    (async () => {
        try {
            const aiName = await extractApplicantNameWithAi(app, message?.body || '');
            if (aiName) {
                if (!app.name && aiName.name) app.name = aiName.name;
                if (!app.nameBn && aiName.nameBn) app.nameBn = aiName.nameBn;
                if (!app.nameEn && aiName.nameEn) app.nameEn = aiName.nameEn;
                app.nameCandidates = [...new Set([
                    ...(Array.isArray(app.nameCandidates) ? app.nameCandidates : []),
                    ...(aiName.nameCandidates || [])
                ])];
                saveApplication(message || { from: app.source || '', author: app.sender || '' }, app);
            }
        } catch (_) {}
    })();
    saveApplication(message || { from: app.source || '', author: app.sender || '' }, app);
    return app;
}

const pendingEightDigitOfficePrompts = new Map();
const EIGHT_DIGIT_OFFICE_PROMPT_MS = 120000;

function extractEightDigitApplicationNumbers(text) {
    const normalized = normalizeDigits(String(text || ''));
    const found = [];
    const labeledRe = /(?:সংশোধনে?|সংশোধন)?\s*(?:আবেদন\s*প(?:ত্র|এ|র)|আবেদনপত্র|আবেদন)\s*(?:নম্বর|নং|নাম্বার)?\s*[:ঃ=\-–—]?\s*([0-9]{8})(?!\d)/gi;
    let m;
    while ((m = labeledRe.exec(normalized))) {
        found.push(m[1]);
    }
    const bareTokens = normalized.match(/(^|[^0-9])([0-9]{8})(?![0-9])/g) || [];
    for (const tok of bareTokens) {
        const hit = tok.match(/([0-9]{8})/);
        if (hit && /আবেদন|সংশোধন|application/i.test(normalized)) {
            found.push(hit[1]);
        }
    }
    return [...new Set(found)];
}

function eightDigitPromptKey(message, sender) {
    const chat = String(message?.from || '').trim();
    const who = String(sender || canonicalCustomerId(message) || '').trim();
    return `${chat}::${who}`;
}

async function persistEightDigitSubmission(message, sourceText, appNumber, officeObj) {
    const officeLabel = String(officeObj?.name || officeObj?.id || '').trim();
    const officeId = String(officeObj?.id || '').trim();
    const targetAddr = resolveOfficeTarget(officeObj);
    const nameCand = typeof extractName === 'function' ? extractName(sourceText) : null;
    const dobCand = typeof extractBirthDate === 'function' ? extractBirthDate(sourceText) : null;
    const brnCand = typeof officeMatcher?.extractBirthRegistrationNumber === 'function'
        ? officeMatcher.extractBirthRegistrationNumber(sourceText)
        : null;

    let app = typeof getApplicationByNumber === 'function' ? getApplicationByNumber(message, appNumber) : null;
    if (!app) {
        app = {
            applicationNumber: appNumber,
            name: nameCand || null,
            nameCandidates: nameCand && typeof isUsableName === 'function' && isUsableName(nameCand) ? [nameCand] : [],
            birthRegistrationNumber: brnCand || null,
            birthDate: dobCand || null,
            officeName: officeLabel || null,
            target: targetAddr || null,
            officeId: officeId || null,
            applicationReceivedSent: true,
            applicationSent: false,
            status: 'submitted_8digit',
            sessionActive: true,
            documentCount: 0,
            documentDeadlineAt: Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 120000),
            missingPromptId: null,
            doneSent: false
        };
    } else {
        app.sessionActive = true;
        if (officeLabel) app.officeName = officeLabel;
        if (targetAddr) app.target = targetAddr;
        if (officeId) app.officeId = officeId;
        if (!app.name && nameCand) app.name = nameCand;
        if (!app.birthDate && dobCand) app.birthDate = dobCand;
        if (!app.birthRegistrationNumber && brnCand) app.birthRegistrationNumber = brnCand;
        if (!app.status) app.status = 'submitted_8digit';
    }
    if (!app.originalSubmissionText) app.originalSubmissionText = String(sourceText || '').trim();
    if (app.target && !app.officeSerial) {
        try {
            if (typeof ensureApplicationSerial === 'function') {
                await ensureApplicationSerial(app);
            } else if (typeof nextOfficeSerial === 'function') {
                app.officeSerial = nextOfficeSerial(app.officeId || app.target);
            }
        } catch (serErr) {
            console.log('[8-DIGIT SERIAL WARN]', serErr?.message || serErr);
        }
    }
    if (typeof saveCanonicalApplication === 'function') {
        saveCanonicalApplication(message, app);
    }

    try {
        if (typeof officeMatchApplications !== 'undefined' && typeof officeMatchRecordKey === 'function') {
            const custJid = String(typeof canonicalCustomerId === 'function' ? canonicalCustomerId(message) : (message?.from || '')).trim();
            if (custJid && typeof officeIdentity?.allowedOwner === 'function' ? officeIdentity.allowedOwner(config, client, custJid) : Boolean(custJid)) {
                const nowTs = Date.now();
                const rec = {
                    applicationNumber: appNumber,
                    birthDate: app.birthDate || '',
                    birthRegistrationNumber: app.birthRegistrationNumber || '',
                    name: app.name || '',
                    nameBn: app.nameBn || '',
                    nameEn: app.nameEn || '',
                    officeId,
                    officeName: officeLabel,
                    officeNumber: String(officeObj?.number || '').trim(),
                    customerChatId: custJid,
                    groupId: String(message?.from || '').endsWith('@g.us') ? String(message.from).trim() : '',
                    createdAt: nowTs,
                    updatedAt: nowTs
                };
                const mKey = officeMatchRecordKey(rec);
                if (mKey) {
                    officeMatchApplications.set(mKey, rec);
                    if (typeof saveOfficeMatchApplications === 'function') saveOfficeMatchApplications();
                }
            }
        }
    } catch (e) {
        console.log('[8-DIGIT DB PERSIST WARN]', e.message);
    }
    return app;
}

async function handleEightDigitOfficeFlow(message, text, sender) {
    if (!message || message.hasMedia) return false;
    const body = String(text || '').trim();
    if (!body || /^\s*\//u.test(body)) return false;

    const now = Date.now();
    const key = eightDigitPromptKey(message, sender);
    const existingPrompt = pendingEightDigitOfficePrompts.get(key);

    if (existingPrompt) {
        if (now > Number(existingPrompt.expiresAt || 0)) {
            pendingEightDigitOfficePrompts.delete(key);
        } else {
            const matchedOffice = await resolveOfficeSmart(body, { allowShort: true });
            if (matchedOffice) {
                pendingEightDigitOfficePrompts.delete(key);
                const combinedText = `${existingPrompt.sourceText || ''}\n${body}`.trim();
                const savedApp = await persistEightDigitSubmission(message, combinedText, existingPrompt.appNumber, matchedOffice);
                const officeNum = String(matchedOffice.number || '').trim();
                const officeLabel = String(matchedOffice.name || matchedOffice.id || '').trim();
                let sentToOffice = false;
                if (savedApp && savedApp.target && typeof sendApplicationToOffice === 'function') {
                    sentToOffice = await sendApplicationToOffice(savedApp).catch((e) => {
                        console.log(`[8-DIGIT OFFICE SEND ERROR] app=${existingPrompt.appNumber} err=${e?.message || e}`);
                        return false;
                    });
                }
                const replyText = `✅ আবেদন জমা হয়েছে: ${existingPrompt.appNumber}\nঅফিস: ${officeLabel}`;
                await message.reply(replyText).catch(() => {});
                console.log(`[8-DIGIT OFFICE RESOLVED] app=${existingPrompt.appNumber} office=${officeLabel} number=${officeNum || 'NONE'} sentToOffice=${sentToOffice}`);
                return true;
            }
            return false;
        }
    }

    const eightDigitApps = extractEightDigitApplicationNumbers(body);
    if (!eightDigitApps.length) return false;

    const appNumber = eightDigitApps[0];
    const directOffice = await resolveOfficeSmart(body, { allowShort: true });
    if (directOffice) {
        const savedApp = await persistEightDigitSubmission(message, body, appNumber, directOffice);
        const officeNum = String(directOffice.number || '').trim();
        const officeLabel = String(directOffice.name || directOffice.id || '').trim();
        let sentToOffice = false;
        if (savedApp && savedApp.target && typeof sendApplicationToOffice === 'function') {
            sentToOffice = await sendApplicationToOffice(savedApp).catch((e) => {
                console.log(`[8-DIGIT OFFICE SEND ERROR] app=${appNumber} err=${e?.message || e}`);
                return false;
            });
        }
        const replyText = `✅ আবেদন জমা হয়েছে: ${appNumber}\nঅফিস: ${officeLabel}`;
        await message.reply(replyText).catch(() => {});
        console.log(`[8-DIGIT DIRECT OFFICE] app=${appNumber} office=${officeLabel} number=${officeNum || 'NONE'} sentToOffice=${sentToOffice}`);
        return true;
    }

    pendingEightDigitOfficePrompts.set(key, {
        appNumber,
        sourceText: body,
        createdAt: now,
        expiresAt: now + EIGHT_DIGIT_OFFICE_PROMPT_MS
    });

    pendingEightDigitOfficePrompts.set(key, {
        appNumber,
        createdAt: now,
        expiresAt: now + EIGHT_DIGIT_OFFICE_PROMPT_MS
    });
    setTimeout(() => {
        const cur = pendingEightDigitOfficePrompts.get(key);
        if (cur && cur.createdAt === now) {
            pendingEightDigitOfficePrompts.delete(key);
        }
    }, EIGHT_DIGIT_OFFICE_PROMPT_MS + 1000).unref?.();

    await message.reply(`❓ আবেদন নম্বর: ${appNumber}\nঅফিসের নাম কী? (২ মিনিটের মধ্যে লিখুন)`).catch(() => {});
    console.log(`[8-DIGIT OFFICE PROMPT SENT] app=${appNumber} key=${key}`);
    return true;
}

async function handleIncomingMessage(message) {
    try {
        reloadRuntimeConfigIfChanged();
        const unlockMatch = (typeof cleanText === 'function' ? cleanText(message?.body || '') : String(message?.body || '').trim()).match(/^\/unlockdob\s+(.+)$/i);
        if (unlockMatch) {
            const targetDobArg = String(unlockMatch[1] || '').trim();
            const senderJid = String(message?.sender || message?.participant || message?.from || '').trim();
            const isOwner = Boolean(
                message?.fromMe ||
                (typeof isAdminOrOwner === 'function' && isAdminOrOwner(senderJid, message)) ||
                (config?.OWNER_JID && senderJid.includes(String(config.OWNER_JID).split('@')[0]))
            );
            if (!isOwner) {
                return true;
            }
            const unlocked = unlockDeliveredDob(targetDobArg);
            const replyText = unlocked
                ? `🔓 DOB unlocked: ${targetDobArg}`
                : `⚠️ DOB lock not found: ${targetDobArg}`;
            if (typeof send === 'function' && message?.from) {
                await send(message.from, replyText);
            }
            return true;
        }
        // Never process the bot's own outbound messages as customer input.
        // This guard must run before classification, auto-routing, persistence,
        // replies, or any application/document state mutation.
        if (isBotSelfMessage(message) || isRecentMakeBotReply(message)) {
            const selfBody = typeof cleanText === 'function' ? cleanText(message?.body || '') : String(message?.body || '').trim();
            const selfKey = `SELF:${canonicalNumberForConfig(getSender(message) || message?.from || 'BOT') || String(message?.from || 'BOT').trim()}`;
            if (/^\/\s*(?:notice|নোটিশ)\s*$/iu.test(selfBody) || (noticeDrafts.has(selfKey) && selfBody)) {
                if (await handleNoticeCommand(message)) return;
            }
            console.log(`⏭️ BOT GENERATED MESSAGE IGNORED → ${message.from || ''}`);
            return;
        }

        // Notice is an isolated Office command flow. It must be handled before
        // application/order classification so notice text can never enter those
        // sessions. Only authorized Office senders can open it.
        if (await handleNoticeCommand(message)) return;

        ensureSerializedMessageId(message);
        const text = cleanText(message.body);
        sixDigitCodeMonitor.recordMessage(message);
        const sender = getSender(message);
        const messageClass = messageClassifier.classifyMessage(message);
        const applicationNumbers = extractApplicationNumbers(text);
        const incomingApplicationNumber = applicationNumbers[0] || null;

        // Office identity MUST be resolved before any AI classifier or Customer flow.
        // This prevents configured Office text/media from consuming Gemini quota or
        // entering the 3-minute Customer document pipeline.
        const rawOfficeKey = message?.raw?.key || {};
        const officeIdentityCandidates = isGroupMessage(message) ? [message.from] : [message.from, rawOfficeKey.remoteJidAlt, rawOfficeKey.participantAlt, message?.author].filter(Boolean);
        let incomingOffice = null;
        for (const officeIdentity of officeIdentityCandidates) {
            incomingOffice = await resolveOfficeByIncomingChat(officeIdentity, message);
            if (incomingOffice) break;
        }
        if (incomingOffice) {
            if (message.hasMedia) {
                // Persist the resolved office identity for subsequent messages from this LID.
                if (String(message.from || '').endsWith('@lid') && incomingOffice.number) {
                    try {
                        const bindings = fs.existsSync(OFFICE_LID_BINDINGS_FILE) ? JSON.parse(fs.readFileSync(OFFICE_LID_BINDINGS_FILE,'utf8')) : {};
                        bindings[String(message.from)] = {officeId:String(incomingOffice.id||''),officeNumber:String(incomingOffice.number)};
                        const tmp=OFFICE_LID_BINDINGS_FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(bindings,null,2),'utf8');fs.renameSync(tmp,OFFICE_LID_BINDINGS_FILE);
                    } catch(e) { console.log('[V306 OFFICE ID SAVE FAILED]',e.message); }
                }
                await handleOfficeImageMatch(message,incomingOffice);
                return;
            }
            if (!/^\s*\//u.test(text)) {
                console.log(`⏭️ OFFICE ORDINARY MESSAGE IGNORED → ${incomingOffice.id || incomingOffice.name} → ${message.from}`);
                return;
            }
        }

        const rawEightDigitCandidate = message?.body || message?.caption || '';
        const eightDigitText = cleanText(rawEightDigitCandidate) || String(rawEightDigitCandidate || '').trim();
        if (await handleEightDigitOfficeFlow(message, eightDigitText || text, sender)) {
            return;
        }

        // Format classification and forwarding to external office number are disabled here.
        // Local rules + GEO verification already handled incoming format messages above without API calls.
        let aiFormat = { isFormat:false };
        const existingIncomingApplication = incomingApplicationNumber
            ? getApplicationByNumber(message, incomingApplicationNumber)
            : null;
        const multiApplication = applicationNumbers.length > 1;

        console.log('\n------------------------------------------');
        console.log('📩 NEW MESSAGE');
        console.log('Source:', message.from);
        console.log('Sender:', sender);
        console.log('Media:', message.hasMedia);
        console.log('Applications:', applicationNumbers.join(', ') || '-');
        console.log('Classifier:', `${messageClass.type} (${Math.round((messageClass.confidence || 0) * 100)}%)`);
        console.log('Text:', text);
        const autoRouteRule = autoOfficeRoutingForSource(message.from);
        if (autoRouteRule) {
            const explicitOfficeForLog = findOffice(officeRoutingText(text), { allowShort: true });
            const autoOffice = autoOfficeForSource(message);
            if (explicitOfficeForLog) {
                console.log(
                    `🎯 EXPLICIT OFFICE OVERRIDE → ${message.from} → ${explicitOfficeForLog.name}`
                );
            } else {
                console.log(
                    `🚀 AUTO-OFFICE FALLBACK → ${message.from} → ${autoOffice?.name || autoRouteRule.defaultOfficeId || 'UNMAPPED'}`
                );
            }
        }
        console.log('------------------------------------------');

        // Non-Office media may still be inspected by the legacy matcher. Configured
        // Office media has already returned through the dedicated Office pipeline above.
        if (await handleOfficeImageMatch(message)) return;

        if (await handleJsonConvert(message)) return;

        const activeAppsBefore = getCustomerApplications(message, { activeOnly: true });
        const explicitOrderCommand = /^(?:\/orders?|\/myorders?)\b/i.test(text) || /^order\s+system$/i.test(text) || /^🛒\s*order/i.test(text) || /^\/?order\s*(?:1[0-3]|[1-9])\s*$/i.test(text);
        if (config.ORDER_SYSTEM_ENABLED !== false && (explicitOrderCommand || activeAppsBefore.length === 0)) {
            if (config.ORDER_SYSTEM_ENABLED !== false && await orderSystem.handle(message)) return;
        }

        if (await handleOfficeCancelResponse(message)) return;

        let chat = null;
        let subject = '';
        try {
            chat = await message.getChat();
            subject = chat && chat.isGroup ? cleanText(chat.name) : '';
        } catch (e) {
            console.log('⚠️ getChat error (ignored for routing):', e.message);
        }

        // Console-only Group ID helper. This uses the actual message source
        // and does not depend on the member's WhatsApp number or @lid value.
        const messageIsGroup = String(message.from || '').endsWith('@g.us');
        if (messageIsGroup) {
            const detectedGroupId = String(
                (chat && chat.id && chat.id._serialized) ||
                message.from ||
                ''
            ).trim();
            console.log('👥 GROUP DETECTED');
            console.log(`   Group Name: ${subject || '(name unavailable)'}`);
            console.log(`   Group ID: ${detectedGroupId || '(id unavailable)'}`);
            console.log(`   Customer/Sender: ${sender || '(unknown)'}`);
            console.log('   👉 এই Group ID-টাই AUTO-OFFICE GROUP config-এ ব্যবহার করা যাবে।');
        }

        const fixedOffice = fixedOfficeForGroup(subject);

        // FORMAT forwarding to external office number and AI format classification are disabled.
        // Verified formats are handled strictly by local rules + GEO data without external API calls.
        if (!incomingApplicationNumber && !message.hasMedia && aiFormat.isFormat === true) {
            return;
        }

        // Multiple Application Numbers in one message are accepted, but the
        // accompanying document is intentionally NOT guessed or assigned.
        if (multiApplication) {
            const office = fixedOffice || applicationOfficeForMessage(message, text);
            for (const appNumber of applicationNumbers) {
                let app = getApplicationByNumber(message, appNumber);
                if (!app) {
                    app = {
                        applicationNumber: appNumber,
                        name: extractName(text),
                        nameCandidates: [extractName(text)].filter(isUsableName),
                        birthRegistrationNumber: officeMatcher.extractBirthRegistrationNumber(text),
                        birthDate: extractBirthDate(text) || await (async()=>{try{return await officeAI.normalizeDob(config,text);}catch(e){console.log(`⚠️ DOB AI FALLBACK FAILED → ${e.message}`);return null;}})(),
                        officeName: office ? office.name : null,
                        target: office ? resolveOfficeTarget(office) : null,
                        officeId: office ? office.id : null,
                        applicationReceivedSent: false,
                        applicationSent: false,
                        status: 'ambiguous_documents',
                        sessionActive: true,
                        documentCount: 0,
                        documentDeadlineAt: Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 120000),
                        missingPromptId: null,
                        doneSent: false
                    };
                    saveCanonicalApplication(message, app);
                } else {
                    app.sessionActive = true;
                    saveCanonicalApplication(message, app);
                }
            }
            // Any old pre-application hold becomes ambiguous once multiple apps are introduced.
            preApplicationMediaBatches.delete(preApplicationMediaKey(message));
            await message.reply(
                `⚠️ একসাথে একাধিক আবেদন নম্বর গ্রহণ করা হয়েছে: ${applicationNumbers.join(', ')}\n` +
                `ডকুমেন্ট কোন আবেদন নম্বরের তা বোঝা যাচ্ছে না।\n` +
                `প্রতিটি ডকুমেন্ট আলাদা করে সংশ্লিষ্ট আবেদন নম্বর উল্লেখ করে দিন।`
            ).catch(() => {});
            return;
        }

        // A single Application Number starts a new active session. A new
        // application closes the previous active session for this customer/group.
        if (incomingApplicationNumber) {
            expireFormatSessionForApplication(message, incomingApplicationNumber);

            // IMPORTANT: Re-sending the SAME Application Number is an update to
            // the existing session, not a new Application. Never close it,
            // allocate a new serial, or resend the Office header.
            const existingApp = getApplicationByNumber(message, incomingApplicationNumber);
            if (!existingApp) {
                expireApplicationSessionForNewStart(message, incomingApplicationNumber);
            }

            // Explicit Office/Zone in the incoming message has priority over
            // the source's default auto-office. The default is only a fallback
            // when no Office can be extracted from the Application message.
            const parsedOffice = fixedOffice || await resolveOfficeSmart(text, { allowShort: true });
            const office = parsedOffice || autoOfficeForSource(message);
            let app = existingApp;
            if (!app) {
                app = {
                    applicationNumber: incomingApplicationNumber,
                    name: extractName(text),
                    nameCandidates: [extractName(text)].filter(isUsableName),
                    birthRegistrationNumber: officeMatcher.extractBirthRegistrationNumber(text),
                    birthDate: extractBirthDate(text),
                    officeName: office ? office.name : null,
                    target: office ? resolveOfficeTarget(office) : null,
                    officeId: office ? office.id : null,
                    applicationReceivedSent: false,
                    applicationSent: false,
                    status: 'waiting_document',
                    sessionActive: true,
                    documentCount: 0,
                    documentDeadlineAt: Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 120000),
                    missingPromptId: null,
                    doneSent: false
                };
            } else {
                app.sessionActive = true;
                // An explicit Office in a repeated Application message is a
                // correction/update. Apply it even when a default Office was
                // previously assigned. Preserve the existing serial.
                if (parsedOffice) {
                    app.officeName = parsedOffice.name;
                    app.target = resolveOfficeTarget(parsedOffice);
                    app.officeId = parsedOffice.id;
                } else if (office && !app.officeName) {
                    app.officeName = office.name;
                    app.target = resolveOfficeTarget(office);
                    app.officeId = office.id;
                }
                app.name = app.name || extractName(text);
                app.birthDate = app.birthDate || extractBirthDate(text);
                app.birthRegistrationNumber = app.birthRegistrationNumber || officeMatcher.extractBirthRegistrationNumber(text);
            }

            if (!app.originalSubmissionText) app.originalSubmissionText = String(text || message.body || '').trim();
            saveCanonicalApplication(message, app);
            const autoRoute = isAutoOfficeRoutingSource(message);
            if (autoRoute && !app.target) {
                    app.target = autoOffice.number || app.target;
            }

            const missing = missingApplicationFields(app, { skipOffice: autoRoute });

            // A mapped group + explicit Application Number is enough to start
            // document intake. Name/DOB may be missing and can be learned from
            // the document itself. Do not discard the document in this case.
            // Application Number + Office is enough to start document intake.
            // Name/DOB are deliberately NOT requested here when either is missing:
            // the next document is allowed to supply the missing fields via OCR/PDF
            // analysis. This preserves the old complete-data flow while adding the
            // requested document-as-fallback behavior.
            const allowDocumentIntakeWithoutNameDob =
                !!app.applicationNumber &&
                !!app.officeName &&
                !!app.target &&
                !!app.officeId &&
                (!isUsableName(app.name) || !app.birthDate);

            if (missing.length && !allowDocumentIntakeWithoutNameDob) {
                app.missingPromptId = await askMissingFields(message, missing);
                saveCanonicalApplication(message, app);
                return;
            }

            if (allowDocumentIntakeWithoutNameDob) {
                app.sessionActive = true;
                // Do not ask for Name/DOB now. They may arrive with the document.
                // Application Number and Office remain mandatory.
                saveCanonicalApplication(message, app);
            }

            // An explicit Application Number now identifies this Application and
            // removes any previous ambiguous-document state created by a multi-app message.
            app.sessionActive = true;
            if (!app.documentDeadlineAt) app.documentDeadlineAt = Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 120000);
            if (String(app.status || '') === 'ambiguous_documents') app.status = 'waiting_document';

            if (!app.applicationReceivedSent) {
                app.applicationReceivedSent = true;
                await sendApplicationReceived(message, app);
            }
            saveCanonicalApplication(message, app);

            // Documents that arrived just before the Application Number are now
            // eligible for this explicit application. Attach them instead of discarding.
            if (isApplicationAcceptedForDocuments(app)) {
                const held = await attachPreApplicationDocuments(app, message);
                if (held) {
                    saveCanonicalApplication(message, app);
                    console.log('📦 PRE-APPLICATION DOCUMENTS READY FOR COLLAGE → ' + app.applicationNumber + ' → ' + held);
                    if (getApplicationBatch(app).items.length) await processApplicationBatch(app);
                }
            }

            if (message.hasMedia) {
                if (!documentTypeAllowed(message)) return;

                // If this Application already exists, an Application Number in
                // the Document message is an explicit assignment. Route it to
                // that Application immediately. This is how a customer can
                // safely mention the Application Number after being asked.
                if (existingIncomingApplication && isApplicationAcceptedForDocuments(existingIncomingApplication)) {
                    if (queueApplicationDocument(existingIncomingApplication, message)) {
                        await processApplicationBatch(existingIncomingApplication);
                    }
                    return;
                }

                // Same-message parsing is atomic: the just-created Application
                // is the explicit owner of this media, so accept it immediately.
                if (queueApplicationDocument(app, message)) await processApplicationBatch(app);
                return;
            }
            // Never bind a previously unbound document to a new Application.
            discardPreApplicationDocuments(message, 'new_application');
            return;
        }

        // Media without an Application Number.
        if (message.hasMedia) {
            if (!documentTypeAllowed(message)) return;

            let activeApps = getCustomerApplications(message, { activeOnly: true });
            // Application may be present in memory with sessionActive=true while
            // its persisted Office routing fields are incomplete. Repair those
            // fields before deciding that the document must be held.
            for (const candidate of activeApps) {
                ensureApplicationOfficeForDocuments(candidate, message);
                saveCanonicalApplication(message, candidate);
            }
            let acceptedApps = activeApps.filter(app => isApplicationAcceptedForDocuments(app, message));

            // Race/persistence safety: if the Application message was just
            // processed for this same sender but sessionActive was not retained
            // (for example during rapid WhatsApp message delivery), recover a
            // single recent application for the exact customer/source. Never do
            // this when multiple applications exist, because that would create
            // an unsafe document assignment.
            if (acceptedApps.length === 0) {
                // Strong recovery: WhatsApp can represent the same customer as
                // @lid/@c.us and the app may have been persisted with a stale
                // group/source or session flag. For a MEDIA message, first look
                // for exactly one recent application belonging to the same
                // customer identity. Never use this when there is more than one.
                const cid = canonicalCustomerId(message);
                const strictCandidates = [];
                for (const app of applications.values()) {
                    if (!app || !app.applicationNumber) continue;
                    if (cid && String(app.customerId || '') !== cid) continue;
                    ensureApplicationOfficeForDocuments(app, message);
                    if (!app.target || !app.officeName) continue;
                    if (String(app.status || '') === 'ambiguous_documents') continue;
                    // Application Number + Office is sufficient for document
                    // ownership. Name/DOB/parents can be learned from media.
                    if (!isApplicationAcceptedForDocuments(app, message)) continue;
                    strictCandidates.push(app);
                }
                const uniqueCandidates = [...new Map(strictCandidates.map(a => [String(a.applicationNumber), a])).values()]
                    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));

                console.log(`🔎 DOCUMENT APPLICATION LOOKUP → customer=${cid || '-'} active=${activeApps.length} accepted=${acceptedApps.length} candidates=${uniqueCandidates.map(a => a.applicationNumber).join(',') || 'none'}`);

                if (uniqueCandidates.length === 1) {
                    const recovered = uniqueCandidates[0];
                    recovered.sessionActive = true;
                    recovered.status = 'waiting_document';
                    saveCanonicalApplication(message, recovered);
                    activeApps = [recovered];
                    acceptedApps = [recovered];
                    console.log(`🔗 SINGLE-APPLICATION RECOVERY → ${recovered.applicationNumber} → ${cid}`);
                }
            }

            // If exactly one active application exists for this customer/source,
            // it owns the incoming document even when the application-received
            // acknowledgement has not yet been sent. This prevents a document
            // arriving immediately after the Application from being mislabeled
            // as "BEFORE APPLICATION" and parked in the wrong queue.
            if (acceptedApps.length === 1) {
                const app = acceptedApps[0];
                if (!app.applicationReceivedSent) {
                    app.applicationReceivedSent = true;
                    await sendApplicationReceived(message, app);
                    saveCanonicalApplication(message, app);
                }
                if (Number(app.documentCount || 0) >= (config.MAX_DOCUMENTS || 6)) {
                    await message.reply(`⚠️ আবেদন ${app.applicationNumber} এর সর্বোচ্চ ৬টি ডকুমেন্ট ইতোমধ্যে জমা হয়েছে।`).catch(() => {});
                    return;
                }
                const queued = queueApplicationDocument(app, message);
                // Queue immediately. OCR/enrichment must not delay intake of the
                // next document in a rapid WhatsApp burst.
                if (queued) {
                    enrichApplicationFromDocument(app, message)
                        .then(() => saveCanonicalApplication(message, app))
                        .catch(e => console.log('DOCUMENT ENRICHMENT FAILED: ' + app.applicationNumber + ': ' + e.message));
                    await processApplicationBatch(app);
                }
                return;
            }

            // If several applications are active, try to identify the document
            // from its own DOB/name before asking the customer for an application number.
            if (activeApps.length > 1) {
                try {
                    const media = await downloadMediaWithRetry(message);
                    const info = await officeMatcher.analyzeMedia(media, config);
                    const scored = activeApps.map(app => {
                        const dobMatch = !!info.birthDate && !!app.birthDate &&
                            officeMatcher.normalizeBirthDate(app.birthDate) === officeMatcher.normalizeBirthDate(info.birthDate);
                        const ns = officeMatcher.nameScore(info.names || [], app);
                        return { app, dobMatch, ns, score: (dobMatch ? 1 : 0) + ns };
                    }).sort((a,b) => b.score - a.score);
                    const top = scored[0], second = scored[1];
                    const confident = top && (top.dobMatch && top.ns >= Number(config.OFFICE_MATCH_NAME_THRESHOLD || 0.72) ||
                        top.dobMatch && (!second || top.score - second.score >= Number(config.OFFICE_MATCH_MIN_MARGIN || 0.10)) ||
                        !info.birthDate && top.ns >= Number(config.OFFICE_MATCH_NAME_THRESHOLD || 0.72) && (!second || top.ns - second.ns >= Number(config.OFFICE_MATCH_MIN_MARGIN || 0.10)));
                    if (confident) {
                        const app = top.app;
                        const queued = queueApplicationDocument(app, message);
                        if (queued) {
                            enrichApplicationFromDocument(app, message)
                                .catch(e => console.log('DOCUMENT ENRICHMENT FAILED: ' + app.applicationNumber + ': ' + e.message));
                            await processApplicationBatch(app);
                        }
                        console.log(`🎯 MULTI-APPLICATION DOCUMENT MATCHED → ${app.applicationNumber}`);
                        return;
                    }
                } catch (e) {
                    console.log(`⚠️ MULTI-APPLICATION DOCUMENT MATCH SKIPPED → ${e.message}`);
                }
                await message.reply(
                    `⚠️ একাধিক আবেদন সক্রিয় আছে। ডকুমেন্ট কোন আবেদনের তা নিশ্চিতভাবে বোঝা যাচ্ছে না।\n` +
                    `ডকুমেন্টের সাথে সংশ্লিষ্ট আবেদন নম্বর উল্লেখ করে দিন।`
                ).catch(() => {});
                return;
            }

            // When media arrives WITHOUT an active open document window (e.g. customer
            // forwards documents a few seconds before forwarding the new Application text),
            // hold it as a pre-application document so the upcoming Application attaches it
            // instead of reopening an old expired application session.
            if (config.CUSTOMER_PREAPP_DOCUMENT_HOLD_ENABLED !== false) {
                holdPreApplicationDocument(message);
                return;
            }

            // No application yet: keep the document temporarily. It must not be
            // discarded just because the Application Number arrived later.
            if (config.CUSTOMER_PREAPP_DOCUMENT_HOLD_ENABLED !== false) {
                holdPreApplicationDocument(message);
            }
            return;
        }

        // Missing-field reply or office selection for a single active Application.
        const activeApps = getCustomerApplications(message, { activeOnly: true });
        if (activeApps.length === 1) {
            const app = activeApps[0];
            const autoRoute = isAutoOfficeRoutingSource(message);
            const selectedOffice = await resolveOfficeSmart(text, { allowShort: true });

            // Continue collecting missing Application fields from subsequent
            // customer messages, even when they are not replies to the bot's
            // previous prompt. This supports: Application No -> Name -> DOB -> Zone.
            let fieldChanged = false;
            if (!app.name) {
                const candidateName = extractName(text);
                if (isUsableName(candidateName)) {
                    app.name = candidateName;
                    fieldChanged = true;
                }
            }
            if (!app.birthDate) {
                let candidateDate = extractBirthDate(text);
                if (!candidateDate) {
                    try { candidateDate = await officeAI.normalizeDob(config, text); }
                    catch (e) { console.log(`⚠️ DOB AI FALLBACK FAILED → ${e.message}`); }
                }
                if (candidateDate) {
                    app.birthDate = candidateDate;
                    fieldChanged = true;
                }
            }
            if (selectedOffice) {
                if (app.officeName !== selectedOffice.name || app.target !== selectedOffice.number || app.officeId !== selectedOffice.id) {
                    app.officeName = selectedOffice.name;
                    app.target = selectedOffice.number;
                    app.officeId = selectedOffice.id;
                    fieldChanged = true;
                }
            }

            // Persist every valid follow-up field immediately. Previously a
            // standalone Name/DOB message was only changed in memory and then
            // discarded when the message was not itself the final missing field.
            if (fieldChanged) saveCanonicalApplication(message, app);

            const incrementalMissing = missingApplicationFields(app, { skipOffice: autoRoute });
            if (incrementalMissing.length === 0) {
                app.sessionActive = true;
                if (!app.documentDeadlineAt) app.documentDeadlineAt = Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 120000);
                app.status = 'waiting_document';

                if (!app.applicationReceivedSent) {
                    app.applicationReceivedSent = true;
                    await sendApplicationReceived(message, app);
                }
                saveCanonicalApplication(message, app);

                const heldDocs = takePreApplicationDocumentsForApplication(app, message);
                if (Array.isArray(heldDocs) && heldDocs.length) {
                let attached = 0;
                for (const item of heldDocs) {
                const docMsg = item?.message || item;
                if (docMsg && queueApplicationDocument(app, docMsg)) {
                attached++;
                enrichApplicationFromDocument(app, docMsg)
                .catch(e => console.log('DOCUMENT ENRICHMENT FAILED: ' + app.applicationNumber + ': ' + e.message));
                }
                }
                if (attached > 0) {
                console.log(`📎 ATTACHED PRE-APPLICATION DOCUMENTS → ${app.applicationNumber} (${attached})`);
                await processApplicationBatch(app);
                }
                }
                console.log(`✅ APPLICATION DATA COMPLETED FROM FOLLOW-UP TEXT → ${app.applicationNumber}`);
                return;
            }
            const promptReply = await isReplyToMessage(message, app.missingPromptId);
            const officeReply = !message.hasMedia && !!selectedOffice;

            if (promptReply || officeReply) {
                if (selectedOffice) {
                    app.officeName = selectedOffice.name;
                    app.target = selectedOffice.number;
                    app.officeId = selectedOffice.id;
                }
                if (!app.birthDate) app.birthDate = extractBirthDate(text) || app.birthDate;
                if (!isUsableName(app.name)) {
                    const replyName = extractName(text);
                    if (isUsableName(replyName)) app.name = replyName;
                }
                const missing = missingApplicationFields(app);
                if (missing.length) {
                    app.missingPromptId = await askMissingFields(message, missing);
                    saveCanonicalApplication(message, app);
                    return;
                }
                app.sessionActive = true;

                if (!app.applicationReceivedSent) {
                    app.applicationReceivedSent = true;
                    await sendApplicationReceived(message, app);
                }
                saveCanonicalApplication(message, app);
                return;
            }

            // Do not forward age text, format-like fragments, or ordinary text to Office.
            if (config.CUSTOMER_TEXT_IGNORE_WHEN_APPLICATION_ACTIVE !== false) {
                console.log(`⏳ APPLICATION ACTIVE → TEXT IGNORED → ${app.applicationNumber}`);
                return;
            }
            console.log(`⏳ APPLICATION ACTIVE → TEXT NOT FORWARDED → ${app.applicationNumber}`);
        }
    } catch (error) {
        console.log('\n❌ MESSAGE HANDLER ERROR');
        console.log(error.message);
        console.log(error.stack);
    }
}

// ============================================================
// DEBUG MESSAGE_CREATE
// ============================================================


// ============================================================
// SAFE CHAT LOOKUP
// ============================================================
// Chat metadata is optional. Application/document routing NEVER depends on it.
async function safeGetChat(message) {
    try {
        return await message.getChat();
    } catch (err) {
        console.log(`⚠️ getChat error (ignored for routing): ${err?.message || err}`);
        return null;
    }
}


// ============================================================
// MEDIA APPLICATION RESOLVER
// ============================================================

function resolveMediaApplication(message, explicitApplicationNumber = null) {
    const active = getCustomerApplications(message, { activeOnly: true });
    if (explicitApplicationNumber) return getApplicationByNumber(message, explicitApplicationNumber);
    return active.length === 1 ? active[0] : null;
}

// ============================================================
// INCOMING MESSAGE EVENT BRIDGE
// ============================================================
const handledIncomingMessageIds = new Set();

const makeHandledMessageIds = new Map();
const MAKE_MESSAGE_DEDUPE_MS = 30000;

function makeIncomingMessageId(message) {
    return String(
        message?.id?._serialized ||
        message?.id?.id ||
        ''
    ).trim();
}

function isDuplicateMakeMessage(message) {
    const id = makeIncomingMessageId(message);
    if (!id) return false;

    const now = Date.now();
    for (const [oldId, timestamp] of makeHandledMessageIds) {
        if (now - timestamp > MAKE_MESSAGE_DEDUPE_MS) {
            makeHandledMessageIds.delete(oldId);
        }
    }

    if (makeHandledMessageIds.has(id)) return true;

    makeHandledMessageIds.set(id, now);
    if (makeHandledMessageIds.size > 5000) {
        const first = makeHandledMessageIds.keys().next().value;
        if (first) makeHandledMessageIds.delete(first);
    }
    return false;
}

function incomingMessageKey(message) {
    return (
        message?.id?._serialized ||
        message?.id?.id ||
        `${message?.from || ''}:${message?.timestamp || ''}:${message?.body || ''}:${message?.hasMedia ? 'media' : 'text'}`
    );
}

async function finalizeMakeAddressPdf(session,message,options={}){
    assertMakeSessionActive(session);
    if (!hasRealBdrisOnlineData(session?.verifiedData || session?.data)) {
        throw new Error('Verified BDRIS online result empty; PDF blocked.'); // finalizeMakeAddressPdf: Verified BDRIS online result empty
    }
    assertMakeSessionActive(session);
    const office=session.data?.registrationOffice||session.data?.registerOfficeLocation||'';
    session.pdfImage=session.mode==='original'?null:await findMakePDFImage(office);
    assertMakeSessionActive(session);
    const confirmed=options.reactionConfirmed!==false;
    await makeReply(message,session.mode==='original'?(confirmed?'⏳ ঠিকানা Reaction দিয়ে confirm হয়েছে। Original PDF তৈরি হচ্ছে...':'⏳ ঠিকানা পাওয়া গেছে। Original PDF তৈরি হচ্ছে...'):(confirmed?'⏳ ঠিকানা Reaction দিয়ে confirm হয়েছে। PDF তৈরি হচ্ছে...':'⏳ দুই লাইনের ঠিকানা পাওয়া গেছে। PDF তৈরি হচ্ছে...'));
    const makeCost=Number(config.MAKE_WALLET_COST??4);
    const makeJobId='make_pdf:'+String(session.key||makeKey(message))+':'+String(session.createdAt||session.updatedAt||session.brn);
    const makeReservation=await reserveCentralJob(message,makeCost,'make_pdf',makeJobId);
    try {
        const pdf=await makeGeneratePDF(session,session.addressBn,session.addressEn);
        assertMakeSessionActive(session);
        const media={mimetype:'application/pdf',data:pdf.toString('base64'),filename:'BRC_'+session.brn+'.pdf'};
        const caption=session.pdfImage
          ? 'PDF successfully generated\nRegistered Office: '+office+'\nZone Image: '+session.pdfImage.name
          : 'PDF successfully generated\nRegistered Office: '+office+'\nZone image unavailable; other PDF content is included.';
        await sendMediaSafely(session.key||message.from,media,{caption});
        await settleCentralJob(makeReservation,true,makeJobId);
    } catch(error) {
        if(makeReservation?.reservationKey) {
            try{await settleCentralJob(makeReservation,false,makeJobId);}catch(refundError){console.error('[CENTRAL WALLET RELEASE FAILED]',refundError.message);}
        }
        throw error;
    }
    makeSessions.delete(session.key||makeKey(message));
}
async function handleMakeAddressReaction(message){
    const emoji=String(message?.reaction||'').trim(), target=String(message?.reactionTargetId||'').trim();
    if(!emoji||!target)return false;
    for(const session of makeSessions.values()){
        if(session.step!=='address_review')continue;
        const choices=session.addressReviewChoices||{};
        let selected=null;
        for(const choice of Object.values(choices)){
            const id=String(choice?.id||'');
            if(id && (id===target || id.endsWith(`_${target}`))){ selected=choice; break; }
        }
        if(!selected){
            const id=String(session.addressReviewMessageId||'');
            if(id && !id.endsWith(`_${target}`) && id!==target)continue;
        } else {
            session.addressBn=selected.addressBn; session.addressEn=selected.addressEn;
            console.log('[MAKE ADDRESS REACTION] selected preview', selected===choices.plain?'PLAIN':'LABELED');
        }
        session.step='address_generating'; session.updatedAt=Date.now();
        try{ await finalizeMakeAddressPdf(session,message,{reactionConfirmed:true}); }
        catch(e){ makeSessions.delete(session.key); await client.sendMessage(session.key,`❌ PDF তৈরি হয়নি। ${e?.message||e}`); }
        return true;
    }
    return false;
}

async function handleMakeOriginalReaction(message){
    const emoji=String(message?.reaction||'').trim();
    const target=String(message?.reactionTargetId||'').trim();
    if(!emoji||!target)return false;
    for(const session of makeSessions.values()){
        const reviewId=String(session.reviewMessageId||'');
        if(session.mode!=='original'||session.step!=='original_review')continue;
        if(reviewId && !reviewId.endsWith(`_${target}`) && reviewId!==target)continue;
        session.step='address'; session.updatedAt=Date.now();
        const prompt='✅ Make Original data confirm হয়েছে।\n\nএখন বাংলা ও English ঠিকানা এক মেসেজে দিন।\n\nউদাহরণ:\nবাংলা: বাড়ি, গ্রাম, পোস্ট অফিস\nEnglish: House, Village, Post Office';
        rememberMakeBotReply(prompt);
        await client.sendMessage(session.key,prompt);
        return true;
    }
    return false;
}

function ownerMappingInputAllowed(message){
    if(message?.hasMedia)return false;
    if(!officeIdentity.allowedOwner(config,client,message?.from))return false;
    if(isGroupMessage(message)&&!officeIdentity.customerGroup(config,message.from))return false;
    const text=cleanText(message.body||'');
    return (!!extractApplicationNumber(text)&&!!extractBirthDate(text))||isBirthRegistrationFormat(text);
}

const mSessions = new Map();
function mSessionKey(m){ const x=String((m&&(m.from||(m.key&&m.key.remoteJid)))||'').trim(); return x.replace(/:.*$/g,''); }
function extractMQuotedText(m){ const rs=[m,m&&m.raw,m&&m._raw].filter(Boolean); for(const x of rs){ const ext=x.quoted||(x.message&&x.message.extendedTextMessage); const q=ext&&ext.contextInfo&&ext.contextInfo.quotedMessage; if(q){ const v=q.conversation||(q.extendedTextMessage&&q.extendedTextMessage.text)||(q.imageMessage&&q.imageMessage.caption)||(q.documentMessage&&q.documentMessage.caption)||''; if(String(v).trim())return String(v).trim(); } if(x.quoted&&typeof x.quoted.body==='string'&&x.quoted.body.trim())return x.quoted.body.trim(); } return ''; }
function extractReadableError(errOrObj, fallback){
  const fb = (typeof fallback === 'string' && fallback.trim()) ? fallback.trim() : 'অজানা ত্রুটি হয়েছে।';
  if(!errOrObj) return fb;
  if(typeof errOrObj === 'string'){
    const t = errOrObj.trim();
    return (t && t !== '[object Object]') ? t : fb;
  }
  if(typeof errOrObj === 'object'){
    const cand = errOrObj.message || errOrObj.error || errOrObj.reason || errOrObj.statusText || '';
    if(typeof cand === 'string' && cand.trim() && cand.trim() !== '[object Object]') return cand.trim();
    if(cand && typeof cand === 'object') return extractReadableError(cand, fb);
    try{
      const keys = Object.keys(errOrObj);
      if(keys.length){
        const j = JSON.stringify(errOrObj);
        if(j && j !== '{}' && j.length < 260) return j;
      }
    }catch(_){}
  }
  return fb;
}

function logMStep(step, session, extra){
  const sid = session && session.id ? session.id : '';
  const fmt = session && session.format ? session.format : 'make';
  console.log('M_STEP_' + step, JSON.stringify({ sessionId: sid, format: fmt, ...(extra || {}) }));
}

async function sendMText(j, txt){
  if(typeof client === 'undefined' || !client || typeof client.sendMessage !== 'function') return;
  const safeText = extractReadableError(txt, 'মেসেজ পাঠানো যায়নি।');
  try{
    return await client.sendMessage(j, safeText);
  }catch(_){
    return await client.sendMessage(j, { text: safeText });
  }
}

function getMakeBaseUrl(){
  const envBase = String(process.env.MAKE_SERVER_URL || '').trim();
  const port = String(process.env.MAKE_SERVER_PORT || '').trim();
  return (envBase || (port ? 'http://localhost:' + port : 'http://localhost:3000')).replace(/\/+$/g, '');
}

function parseAddressLines(rawText){
  return parseMakeAddressPair(rawText, { preserveLines: true });
}

function getMParsedData(session){
  const afData = session && session.makeAutoFill && session.makeAutoFill.data ? session.makeAutoFill.data : null;
  const rawParsed = (afData && ((afData.result && afData.result.data) || afData.data || afData.parsedData || (afData.result && typeof afData.result === 'object' ? afData.result : null))) || null;
  const formData = (session && session.formData && typeof session.formData === 'object')
    ? session.formData
    : ((afData && afData.formData && typeof afData.formData === 'object') ? afData.formData : null);
  const parsed = (rawParsed || formData) ? Object.assign({}, formData || {}, rawParsed || {}) : null;
  if (parsed) {
    for (const key of ['person','father','mother','birthPlace','permanentAddress','presentAddress']) {
      const fromForm = formData?.[key] && typeof formData[key] === 'object' ? formData[key] : {};
      const fromParsed = rawParsed?.[key] && typeof rawParsed[key] === 'object' ? rawParsed[key] : {};
      if (Object.keys(fromForm).length || Object.keys(fromParsed).length) parsed[key] = { ...fromForm, ...fromParsed };
    }
    const pickName = (...values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '') || '';
    parsed.father = { ...(parsed.father || {}),
      nameBn: pickName(parsed.father?.nameBn, parsed.fatherBn, parsed.fatherNameBn, parsed.father_name_bn, parsed['father.nameBn'], formData?.in_fatherBn, formData?.fatherBn),
      nameEn: pickName(parsed.father?.nameEn, parsed.fatherEn, parsed.fatherNameEn, parsed.father_name_en, parsed['father.nameEn'], formData?.in_fatherEn, formData?.fatherEn)
    };
    parsed.mother = { ...(parsed.mother || {}),
      nameBn: pickName(parsed.mother?.nameBn, parsed.motherBn, parsed.motherNameBn, parsed.mother_name_bn, parsed['mother.nameBn'], formData?.in_motherBn, formData?.motherBn),
      nameEn: pickName(parsed.mother?.nameEn, parsed.motherEn, parsed.motherNameEn, parsed.mother_name_en, parsed['mother.nameEn'], formData?.in_motherEn, formData?.motherEn)
    };
  }
  return { afData, formData, parsed };
}

function getMPlaceDistricts(parsed){
  if(!parsed || typeof parsed !== 'object') return { districts: [], unmatched: false };
  const candidates = Array.isArray(parsed.addressCandidates)
    ? parsed.addressCandidates.map(candidate => candidate?.address || candidate?.place || candidate)
    : [];
  const hasDistrict = place => Boolean(place && typeof place === 'object' &&
    (place.districtBn || place.district || place.districtEn || place.pobBn || place.pobEn));
  let places = candidates.filter(hasDistrict);
  if(!places.length){
    places = [parsed.birthPlace, parsed.permanentAddress, parsed.presentAddress,
      { districtBn: parsed.pobBn || parsed.placeOfBirthBn, districtEn: parsed.pobEn || parsed.placeOfBirthEn }]
      .filter(hasDistrict);
  }
  const found = new Map();
  let unmatched = false;
  for(const place of places){
    const district = resolveMBirthDistrict(place.districtBn || place.district || place.pobBn) ||
      resolveMBirthDistrict(place.districtEn || place.pobEn);
    if(district) found.set(district.bn, district);
    else unmatched = true;
  }
  return { districts: [...found.values()], unmatched };
}

async function requestMGenderChoice(session, target){
  session.step = 'await_gender_choice_retry';
  const maleMessage = await sendMText(target, '👨 পুরুষ');
  const femaleMessage = await sendMText(target, '👩 মহিলা');
  const maleId = String(maleMessage?.key?.id || '');
  const femaleId = String(femaleMessage?.key?.id || '');
  if(!maleId || !femaleId) throw new Error('লিঙ্গ নির্বাচন message ID পাওয়া যায়নি; PDF তৈরি বন্ধ রাখা হয়েছে।');
  session.genderReactionMessageIds = { MALE: maleId, FEMALE: femaleId };
  session.step = 'await_gender_reaction';
  logMStep('GENDER_CHOICES_SENT', session, { maleMessageId: maleId, femaleMessageId: femaleId });
}

async function continueMGeneration(session, target){
  const { parsed } = getMParsedData(session);
  if(!session.manualBirthplace){
    const { districts, unmatched } = getMPlaceDistricts(parsed);
    if(unmatched || districts.length !== 1){
      session.step = 'await_birthplace';
      logMStep('BIRTHPLACE_DISTRICT_REQUIRED', session, { matchedDistrictCount: districts.length });
      await sendMText(target, 'জন্মস্থানের জেলা লিখুন (উদাহরণ: ঠাকুরগাঁও)।');
      return;
    }
    session.manualBirthplace = { bn: districts[0].bn, en: capitalizeMakeEnglishAddress(districts[0].en) };
    logMStep('BIRTHPLACE_DISTRICT_RESOLVED', session, { source: 'parsed-format' });
  }

  const person = parsed?.person || {};
  const gender = normalizeMGender(session.manualGender || person.gender || person.sex || parsed?.gender || parsed?.sex || parsed?.in_sex);
  if(!gender){
    await requestMGenderChoice(session, target);
    return;
  }
  session.manualGender = gender;
  session.step = 'generating_pdf';
  logMStep('5_FORMAT_SELECTED', session, { format: session.format || 'make' });
  await finishMGeneration(session, target);
}

async function autoFillMFormatOnServer(s){
  const base = getMakeBaseUrl();
  const raw = String((s && s.sourceFormatText) || '').trim();
  const url = base + '/api/react-format-parse';
  console.log('M_TRACE_AUTOFILL_START', JSON.stringify({ sessionId: s && s.id, url, rawLen: raw.length }));
  if(!base || !raw) return { ok: false, reason: 'missing' };
  try{
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw, source: 'whatsapp-m-quote', sessionId: s.id }),
      signal: AbortSignal.timeout(25000)
    });
    const data = await res.json().catch(() => ({}));
    const ok = Boolean(res.ok && data && data.ok !== false);
    console.log('M_TRACE_AUTOFILL_DONE', JSON.stringify({ sessionId: s && s.id, status: res.status, ok, provider: data && data.provider || null }));
    return { ok, status: res.status, data };
  }catch(err){
    console.error('M_TRACE_AUTOFILL_ERR', err && err.stack || err);
    return { ok: false, error: extractReadableError(err, 'Format parse failed') };
  }
}

async function generateMServerPdf(s){
  const base = getMakeBaseUrl();
  const manualAddress = {
    bn: String(s && s.addressBn || '').trim(),
    en: String(s && s.addressEn || '').trim()
  };
  if (!manualAddress.bn || !manualAddress.en) {
    throw new Error('PDF তৈরির আগে /m সেশনে ব্যবহারকারীর দেওয়া বাংলা ও English দুই লাইনের ঠিকানা পাওয়া যায়নি।');
  }
  const { afData, formData: formDataObj, parsed: pd } = getMParsedData(s);
  if(pd && s.manualBirthplace){
    pd.birthPlace = {
      ...(pd.birthPlace && typeof pd.birthPlace === 'object' ? pd.birthPlace : {}),
      districtBn: s.manualBirthplace.bn,
      districtEn: s.manualBirthplace.en,
      countryBn: 'বাংলাদেশ',
      countryEn: 'Bangladesh'
    };
    pd.pobBn = s.manualBirthplace.bn;
    pd.pobEn = s.manualBirthplace.en;
    pd.birthCountryBn = 'বাংলাদেশ';
    pd.birthCountryEn = 'Bangladesh';
    pd.addressCandidates = [{ label: 'জন্মস্থান', address: pd.birthPlace }];
  }
  if(pd && s.manualGender){
    pd.person = { ...(pd.person && typeof pd.person === 'object' ? pd.person : {}), gender: s.manualGender };
  }
  if(pd){
    pd.brn = s.brn;
    pd.birthRegistrationNumber = s.brn;
  }
  const hasValue = value => {
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (typeof value === 'object') return Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0;
    return true;
  };
  const sentKeys = [];
  const keyTypes = {};
  const nestedKeyTypes = {};
  if (pd && typeof pd === 'object') {
    for (const [key, value] of Object.entries(pd)) {
      keyTypes[key] = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        nestedKeyTypes[key] = Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
          childKey,
          Array.isArray(childValue) ? 'array' : childValue === null ? 'null' : typeof childValue
        ]));
        for (const [childKey, childValue] of Object.entries(value)) {
          if (hasValue(childValue)) sentKeys.push(key + '.' + childKey);
        }
      } else if (hasValue(value)) {
        sentKeys.push(key);
      }
    }
  }
  console.log('M_AUTOFILL_KEYS', JSON.stringify({ sessionId: s && s.id, hasAfData: Boolean(afData), hasFormData: Boolean(formDataObj), sentKeysCount: sentKeys.length, sentKeys, keyTypes, nestedKeyTypes }));
  let realHtml = '';
  let missingFields = [];
  let missingDetails = [];
  let buildError = '';
  if (!realHtml) {
    try {
      const hr = await fetch(base + '/api/m/build-real-html', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: s.id, brn: s.brn, dob: s.dob || '', addressBn: manualAddress.bn, addressEn: manualAddress.en, manualAddress, format: s.format || 'make', sourceFormatText: s.sourceFormatText || '', parsedData: pd, formData: formDataObj, sentKeys }),
        signal: AbortSignal.timeout(45000)
      });
      const hj = await hr.json().catch(() => null);
      const popKeys = Array.isArray(hj && hj.populatedKeys) ? hj.populatedKeys : [];
      if (hj && Array.isArray(hj.missingFields)) missingFields = hj.missingFields;
      if (hj && Array.isArray(hj.missingDetails)) missingDetails = hj.missingDetails;
      console.log('M_SYNC_COMPARE', JSON.stringify({ sessionId: s.id, sentCount: sentKeys.length, receivedCount: Array.isArray(hj && hj.receivedKeys) ? hj.receivedKeys.length : 0, fieldCount: Number(hj && hj.fieldCount) || 0, populatedFieldCount: Number(hj && hj.populatedFieldCount) || 0, populatedKeys: popKeys, manualAddressApplied: Boolean(hj && hj.manualAddressApplied), missingFields, missingDetails, htmlLength: Number(hj && hj.htmlLength) || 0 }));
      if (hr.ok && hj && hj.ok === true && hj.manualAddressApplied === true && typeof hj.html === 'string' && hj.html.trim()) realHtml = hj.html.trim();
      else buildError = String(hj && hj.error || (hj && hj.manualAddressApplied !== true
        ? 'Make Server did not confirm the user-supplied /m address was applied.'
        : 'Make Server did not return a validated preview HTML (HTTP ' + hr.status + ')'));
    } catch (he) {
      buildError = String(he && he.message || he);
      console.error('M_REAL_HTML_ERR', (he && he.stack) || he);
    }
  }
  if (!realHtml) {
    const miss = missingFields.length ? ' (Missing: ' + missingFields.join(', ') + ')' : '';
    const details = missingDetails.length ? ' Details: ' + missingDetails.map(item => item.id + ' ← ' + item.source + ' (' + item.reason + ')').join('; ') : '';
    console.error('M_REAL_HTML_REJECTED', JSON.stringify({ sessionId: s && s.id, error: buildError, missingFields, missingDetails }));
    throw new Error('আসল Certificate Preview যাচাই ব্যর্থ' + miss + details + (buildError ? ': ' + buildError : '') + '। PDF পাঠানো হবে না।');
  }
  const payload = { sessionId: s.id, brn: s.brn, addressBn: manualAddress.bn, addressEn: manualAddress.en, manualAddress, format: s.format || 'make', sourceFormatText: s.sourceFormatText || '', parsedData: pd, html: realHtml };
  logMStep('6_PDF_API_REQUESTED', s, { hasBn: true, hasEn: true, hasRealHtml: true, addressSource: 'manual-user-input', sentKeysCount: sentKeys.length });
  const endpoints = ['/api/m/generate-pdf'];
  let lastErr = null;
  for(const ep of endpoints){
    try{
      const res = await fetch(base + ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000)
      });
      if(!res.ok){
        const rawErr = await res.text().catch(() => '');
        console.error('M_PDF_API_ERR', JSON.stringify({ endpoint: ep, status: res.status, body: rawErr.slice(0, 800) }));
        lastErr = new Error('PDF failed ' + res.status + (rawErr ? ': ' + rawErr.slice(0, 200) : ''));
        continue;
      }
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await res.arrayBuffer());
      if(!buf.length){
        lastErr = new Error('Empty PDF buffer from ' + ep);
        continue;
      }
      if(ct.includes('application/json')){
        let parsedJson = null;
        try{ parsedJson = JSON.parse(buf.toString('utf8')); }catch(_){}
        const msg = extractReadableError(parsedJson, 'JSON response instead of PDF');
        lastErr = new Error(msg);
        continue;
      }
      logMStep('7_PDF_GENERATED', s, { endpoint: ep, bytes: buf.length });
      return buf;
    }catch(err){
      console.error('M_PDF_FETCH_ERR', ep, err && err.stack || err);
      lastErr = err;
    }
  }
  throw lastErr || new Error('PDF generation failed');
}

async function createMReview(session){
  const base=getMakeBaseUrl();
  const {parsed,formData}=getMParsedData(session);
  const response=await fetch(base+'/api/m-review/create',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({sessionId:session.id,brn:session.brn,addressBn:session.addressBn||'',addressEn:session.addressEn||'',format:session.format||'make',sourceFormatText:session.sourceFormatText||'',dob:session.dob||'',sentKeys:Object.keys(formData||{}),parsedData:parsed||{},formData:formData||{}}),
    signal:AbortSignal.timeout(12000)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok||!data.token)throw new Error(data.error||'Make Server Review token তৈরি হয়নি');
  // /m Review uses the permanent Tailscale Funnel URL directly; no process-env dependency.
  const publicOrigin='https://desktop-18jqpvf.tail3c7dea.ts.net:10000';
  return {ok:true,token:data.token,expiresAt:data.expiresAt,url:publicOrigin+'/m/review/'+data.token};
}

async function finishMGeneration(session, target){
  // Capture the verified WhatsApp phone at /m command entry. The delivery JID
  // may be a WhatsApp LID, which is not itself a phone number and can change.
  const billingMessage={
    from:String(session?.whatsappPhone||target||session?.key||''),
    fromMe:session?.ownerTrustedAtStart===true,
    raw:{key:{fromMe:session?.ownerTrustedAtStart===true}}
  };
  const jobId='m_pdf:'+String(session?.brn||'')+':'+String(session?.createdAt||Date.now());
  let reservation=null;
  try{
    reservation=await reserveCentralJob(billingMessage,Number(config.MAKE_WALLET_COST??4),'m_pdf',jobId);
    const pdf = await generateMServerPdf(session);
    session.step = 'completed';
    logMStep('4_SESSION_UPDATED', session, { step: session.step });
    const fn = 'BRN_' + session.brn + '_' + (session.format || 'make') + '.pdf';
    let sent = false;
    let sendRes = null;
    if(typeof client !== 'undefined' && client && typeof client.sendMessage === 'function'){
      try{
        sendRes = await client.sendMessage(target, { document: pdf, mimetype: 'application/pdf', fileName: fn, caption: 'PDF ready: ' + fn });
        sent = true;
      }catch(docErr){
        console.error('M_PDF_DOC_SEND_ERR', docErr && docErr.stack || docErr);
        sendRes = await client.sendMessage(target, { mimetype: 'application/pdf', data: pdf.toString('base64'), filename: fn });
        sent = true;
      }
    }
    if(sent){
      const outMsgId = String((sendRes && (sendRes.key?.id || sendRes.id?._serialized || sendRes.id?.id)) || '');
      logMStep('8_WHATSAPP_PDF_SENT', session, { fileName: fn, bytes: pdf.length, messageId: outMsgId, resType: typeof sendRes });
      await settleCentralJob(reservation,true,jobId);
      try{
        const review=await createMReview(session);
        await sendMText(target,'✏️ সংশোধন / পুনরায় PDF প্রিন্ট (২৪ ঘণ্টা): '+review.url);
        logMStep('M_REVIEW_LINK_CREATED_AFTER_PDF',session,{expiresAt:review.expiresAt,shortCode:review.token});
      }catch(reviewError){
        console.error('M_REVIEW_AFTER_PDF_ERR',reviewError&&reviewError.stack||reviewError);
        await sendMText(target,'PDF তৈরি হয়েছে, তবে Review Link তৈরি হয়নি: '+extractReadableError(reviewError,'Tunnel/Server unavailable'));
      }
    } else {
      throw new Error('WhatsApp PDF delivery was not confirmed; Wallet charge released.');
    }
  }catch(err){
    if(reservation?.reservationKey){
      try{await settleCentralJob(reservation,false,jobId);}catch(releaseError){console.error('[M CENTRAL WALLET RELEASE FAILED]',releaseError.message);}
    }
    console.error('M_TRACE_PDF_ERR', err && err.stack || err);
    const reason = extractReadableError(err, 'PDF তৈরি করতে সমস্যা হয়েছে।');
    const officeNeedsCorrection = /BRN office could not be confirmed|BRN office\/Geo match|BRN_OFFICE_REVIEW_REQUIRED/i.test(String(reason));
    if (!officeNeedsCorrection) {
      await sendMText(target, 'PDF তৈরি করতে সমস্যা হয়েছে: ' + reason);
    }
    if(/^\d{17}$/.test(String(session.brn||''))){
      try{
        const review=await createMReview(session);
        if (officeNeedsCorrection) {
          await sendMText(target,'⚠️ BRN থেকে Registrar Office নিশ্চিত করা যায়নি। PDF এখনো তৈরি/পাঠানো হয়নি এবং কোনো চার্জ কাটা হয়নি। নিচের সংশোধন লিংক খুলে Registration Office, Upazila/City Corporation ও District যাচাই করে পূরণ করুন। তারপর Preview PDF → Print A4 / PDF Download করুন। লিংক ২৪ ঘণ্টা সক্রিয় থাকবে: '+review.url);
          logMStep('M_REVIEW_OFFICE_CORRECTION_REQUIRED',session,{expiresAt:review.expiresAt,shortCode:review.token});
        } else {
          await sendMText(target,'✏️ তথ্য সম্পাদনা করে PDF তৈরি করুন (লিংক ২৪ ঘণ্টা সক্রিয়): '+review.url);
          logMStep('M_REVIEW_FALLBACK_CREATED',session,{expiresAt:review.expiresAt});
        }
      }catch(reviewError){
        console.error('M_REVIEW_FALLBACK_ERR',reviewError&&reviewError.stack||reviewError);
        await sendMText(target,'Review Link তৈরি করা যায়নি: '+extractReadableError(reviewError,'Tunnel/Server unavailable'));
      }
    }
  }finally{
    for(const [key, value] of mSessions) if(value === session) mSessions.delete(key);
  }
}

async function handleMGenderReaction(message){
  const target = String(message?.reactionTargetId || '').trim();
  const reaction = String(message?.reaction || '').trim();
  if(!target || !reaction) return false;
  const chatJid = mSessionKey(message);
  const rawJid = String((message && (message.from || (message.key && message.key.remoteJid))) || '').trim();
  const session = mSessions.get(chatJid) || mSessions.get(rawJid);
  if(!session || session.step !== 'await_gender_reaction') return false;
  const ids = session.genderReactionMessageIds || {};
  const gender = selectMGenderByReaction(target, reaction, ids);
  if(!gender) return false;
  session.manualGender = gender;
  delete session.genderReactionMessageIds;
  session.step = 'generating_pdf';
  logMStep('GENDER_SELECTED', session, { gender });
  const destination = session.chatJid || rawJid || chatJid;
  await sendMText(destination, `✅ লিঙ্গ নির্বাচন হয়েছে: ${gender === 'MALE' ? 'পুরুষ' : 'মহিলা'}`);
  await finishMGeneration(session, destination);
  return true;
}

async function handleMCommand(m){
  const rawJid = String((m && (m.from || (m.key && m.key.remoteJid))) || '').trim();
  const chatJid = mSessionKey(m);
  if(!chatJid) return false;
  const rawText = String((m && (m.body || (m.message && (m.message.conversation || (m.message.extendedTextMessage && m.message.extendedTextMessage.text))))) || '').trim();
  const ex = mSessions.get(chatJid) || mSessions.get(rawJid) || null;

  if(/^\/m(?:\s|$)/i.test(rawText)){
    const senderIdentity=await unifiedPlatformBridge.resolveMessageIdentity(m,client).catch(error=>{console.warn('[M WALLET IDENTITY CAPTURE]',error?.message||error);return null;});
    const senderPhone=senderIdentity?.phone||centralPhoneFromJid(rawJid||chatJid);
    await sendMText(rawJid || chatJid, '⏳ /m কমান্ড পেয়েছি। ফরম্যাট/ইনপুট যাচাই করছি...');
    const q = extractMQuotedText(m) || rawText.replace(/^\/m\s*/i, '').trim();
    const s = {
      id: 'm_' + Date.now().toString(36),
      chatJid: rawJid || chatJid,
      whatsappPhone: senderPhone || '',
      // Preserve the trusted transport-origin flag for deferred /m billing.
      // The live socket owner check is repeated when the PDF job is executed.
      ownerTrustedAtStart: await isTrustedBotOwnAccountMessage(m),
      step: q ? 'await_brn' : 'await_format',
      sourceFormatText: q,
      makeAutoFill: null,
      brn: '',
      addressBn: '',
      addressEn: '',
      format: 'make'
    };
    mSessions.set(chatJid, s);
    if(rawJid) mSessions.set(rawJid, s);
    if(q){
      s.makeAutoFill = await autoFillMFormatOnServer(s);
      await sendMText(rawJid || chatJid, 'ফরম্যাট ফিল হয়েছে। ১৭ ডিজিটের BRN দিন।');
    }else{
      await sendMText(rawJid || chatJid, 'ফরম্যাট টেক্সট পাঠান বা আগের মেসেজের ওপর রিপ্লাই করে /m দিন।');
    }
    return true;
  }

  if(!ex) return false;

  if(ex.step === 'await_format'){
    ex.sourceFormatText = rawText;
    ex.makeAutoFill = await autoFillMFormatOnServer(ex);
    ex.step = 'await_brn';
    await sendMText(rawJid || chatJid, 'ফরম্যাট ফিল হয়েছে। ১৭ ডিজিটের BRN দিন।');
    return true;
  }

  if(ex.step === 'await_brn'){
    let nb;
    try{
      nb = extractMBrn(rawText);
    }catch(error){
      logMStep('1_BRN_REJECTED', ex, { reason: error.message });
      await sendMText(rawJid || chatJid, error.message);
      return true;
    }
    logMStep('1_BRN_RECEIVED', ex, { valid: true, digits: nb.length });
    ex.brn = nb;
    if(ex.makeAutoFill && ex.makeAutoFill.data && ex.makeAutoFill.data.result && typeof ex.makeAutoFill.data.result.data === 'object'){
      ex.makeAutoFill.data.result.data.brn = nb;
      ex.makeAutoFill.data.result.data.birthRegistrationNumber = nb;
    }
    ex.brnOfficeLookup = null;
    try {
      const officeRes = await fetch(getMakeBaseUrl() + '/api/m/brn-office-lookup', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({brn:nb}), signal:AbortSignal.timeout(8000) });
      const officeData = await officeRes.json().catch(() => ({}));
      if (officeRes.ok && officeData?.ok === true) {
        ex.brnOfficeLookup = officeData;
        const officeFields = { registrationOffice:officeData.registrarOffice || '', registrarOffice:officeData.registrarOffice || '', district:officeData.district || '', cityCorporation:officeData.cityCorporation || '', upazila:officeData.upazila || '', union:officeData.union || '', wardNumber:officeData.wardNumber ?? '', zone:officeData.geoMatch?.zone || '', localAreaLabel:officeData.localAreaLabel || '', officeImage:officeData.image || '', officeImagePath:officeData.imagePath || '', upazilaPouroshavaUnion:officeData.localAreaLabel || '' };
        ex.formData = Object.assign({}, ex.formData || {}, officeFields);
        const af = ex.makeAutoFill?.data;
        if (af && typeof af === 'object') {
          af.formData = Object.assign({}, af.formData || {}, officeFields);
          if (af.result?.data && typeof af.result.data === 'object') Object.assign(af.result.data, officeFields, {brn:nb,birthRegistrationNumber:nb});
          else if (af.data && typeof af.data === 'object') Object.assign(af.data, officeFields, {brn:nb,birthRegistrationNumber:nb});
        }
        logMStep('BRN_OFFICE_LOOKUP_OK', ex, {office:officeFields.registrationOffice,district:officeFields.district,area:officeFields.localAreaLabel,ward:officeFields.wardNumber,zone:officeFields.zone,imageMatched:Boolean(officeFields.officeImage)});
      } else logMStep('BRN_OFFICE_LOOKUP_UNRESOLVED', ex, {status:officeRes.status,error:officeData?.error || 'No confirmed mapping'});
    } catch (officeError) { logMStep('BRN_OFFICE_LOOKUP_FAILED', ex, {error:String(officeError?.message || officeError).slice(0,240)}); }
    await fetch(getMakeBaseUrl() + '/api/m/session-brn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: ex.id, brn: nb, chatJid: rawJid || chatJid }),
      signal: AbortSignal.timeout(8000)
    }).catch(() => {});
    ex.step = 'await_address';
    logMStep('4_SESSION_UPDATED', ex, { step: ex.step });
    await sendMText(rawJid || chatJid, 'BRN সঠিক ঘরে ফিল হয়েছে (' + nb + ')। এখন বাংলা ও ইংরেজিতে দুই লাইনে ঠিকানা দিন।');
    return true;
  }

  if(ex.step === 'await_address'){
    logMStep('2_ADDRESS_RECEIVED', ex, { lineCount: rawText.split(/\n?|\n|\u2028|\u2029/).filter(x => x.trim()).length });
    const parsedAddr = parseAddressLines(rawText);
    if(!parsedAddr.ok){
      logMStep('3_ADDRESS_PARSE_REJECTED', ex, { problems: parsedAddr.problems });
      await sendMText(rawJid || chatJid, 'ঠিকানাটি /make-এর মতো বাংলা ও English-এ আলাদা করা যায়নি:\n' + parsedAddr.problems.map(problem => '• ' + problem).join('\n') + '\n\nবাংলা ঠিকানা ও English ঠিকানা আলাদা লাইনে দিন।');
      return true;
    }
    ex.addressBn = parsedAddr.addressBn;
    ex.addressEn = capitalizeMakeEnglishAddress(parsedAddr.addressEn);
    logMStep('3_ADDRESS_PARSED', ex, {
      hasBn: true,
      hasEn: true,
      bnLength: ex.addressBn.length,
      enLength: ex.addressEn.length,
      bnLineCount: ex.addressBn.split('\n').length,
      enLineCount: ex.addressEn.split('\n').length,
      source: 'manual-user-input'
    });
    if(!ex.format) ex.format = 'make';
    try{
      await continueMGeneration(ex, rawJid || chatJid);
    }catch(err){
      console.error('M_TRACE_PREFLIGHT_ERR', err && err.stack || err);
      await sendMText(rawJid || chatJid, 'PDF প্রস্তুতির ধাপ ব্যর্থ: ' + extractReadableError(err, 'তথ্য যাচাই করা যায়নি।'));
    }
    return true;
  }

  if(ex.step === 'await_birthplace'){
    const district = resolveMBirthDistrict(rawText);
    if(!district){
      await sendMText(rawJid || chatJid, 'জেলাটি তালিকায় পাওয়া যায়নি। সঠিক জেলা নাম বাংলায় বা English-এ লিখুন (উদাহরণ: ঠাকুরগাঁও / Thakurgaon)।');
      return true;
    }
    ex.manualBirthplace = { bn: district.bn, en: capitalizeMakeEnglishAddress(district.en) };
    logMStep('BIRTHPLACE_DISTRICT_RECEIVED', ex, { resolved: true });
    try{
      await continueMGeneration(ex, rawJid || chatJid);
    }catch(err){
      console.error('M_TRACE_PREFLIGHT_ERR', err && err.stack || err);
      await sendMText(rawJid || chatJid, 'PDF প্রস্তুতির ধাপ ব্যর্থ: ' + extractReadableError(err, 'তথ্য যাচাই করা যায়নি।'));
    }
    return true;
  }

  if(ex.step === 'await_gender_choice_retry'){
    try{
      await requestMGenderChoice(ex, rawJid || chatJid);
    }catch(err){
      console.error('M_GENDER_CHOICES_ERR', err && err.stack || err);
      await sendMText(rawJid || chatJid, 'লিঙ্গের নির্বাচন মেনু পাঠানো যায়নি। আবার মেসেজ দিন; PDF পাঠানো হবে না।');
    }
    return true;
  }

  return false;
}

async function isTrustedBotOwnAccountMessage(message) {
    // Baileys wrappers may keep the authenticated fromMe flag on the raw key
    // instead of copying it to the normalized message. Accept only these
    // transport-owned flags, and still require the live socket owner check.
    const fromMe = message?.fromMe === true || message?.key?.fromMe === true || message?.raw?.key?.fromMe === true;
    return fromMe && !message?.botGenerated && await isAuthenticatedBotOwnerSocket(message);
}

async function ensurePlatformAccountForCommand(message) {
    const command = cleanText(message?.body || '');
    if (!/^\/(?:m|make|7|8|9|10)(?:\s|$)/iu.test(command) || process.env.UNIFIED_PLATFORM_ENFORCE !== '1') return true;
    if (await isTrustedBotOwnAccountMessage(message)) { console.log("[UNIFIED PLATFORM] Own bot account: registration/active/OTP precheck bypassed"); return true; }
    try {
        const identity = message?.unifiedPlatformIdentity || await unifiedPlatformBridge.resolveMessageIdentity(message, client);
        const base = String(process.env.UNIFIED_PLATFORM_PUBLIC_URL || 'https://desktop-18jqpvf.tail3c7dea.ts.net/platform/').trim();
        const registrationUrl = new URL(base);
        registrationUrl.searchParams.set('mode', 'register');
        const link = registrationUrl.toString();
        if (!identity?.phone) {
            await client.sendMessage(String(message?.from || '').trim(), '?? WhatsApp ????? ?????? ??? ?????? ????????? ????? ???? ?????? ??? ???? Admin-?? ??????\n????????????: ' + link);
            return false;
        }
        message.unifiedPlatformIdentity = identity;
        const chatJid = String(message?.from || message?.key?.remoteJid || '').trim();
        if (chatJid) platformIdentityByChat.set(chatJid, identity);
        const rawJid = String(message?.raw?.key?.remoteJid || '').trim();
        if (rawJid) platformIdentityByChat.set(rawJid, identity);
        const senderJid = String(message?.raw?.key?.participantPn || message?.raw?.key?.participantAlt || message?.raw?.key?.participant || '').trim();
        if (senderJid) platformIdentityByChat.set(senderJid, identity);
        if (!identity.registered || identity.user?.status !== 'active') {
            const digits = identity.phone.replace(/\D/g, '');
            const privateJid = digits ? digits + '@s.whatsapp.net' : '';
            const recipient = privateJid || String(message?.from || '').trim();
            await client.sendMessage(recipient, '?? Unified Platform-? ????? ??????? ???????????/Active ??? /m ?? /7 ????????? ??? ???????????? ? OTP verification ??????? ?????\n?? Register: ' + link);
            return false;
        }
        return true;
    } catch (error) {
        console.warn('[UNIFIED PLATFORM] User lookup failed:', error?.message || error);
        const base = String(process.env.UNIFIED_PLATFORM_PUBLIC_URL || 'https://desktop-18jqpvf.tail3c7dea.ts.net/platform/').trim();
        const link = new URL(base); link.searchParams.set('mode', 'register');
        await client.sendMessage(String(message?.from || '').trim(), '?? Account ????? ??? ?????? ??? ???????? ?? ???? ?????? ?????\n????????????: ' + link.toString());
        return false;
    }
}

async function routeIncomingEvent(message, source) {
    try {
        if (!message) return;
        reloadRuntimeConfigIfChanged(); // New Office/group rules apply before the group gate.
        await officeIdentity.discoverCustomerGroup(config,client,message);
        if (/^\/(?:m|make|7|8|9|10)(?:\s|$)/iu.test(cleanText(message.body || '')) && process.env.UNIFIED_PLATFORM_ENFORCE === '1' && !(await isTrustedBotOwnAccountMessage(message))) {
            const identity = await unifiedPlatformBridge.resolveMessageIdentity(message, client).catch(() => null);
            if (!identity?.registered || !identity?.userId || identity.user?.status !== 'active') {
                const base = String(process.env.UNIFIED_PLATFORM_PUBLIC_URL || 'https://desktop-18jqpvf.tail3c7dea.ts.net/platform/').trim();
                const register = new URL(base); register.searchParams.set('mode','register');
                const recipient = identity?.phone ? identity.phone.replace(/\D/g,'')+'@s.whatsapp.net' : String(message.from || '');
                if (recipient) await client.sendMessage(recipient, '?? ?? WhatsApp ??????? Verified Platform Account ????? ?????? ??? OTP ???? Register ????: '+register.toString());
                return;
            }
            message.unifiedPlatformIdentity = identity;
            const chat = String(message.from || message.key?.remoteJid || '').trim();
            if (chat) platformIdentityByChat.set(chat, identity);
            const rawJid = String(message.raw?.key?.remoteJid || '').trim();
            if (rawJid) platformIdentityByChat.set(rawJid, identity);
            const participant = String(message.raw?.key?.participant || message.raw?.key?.participantPn || message.raw?.key?.participantAlt || '').trim();
            if (participant) platformIdentityByChat.set(participant, identity);
        }
        // Ignore only messages emitted by this bot process. Owner-typed fromMe
        // messages are valid input and must follow the same command flow.
        if (isBotSelfMessage(message) || isRecentMakeBotReply(message)) {
            console.log(`⏭️ BOT GENERATED MESSAGE IGNORED → ${message.from || ''}`);
            return;
        }
        if (await handleMGenderReaction(message)) return;
        if (await handleMakeAddressReaction(message)) return;
        if (await handleMakeOriginalReaction(message)) return;
        if (await handleManualOfficeDobReply(message)) return;

        // Owner/self messages: only an explicit slash command or the required
        // follow-up of an already-started /make session is valid here. V153
        // command sessions are claimed before this router by shouldOwnRawMessage().
        // Allow owner-typed application/DOB or Format in a customer chat/configured
        // source group, but never bot-generated output or direct self delivery.
        if (message.fromMe) {
            const selfText = cleanText(message.body || '');
            const selfMakeActive = makeSessions.has(makeKey(message));
            const selfNoticeActive = hasActiveNoticeDraft(message, true);
            const mChatKey=mSessionKey(message); const mRawKey=String((message&&(message.from||(message.key&&message.key.remoteJid)))||'').trim(); const selfMActive=Boolean(mSessions&&(mSessions.has(mChatKey)||mSessions.has(mRawKey))); if (!/^\s*\//u.test(selfText) && !selfMakeActive && !selfNoticeActive && !selfMActive && !ownerMappingInputAllowed(message)) {
                console.log(`⏭️ SELF NON-COMMAND IGNORED → ${message.from || ''}`);
                return;
            }
        }

        // /make is a personal/customer workflow and must work even when the
        // sender is not in a configured work group. Deduplicate BEFORE awaiting
        // the async handler because both message_create and message can deliver
        // the same WhatsApp message.
        if (await handleMCommand(message)) return;
        const makeText = cleanText(message.body || '');
        const makeKeyValue = makeKey(message);
        const hasActiveMakeSession = makeSessions.has(makeKeyValue);
        const isMakeCommand = /^(?:(?:\/m|\/make|\/mak|\/\u09ae\u09c7\u0987\u0995)(?:\s+original)?|\/verified)\s*$/iu.test(makeText);
        if ((isMakeCommand || hasActiveMakeSession) && isDuplicateMakeMessage(message)) {
            console.log(`↩️ Duplicate Make message ignored (${source})`);
            return;
        }

        // One WhatsApp message can arrive through more than one transport event.
        // Deduplicate BEFORE any command/AI/application persistence so one message
        // cannot consume Gemini twice or save the same Office mapping repeatedly.
        ensureSerializedMessageId(message);
        const key = incomingMessageKey(message);
        if (handledIncomingMessageIds.has(key)) {
            console.log(`↩️ Duplicate incoming message ignored (${source}) → ${key}`);
            return;
        }
        handledIncomingMessageIds.add(key);
        if (handledIncomingMessageIds.size > 5000) {
            const first = handledIncomingMessageIds.values().next().value;
            if (first) handledIncomingMessageIds.delete(first);
        }

        if (await handleMakeCommand(message)) return;
        // Hard gate for ordinary/unconfigured groups.
        if (!isConfiguredGroupMessage(message)) return;
        await handleIncomingMessage(message);
    } catch (e) {
        console.log(`❌ Incoming event bridge error (${source}):`, e?.message || e);
    }
}

// ============================================================
// START
// ============================================================

console.log('\n==========================================');
console.log('🚀 Starting NORMAL WhatsApp Forward Bot');
console.log('[V334 ROUTING] verified two-member Customer groups + separate Office personal chats');
console.log('==========================================\n');

if (process.env.BOT_TEST_MODE !== '1') client.start().catch(error => {
    console.log('❌ Baileys initialize error:', error.message);
});

// Testable parser exports. Normal runtime behavior is unchanged because the
// bot still initializes the WhatsApp client above; these exports are used only
// by local regression/variant tests.
module.exports = {
    extractApplicationNumber,
    extractBirthDate,
    extractName,
    findOffice,
    isBirthRegistrationFormat,
    documentTypeAllowed,
    normalizeDigits,
    sendMatchedOfficeCertificate,
    handleOfficeImageMatch,
    extractOfficeApplicationNumber,
    findOfficeMatchRecordByApplicationNumber,
    officeIdentityMatchesRecord,
    autoOfficeRoutingForSource,
    isAutoOfficeRoutingSource,
    configuredGroupIds,
    isConfiguredGroupMessage,
    autoOfficeForSource,
    applicationOfficeForMessage,
    officeRoutingText,
    missingApplicationFields
};
