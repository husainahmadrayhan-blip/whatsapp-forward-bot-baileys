const { Client, LocalAuth, Message, MessageMedia } = require('whatsapp-web.js');
// User-requested office ID mapping
const USER_OFFICE_ID_MAPPING = {
  "94296443215928@lid": "অঞ্চল-০৯ / Zon-09",
    "8801939527842@lid": "অঞ্চল-০৯ / Zon-09",
    "8801939527842@c.us": "অঞ্চল-০৯ / Zon-09"
};

const qrcode = require('qrcode-terminal');
const config = require('./config');
const runtimeConfig = require('./runtime_config');
const officeMatcher = require('./office_matcher');
const messageClassifier = require('./message_classifier');
const textToJson = require('./text_to_json');
const { OrderSystem } = require('./order_system');
const { SixDigitCodeMonitor } = require('./six_digit_code_monitor');
const { IdentityCounts } = require('./identity_counts');
const caseStore = require('./case_store');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ============================================================
// CLIENT
// ============================================================

const client = new Client({
    authStrategy: new LocalAuth({
        clientId: 'normal-whatsapp-bot-v3'
    }),
    puppeteer: {
        headless: false,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox'
        ]
    }
});

// Dashboard/runtime configuration is shared with the running bot.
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
const officeMatchApplications = new Map();
const jsonAddressSelections = new Map();
const orderSystem = new OrderSystem(config, client);
const sixDigitCodeMonitor = new SixDigitCodeMonitor(config, client);
const identityCounts = new IdentityCounts(config.IDENTITY_COUNT_DB_FILE || 'identity_counts.json');
const { startAdminServer } = require('./admin_server');
startAdminServer(config, { orderSystem, identityCounts });


// ============================================================
// WA WEB LID ID RUNTIME COMPATIBILITY
// ============================================================
// WA Web 2.3000.x currently exposes MessageId._serialized as $1.
// whatsapp-web.js 1.34.6 reads _serialized internally, including in
// Message.downloadMedia(). Normalize the ID at the Message._patch boundary.
function normalizeWwebMessageId(id) {
    if (!id || typeof id !== 'object' || id._serialized) return id;
    const serialized =
        id.$1 ||
        id.serialized ||
        id.serializedId ||
        (id.fromMe !== undefined && id.remote && id.id
            ? `${Boolean(id.fromMe)}_${id.remote}_${id.id}`
            : null);
    if (!serialized) return id;
    try {
        Object.defineProperty(id, '_serialized', {
            value: String(serialized), configurable: true, enumerable: false, writable: true
        });
    } catch (_) {
        try { id._serialized = String(serialized); } catch (_) {}
    }
    return id;
}

if (Message?.prototype && typeof Message.prototype._patch === 'function' && !Message.prototype.__lidRuntimePatched) {
    const originalMessagePatch = Message.prototype._patch;
    Message.prototype._patch = function(data) {
        if (data?.id) normalizeWwebMessageId(data.id);
        const result = originalMessagePatch.call(this, data);
        normalizeWwebMessageId(this.id);
        return result;
    };
    Object.defineProperty(Message.prototype, '__lidRuntimePatched', { value: true });
}

function ensureSerializedMessageId(message) {
    try { return normalizeWwebMessageId(message?.id)?._serialized || null; }
    catch (_) { return null; }
}

// ============================================================
// HELPERS
// ============================================================


function documentTypeAllowed(message) {
    const type = String(message?.type || '').toLowerCase();
    const mime = String(message?.mimetype || '').toLowerCase();

    if (type === 'image' || mime.startsWith('image/')) return true;

    if (type === 'document') {
        return !mime || mime === 'application/pdf' || mime.endsWith('/pdf');
    }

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
    return `${app.customerId || app.sender || ''}::${app.groupId || app.source || ''}::${app.applicationNumber || ''}`;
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
            app.target = parsed.number;
            app.officeId = parsed.id;
        }
    }
    if ((!app.target || !app.officeId || !app.officeName) && message) {
        const explicit = findOffice(String(message.body || ''), { allowShort: true });
        if (explicit) {
            app.officeName = explicit.name;
            app.target = explicit.number;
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
            processing: false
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
        console.log(`⌛ PRE-APPLICATION DOCUMENT HOLD EXPIRED → ${key}`);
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
        console.log(`🗑️ PRE-APPLICATION DOCUMENTS DISCARDED (${reason}) → ${key}`);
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
    const existingIds = new Set(
        batch.items
            .map(item => item?.identity)
            .filter(Boolean)
            .map(String)
    );

    let attached = 0;
    const rejected = [];

    for (const item of items) {
        if (!item?.message) continue;
        if (batch.items.length >= (config.MAX_DOCUMENTS || 6)) break;

        // A document that arrived BEFORE the Application Number is not trusted
        // merely because it came from the same chat. Read the document and
        // verify its DOB against the later Application DOB first.
        let accepted = false;
        let documentDob = null;
        try {
            const media = await downloadMediaWithRetry(item.message);
            const info = await officeMatcher.analyzeMedia(media, config);
            documentDob = officeMatcher.normalizeBirthDate(info.birthDate);

            const applicationDobs = officeMatcher.normalizeBirthDateVariants
                ? officeMatcher.normalizeBirthDateVariants(app.birthDate)
                : [officeMatcher.normalizeBirthDate(app.birthDate)].filter(Boolean);
            if (applicationDobs.length && documentDob && applicationDobs.includes(documentDob)) {
                accepted = true;
            } else if (!applicationDobs.length && documentDob) {
                // If the Application did not contain a DOB, safely enrich it
                // from the document instead of guessing between applications.
                app.birthDate = `${documentDob.slice(8, 10)}/${documentDob.slice(5, 7)}/${documentDob.slice(0, 4)}`;
                accepted = true;
            }
        } catch (e) {
            console.log(`⚠️ PRE-APPLICATION DOCUMENT OCR FAILED → ${app.applicationNumber}: ${e.message}`);
        }

        if (!accepted) {
            rejected.push({ item, documentDob });
            console.log(
                `⛔ PRE-APPLICATION DOCUMENT DOB MISMATCH → ${app.applicationNumber} → ` +
                `app=${officeMatcher.normalizeBirthDate(app.birthDate) || 'missing'} → ` +
                `doc=${documentDob || 'missing'}`
            );
            continue;
        }

        const identity = item.identity ? String(item.identity) : documentIdentity(item.message);
        if (identity && existingIds.has(identity)) continue;

        batch.items.push({
            message: item.message,
            identity,
            mediaKey: item.mediaKey || null,
            queuedAt: item.queuedAt || Date.now()
        });

        if (identity) existingIds.add(identity);
        attached++;
    }

    if (rejected.length) {
        // Do not silently re-use an already rejected document for another
        // Application. It stays out of the application batch.
        console.log(`🛡️ PRE-APPLICATION DOCUMENTS NOT ATTACHED → ${rejected.length}`);
    }

    if (attached) {
        console.log(
            `🔗 PRE-APPLICATION DOCUMENTS DOB-VERIFIED → ` +
            `${app.applicationNumber} → ${attached}/${config.MAX_DOCUMENTS || 6}`
        );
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
    return true;
}

async function processApplicationBatch(app) {
    const batch = applicationDocumentBatches.get(applicationBatchKey(app));
    if (!batch || batch.processing || !batch.items.length) return;

    // HARD INVARIANT: never send a document to Office unless the Application
    // Number has been successfully accepted and the Application is complete.
    if (!isApplicationAcceptedForDocuments(app)) {
        console.log(
            `⛔ DOCUMENT BLOCKED → APPLICATION NOT ACCEPTED → ${app?.applicationNumber || 'NONE'}`
        );
        return;
    }

    batch.processing = true;
    try {
        // Application completion alone NEVER sends to Office and NEVER consumes
        // a serial. The first valid Document triggers the Office submission.
        while (batch.items.length && Number(app.documentCount || 0) < (config.MAX_DOCUMENTS || 6)) {
            if (!app.officeSerial) {
                app.officeSerial = nextOfficeSerial(app.target);
                app.officeSerialReservedAt = Date.now();
                console.log(`🔢 OFFICE SERIAL RESERVED → ${app.officeName} → ${String(app.officeSerial).padStart(2, '0')} → ${app.applicationNumber}`);
                saveCanonicalApplication(batch.items[0]?.message || null, app);
            }
            if (!app.officeApplicationSent) {
                const headerSent = await sendApplicationToOffice(app);
                if (!headerSent) {
                    console.log(`⛔ DOCUMENT BLOCKED → OFFICE APPLICATION HEADER FAILED → ${app.applicationNumber}`);
                    break;
                }
                saveCanonicalApplication(batch.items[0]?.message || null, app);
            }
            const item = batch.items[0];
            if (!item?.message) {
                batch.items.shift();
                continue;
            }

            // Message IDs stop duplicate event delivery.  A customer can also
            // send the same file again as a new WhatsApp message, so compare
            // the actual media bytes before sending anything to an office.
            let media;
            let mediaHash;
            try {
                media = await downloadMediaWithRetry(item.message);
                mediaHash = crypto.createHash('sha256')
                    .update(Buffer.from(media.data, 'base64'))
                    .digest('hex');
            } catch (error) {
                console.log(`❌ DOCUMENT HASH/DOWNLOAD FAILED → ${app.applicationNumber}: ${error.message}`);
                break;
            }
            app.forwardedDocumentHashes = Array.isArray(app.forwardedDocumentHashes)
                ? app.forwardedDocumentHashes : [];
            if (app.forwardedDocumentHashes.includes(mediaHash)) {
                batch.items.shift();
                console.log(`⏭️ DUPLICATE DOCUMENT CONTENT IGNORED → ${app.applicationNumber}`);
                continue;
            }

            // Exact marker before every actual Office file.
            const documentNo = Number(app.documentCount || 0) + 1;
            const fileHeaderSent = await sendOfficeFileHeader(app, documentNo);
            if (!fileHeaderSent) {
                console.log(`❌ DOCUMENT ${documentNo} BLOCKED → OFFICE FILE MARKER FAILED → ${app.applicationNumber}`);
                break;
            }

            const forwarded = await forwardMedia(
                item.message,
                app.target,
                app.officeSerial,
                documentNo,
                app
            );

            if (!forwarded) {
                console.log(`❌ DOCUMENT ${documentNo} NOT FORWARDED → ${app.applicationNumber}`);
                break;
            }

            batch.items.shift();
            app.documentCount = documentNo;
            app.forwardedDocumentHashes.push(mediaHash);
            // Every accepted document is counted independently by source identity.
            countMessageIdentity(item.message, isGroupMessage(item.message) ? 'GROUP' : 'PERSONAL', app.applicationNumber);
            identityCounts.increment('OFFICE', app.officeId || app.target, app.applicationNumber);
            // Case Management is authoritative for the Office dashboard; this
            // does not alter or delete the original WhatsApp message.
            try {
                caseStore.attachCustomerDocument(app, media, documentNo);
            } catch (caseError) {
                console.log(`⚠️ Case document attach failed → ${app.applicationNumber}: ${caseError.message}`);
            }
            app.status = documentNo >= (config.MAX_DOCUMENTS || 6)
                ? 'document_limit_reached'
                : 'submitted';
            app.updatedAt = Date.now();
            saveCanonicalApplication(item.message, app);

            await logDocumentToBotWhatsApp(item.message, app, app.officeSerial, documentNo);
            await sendDocumentProgress(item.message, app, documentNo);

            console.log(
                `✅ DOCUMENT ${documentNo}/6 ACCEPTED → ${app.applicationNumber} → OFFICE SERIAL ${String(app.officeSerial).padStart(2, '0')}`
            );
        }
    } finally {
        batch.processing = false;
        if (Number(app.documentCount || 0) >= (config.MAX_DOCUMENTS || 6)) {
            batch.completed = true;
        }
        if (!batch.items.length) {
            applicationDocumentBatches.delete(applicationBatchKey(app));
        }
    }
}


// ============================================================
// BDRIS /make BOT FLOW
// ============================================================
// The bot talks to the existing BDRIS AutoFill server. It does NOT open
// eVerify itself. The server owns the eVerify session and CAPTCHA flow.
const BDRIS_AUTOFILL_URL = String(process.env.BDRIS_AUTOFILL_URL || 'http://localhost:3000').replace(/\/$/, '');
const makeSessions = new Map();

function makeKey(message) {
    return String(
        message?.from ||
        message?.author ||
        message?.senderId ||
        message?.customerId ||
        ''
    ).trim();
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
    const v = normalizeDigits(String(value || '').trim()).replace(/[.]/g, '/');
    let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return '';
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

async function makeApi(pathname, body) {
    const r = await fetch(`${BDRIS_AUTOFILL_URL}${pathname}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.ok) throw new Error(data?.error || `BDRIS server HTTP ${r.status}`);
    return data;
}

async function makeGet(pathname) {
    const r = await fetch(`${BDRIS_AUTOFILL_URL}${pathname}`, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(20000)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.ok) throw new Error(data?.error || `BDRIS server HTTP ${r.status}`);
    return data;
}

function makeZoneNumber(text) {
    const raw = normalizeDigits(String(text || '').toLowerCase());
    const m = raw.match(/(?:zone|zon|জোন)\s*[-–—]?\s*0?(\d{1,2})/i);
    return m ? String(Number(m[1])).padStart(2, '0') : '';
}

async function findMakePDFImage(registeredOffice) {
    // V193: original standalone Make Server is authoritative for Registrar Office -> image.
    const text = String(registeredOffice || '').trim();
    if (!text) return null;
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
async function makeGeneratePDF(session, addressBn, addressEn) {
    const data = session.data;
    const image = session.pdfImage;
    const browser = await require('puppeteer').launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    let pdfBuffer = null;
    try {
        // Capture the actual generate-pdf response directly. The frontend
        // consumes the response with response.blob(), so relying only on a
        // late page response event/content-type can miss the PDF.
        const pdfResponsePromise = page.waitForResponse(
            response => response.url().includes('/api/generate-pdf') && response.request().method() === 'POST',
            { timeout: 60000 }
        );
        // V200 final bot-side safety gate: partial verified data can never become a PDF.
        const pdfRequired = ['nameBn','nameEn','fatherBn','fatherEn','motherBn','motherEn','brn','dob'];
        const pdfMissing = pdfRequired.filter(key => !String(data?.[key] || '').trim());
        if (pdfMissing.length) throw new Error('Verified BDRIS data incomplete; PDF blocked. Missing: ' + pdfMissing.join(', '));

        await page.goto(`${BDRIS_AUTOFILL_URL}/index.html?bot=make`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => typeof window.fill === 'function' && typeof window.generatePDF === 'function', { timeout: 15000 });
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
            await window.fill(d);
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
        }, { data, addressBn, addressEn, image: image ? {
            id: image.id, name: image.name, position: image.position || null
        } : null });

        const pdfResponse = await pdfResponsePromise;
        const status = pdfResponse.status();
        const contentType = String(pdfResponse.headers()['content-type'] || '').toLowerCase();
        const responseBody = await pdfResponse.buffer();

        if (status >= 400) {
            let serverError = '';
            try {
                const text = responseBody.toString('utf8');
                const json = JSON.parse(text);
                serverError = json?.error || '';
            } catch (_) {}
            throw new Error(serverError || `PDF server HTTP ${status}`);
        }

        if (contentType.includes('application/pdf') || responseBody.slice(0, 4).toString() === '%PDF') {
            pdfBuffer = responseBody;
        } else {
            throw new Error(`PDF server returned ${contentType || 'unknown content type'}`);
        }

        if (!pdfBuffer?.length) throw new Error('PDF ফাইল খালি এসেছে।');
        return pdfBuffer;
    } finally {
        await page.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

async function handleMakeCommand(message) {
    if (!message || message.fromMe || isBotSelfMessage(message)) return false;

    const text = cleanText(message.body || '');
    const isMakeCommand = /^(?:\/make|\/মেইক)\s*$/iu.test(text);
    const key = makeKey(message);
    const session = makeSessions.get(key);

    if (isMakeCommand) {
        makeSessions.set(key, {
            key,
            step: 'brn_dob',
            createdAt: Date.now(),
            updatedAt: Date.now()
        });
        await message.reply(
            '🤖 Make শুরু হয়েছে।\n\n' +
            'এক মেসেজেই ২টি তথ্য দিন:\n' +
            '১) ১৭ ডিজিটের জন্ম নিবন্ধন নম্বর\n' +
            '২) জন্ম তারিখ\n\n' +
            'উদাহরণ:\n12345678901234567 15/08/2000'
        );
        return true;
    }

    if (!session) return false;

    session.updatedAt = Date.now();

    if (Date.now() - session.createdAt > 10 * 60 * 1000) {
        makeSessions.delete(key);
        await message.reply('⌛ Make session শেষ হয়ে গেছে। আবার /make লিখুন।');
        return true;
    }

    try {
        // BRN + DOB must arrive together in one WhatsApp message.
        if (session.step === 'brn_dob') {
            const normalized = normalizeDigits(text);
            const brnMatch = normalized.match(/\d{17}/);
            const dobMatch = normalized.match(
                /(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/
            );

            if (!brnMatch || !dobMatch) {
                await message.reply(
                    '⚠️ জন্ম নিবন্ধন নম্বর ও জন্ম তারিখ একসাথে দিন।\n\n' +
                    'উদাহরণ:\n12345678901234567 15/08/2000'
                );
                return true;
            }

            const brn = brnMatch[0];
            const dob = normalizeMakeDate(dobMatch[0]);

            if (!dob) {
                await message.reply('জন্ম তারিখ সঠিক নয়।\nউদাহরণ: 15/08/2000 অথবা 2000-08-15');
                return true;
            }

            session.brn = brn;
            session.dob = dob;

            const result = await makeApi('/api/init-search', { brn, dob });
            session.serverSessionId = result.sessionId;
            session.step = 'captcha';

            const captchaDataUrl = String(result.captchaImage || '');
            const match = captchaDataUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
            if (!match) throw new Error('Invalid CAPTCHA image data received from BDRIS server');

            const media = new MessageMedia(
                match[1] || 'image/png',
                match[2],
                'captcha.png'
            );

            await client.sendMessage(
                message.from,
                media,
                {
                    caption:
                        '🔐 CAPTCHA এসেছে।\n' +
                        'CAPTCHA-তে যদি 64-35 / 64+35 ধরনের হিসাব থাকে, ' +
                        'সরাসরি হিসাবটিও পাঠাতে পারেন—Bot Auto Calculator দিয়ে ফল বের করে দেবে।\n' +
                        'অন্যথায় CAPTCHA-তে দেখা কোডটি পাঠান।'
                }
            );
            return true;
        }

        if (session.step === 'captcha') {
            if (!text) {
                await message.reply('CAPTCHA কোড/হিসাবটি লিখে পাঠান।');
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
                    await message.reply('CAPTCHA হিসাবটি সঠিক নয়।');
                    return true;
                }
                captcha = String(
                    mathMatch[2] === '+'
                        ? a + b
                        : a - b
                );
                await message.reply(`🧮 Calculator: ${mathMatch[1]} ${mathMatch[2]} ${mathMatch[3]} = ${captcha}`);
            }

            const result = await makeApi('/api/submit-captcha', {
                sessionId: session.serverSessionId,
                captcha
            });

            session.data = result.data || {};
            session.step = 'address';

            const office =
                session.data.registrationOffice ||
                session.data.registerOfficeLocation ||
                '';

            await message.reply(
                '✅ eVerify তথ্য পাওয়া গেছে।\n\n' +
                `Registered Office: ${office || 'পাওয়া যায়নি'}\n\n` +
                'এখন বাংলা ও English ঠিকানা এক মেসেজে দিন।\n\n' +
                'উদাহরণ:\n' +
                'বাংলা: বাড়ি, গ্রাম, পোস্ট অফিস, জোন-০৩\n' +
                'English: House, Village, Post Office, Zon-03'
            );
            return true;
        }

        // Both addresses must arrive together. The pasted address is also used
        // for Zone-based PDF image selection.
        if (session.step === 'address') {
            if (!text) {
                await message.reply('বাংলা ও English ঠিকানা একসাথে দিন।');
                return true;
            }

            let addressBn = '';
            let addressEn = '';

            const lines = text
                .split(/\n+/)
                .map(x => x.trim())
                .filter(Boolean);

            for (const line of lines) {
                const bn = line.match(/^(?:বাংলা|Bangla|BN)\s*[:：-]\s*(.+)$/iu);
                const en = line.match(/^(?:English|ইংরেজি|EN)\s*[:：-]\s*(.+)$/iu);
                if (bn) addressBn = bn[1].trim();
                else if (en) addressEn = en[1].trim();
            }

            // Accept two plain lines in EITHER order. Detect language instead of
            // assuming the first line is always Bangla. Do not carry WhatsApp
            // line-breaks into the certificate address; the AutoFill server's
            // certificate formatter is responsible for final PDF line wrapping.
            if (!addressBn && !addressEn && lines.length >= 2) {
                const isBangla = value => /[\u0980-\u09ff]/.test(String(value || ''));
                const bnLines = lines.filter(isBangla);
                const enLines = lines.filter(line => !isBangla(line));
                if (bnLines.length && enLines.length) {
                    addressBn = bnLines.join(', ').trim();
                    addressEn = enLines.join(', ').trim();
                } else {
                    addressBn = lines[0];
                    addressEn = lines.slice(1).join(', ');
                }
            }

            // If labelled addresses were pasted across multiple WhatsApp lines,
            // flatten each side so the AutoFill server alone controls PDF wrapping.
            addressBn = String(addressBn || '').replace(/[\r\n]+/g, ', ').replace(/(?:,\s*){2,}/g, ', ').trim();
            addressEn = String(addressEn || '').replace(/[\r\n]+/g, ', ').replace(/(?:,\s*){2,}/g, ', ').trim();

            // Accept a single pasted address containing both labelled parts.
            if (!addressBn) {
                const m = text.match(/(?:বাংলা|Bangla|BN)\s*[:：-]\s*(.*?)(?=\s*(?:English|ইংরেজি|EN)\s*[:：-]|$)/isu);
                if (m) addressBn = m[1].trim();
            }
            if (!addressEn) {
                const m = text.match(/(?:English|ইংরেজি|EN)\s*[:：-]\s*(.*)$/isu);
                if (m) addressEn = m[1].trim();
            }

            if (!addressBn || !addressEn) {
                await message.reply(
                    '⚠️ বাংলা ও English ঠিকানা এক মেসেজে দিতে হবে।\n\n' +
                    'উদাহরণ:\n' +
                    'বাংলা: বাড়ি, গ্রাম, পোস্ট অফিস, জোন-০৩\n' +
                    'English: House, Village, Post Office, Zon-03'
                );
                return true;
            }

            session.addressBn = addressBn;
            session.addressEn = addressEn;

            // Match the PDF image AFTER the user's address arrives so Zone in
            // the pasted address can select the correct server image.
            const office =
                session.data.registrationOffice ||
                session.data.registerOfficeLocation ||
                '';

            session.pdfImage = await findMakePDFImage(office);

            await message.reply(
                '⏳ বাংলা + English ঠিকানা পাওয়া গেছে।\n' +
                (session.pdfImage
                    ? `🖼 Zone অনুযায়ী Image সিলেক্ট হয়েছে: ${session.pdfImage.name}\n`
                    : '🖼 Zone অনুযায়ী Image পাওয়া যায়নি, PDF Image ছাড়া তৈরি হবে।') +
                '📄 PDF তৈরি হচ্ছে...'
            );

            const pdf = await makeGeneratePDF(
                session,
                session.addressBn,
                session.addressEn
            );

            const media = new MessageMedia(
                'application/pdf',
                pdf.toString('base64'),
                `BRC_${session.brn}.pdf`
            );

            const caption = session.pdfImage
                ? `✅ PDF তৈরি হয়েছে।\nRegistered Office: ${office}\nZone Image: ${session.pdfImage.name}`
                : `✅ PDF তৈরি হয়েছে।\nRegistered Office: ${office}\nএই Zone-এর Image পাওয়া যায়নি, তাই শুধু PDF পাঠানো হয়েছে।`;

            await client.sendMessage(message.from, media, { caption });
            makeSessions.delete(key);
            return true;
        }
    } catch (error) {
        console.log('❌ /make flow error:', error?.message || error);
        makeSessions.delete(key);
        await message.reply(
            `❌ কাজটি সম্পন্ন হয়নি।\n${error?.message || 'Server error'}\n\nআবার শুরু করতে /make লিখুন.`
        ).catch(() => {});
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
    const bangla = '০১২৩৪৫৬৭৮৯';
    const english = '0123456789';

    return String(text || '').replace(/[০-৯]/g, d => {
        const i = bangla.indexOf(d);
        return i >= 0 ? english[i] : d;
    });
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
    if (n.startsWith('0')) return `88${n.slice(1)}`;
    return n.startsWith('88') ? n : n;
}

function isBotSelfMessage(message) {
    const self = String(config.BOT_SELF_ID || '').trim();
    if (!self) return false;
    const from = String(message?.from || '').trim();
    const author = String(message?.author || '').trim();
    return from === self || author === self;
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

async function handleNoticeCommand(message) {
    if (isBotSelfMessage(message)) return false;
    if (!(await isNoticeAuthorizedSender(message))) return false;

    const text = cleanText(message.body);
    const key = noticeSessionKey(message);

    if (/^\/\s*(?:notice|নোটিশ)\s*$/iu.test(text)) {
        noticeDrafts.set(key, { createdAt: Date.now(), source: message.from });
        await message.reply('📝 নোটিশ লিখুন বা Paste করুন।');
        console.log(`📢 NOTICE INPUT OPENED → ${key}`);
        return true;
    }

    if (!noticeDrafts.has(key)) return false;

    // Any normal text after /নোটিশ becomes the complete notice. Commands are
    // not silently broadcast unless they are the notice text itself.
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
            let target = rawRecipient.includes('@') ? rawRecipient : null;
            if (!target) {
                const normalized = canonicalNumberForConfig(rawRecipient);
                try {
                    const resolved = await client.getNumberId(normalized);
                    target = resolved?._serialized || `${normalized}@c.us`;
                } catch (_) {
                    target = `${normalized}@c.us`;
                }
            }
            await client.sendMessage(target, text);
            sent++;
            console.log(`✅ NOTICE SENT → ${rawRecipient}`);
        } catch (error) {
            console.log(`❌ NOTICE SEND FAILED → ${recipient}: ${error?.message || error}`);
        }
    }

    noticeDrafts.delete(key);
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


function officeSerialKey(target) {
  // Explicit ID mapping takes priority.
  if (typeof target === "string" && USER_OFFICE_ID_MAPPING[target]) {
    return USER_OFFICE_ID_MAPPING[target];
  }

    const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
    return `${date}:${cleanNumber(target)}`;
}

function nextOfficeSerial(target) {
    const key = officeSerialKey(target);
    const count = (officeSerialCounts.get(key) || 0) + 1;
    officeSerialCounts.set(key, count);
    return count;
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
    return identityCounts.increment(type, id, extra);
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
    const compactNine = '(?:[0-9][\\s-]?){9}';
    const patterns = [
        new RegExp(`আবেদন(?:পত্র|পত্রের)?\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[:：=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`আবেদন\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[:：=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`অ্যাপ্লিকেশন\\s*(?:নম্বর|নং|নাম্বার|আইডি|আইডি নম্বর)\\s*[:：=\-]?\\s*(${compactNine})`, 'i'),
        new RegExp(`application\\s*(?:no|number|id|code)\\s*[:：=\-]?\\s*(${compactNine})`, 'i')
    ];
    for (const pattern of patterns) {
        const m = normalized.match(pattern);
        if (m) {
            const digits = m[1].replace(/[\s-]/g, '');
            if (digits.length === 9) return digits;
        }
    }
    const standalone = normalized.match(/(^|[^\d])([0-9]{9})(?!\d)/);
    if (standalone) return standalone[2];
    return null;
}

function extractBirthDate(text) {
    // Store every customer/application DOB in one canonical form so Office
    // documents (which use DD/MM/YYYY) can match regardless of how the
    // customer typed the date: Bengali/English month names, ISO, DD-MM-YYYY,
    // DD/MM/YYYY, etc.
    const canonical = officeMatcher.normalizeBirthDate(text);
    if (canonical) {
        const [year, month, day] = canonical.split('-');
        return `${day}/${month}/${year}`;
    }

    const normalized = normalizeDigits(text);

    const iso = normalized.match(
        /\b((?:19|20)\d{2})[\/\-.]([0-1]?[0-9])[\/\-.]([0-3]?[0-9])\b/
    );

    if (iso) {
        return `${iso[3].padStart(2, '0')}/${iso[2].padStart(2, '0')}/${iso[1]}`;
    }

    const numeric = normalized.match(
        /\b([0-3]?[0-9])[\/\-.]([0-1]?[0-9])[\/\-.]((?:19|20)\d{2})\b/
    );

    if (numeric) {
        return `${numeric[1].padStart(2, '0')}/${numeric[2].padStart(2, '0')}/${numeric[3]}`;
    }

    const english = normalized.match(
        /\b([0-3]?[0-9])\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s*-?\s*((?:19|20)\d{2})\b/i
    );

    if (english) {
        return `${english[1].padStart(2, '0')}/${new Date(Date.parse(`2000 ${english[2]} 01`)).getMonth()+1}`
            .replace(/\/$/, '') + `/${english[3]}`;
    }

    // Office/application formats often abbreviate English months: 11 Mar 1983.
    const englishShort = normalized.match(
        /\b([0-3]?[0-9])\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\s*-?\s*((?:19|20)\d{2})\b/i
    );
    if (englishShort) {
        const months = { jan:'01', feb:'02', mar:'03', apr:'04', may:'05', jun:'06', jul:'07', aug:'08', sep:'09', sept:'09', oct:'10', nov:'11', dec:'12' };
        return `${englishShort[1].padStart(2, '0')}/${months[englishShort[2].toLowerCase()]}/${englishShort[3]}`;
    }

    // Bengali month names, including real-world inputs such as:
    //   ০১ ডিসেম্বর -২০০০
    //   ১ ডিসেম্বর ২০০০
    //   ০১ ডিসেম্বর ২০০০
    const banglaMonths = {
        'জানুয়ারি': '01', 'জানুয়ারি': '01',
        'ফেব্রুয়ারি': '02', 'ফেব্রুয়ারি': '02',
        'মার্চ': '03',
        'এপ্রিল': '04',
        'মে': '05',
        'জুন': '06',
        'জুলাই': '07',
        'আগস্ট': '08', 'অগাস্ট': '08',
        'সেপ্টেম্বর': '09', 'সেপ্টেম্বার': '09',
        'অক্টোবর': '10',
        'নভেম্বর': '11',
        'ডিসেম্বর': '12'
    };
    const monthPattern = Object.keys(banglaMonths).join('|');
    const bangla = normalized.match(
        new RegExp(`\\b([0-3]?[0-9])\\s+(${monthPattern})\\s*-?\\s*((?:19|20)\\d{2})\\b`, 'i')
    );
    if (bangla) {
        return `${String(bangla[1]).padStart(2, '0')}/${banglaMonths[bangla[2]]}/${bangla[3]}`;
    }

    // Day + Bengali month + year may be broken by OCR spacing.
    const compactBangla = normalized.match(
        new RegExp(`([0-3]?\\d)\\s*(${monthPattern})\\s*-?\\s*((?:19|20)\\d{2})`, 'i')
    );
    if (compactBangla) {
        return `${String(compactBangla[1]).padStart(2, '0')}/${banglaMonths[compactBangla[2]]}/${compactBangla[3]}`;
    }

    return null;
}

function extractName(text) {
    const raw = cleanText(text);
    const lines = raw.split('\n').map(x => x.trim()).filter(Boolean);

    const labelled = /^(?:★\s*)?(?:নাম|name|নিজের নাম|child'?s name|নাম বাংলা|নাম বাংলায়|নাম বাংলায়)\s*[:ঃ=\-]\s*(.+)$/i;
    for (const line of lines) {
        const m = line.match(labelled);
        if (m && isUsableName(m[1])) return m[1].trim();
    }

    const officeRe = /(?:^|\s)(?:zon|zone|জোন|জন|জুন|অঞ্চল)\s*[- ]?\s*(?:0?[0-9]|০?[০-৯]{1,2})(?:\s|$)/iu;
    const dateRe = /(?:\d{1,2}\s*[\/.-]\s*\d{1,2}\s*[\/.-]\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*[\/.-]\s*\d{1,2}\s*[\/.-]\s*\d{1,2}|\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\s*-?\s*(?:19|20)\d{2}|[০-৯0-9]{1,2}\s+(?:জানুয়ারি|জানুয়ারি|ফেব্রুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|অগাস্ট|সেপ্টেম্বর|সেপ্টেম্বার|অক্টোবর|নভেম্বর|ডিসেম্বর)\s*-?\s*(?:19|20)\d{2})/iu;

    for (const line of lines) {
        if (/^(?:আবেদনপত্র|আবেদন|application|নম্বর|অফিস|office|কার্যালয়|কার্যালয়ের|জন্ম|date|dob)/i.test(line)) continue;
        if (/^\d{9}$/.test(normalizeDigits(line))) continue;

        let candidate = line;
        candidate = candidate.replace(dateRe, ' ');
        candidate = candidate.replace(officeRe, ' ');
        candidate = candidate.replace(/(?:অফিস|office|কার্যালয়|কার্যালয়ের নাম)\s*[:ঃ=\-]?\s*[^\n,|]+/iu, ' ');
        candidate = candidate.replace(/\s+/g, ' ').trim();

        if (/^(?:আবেদন|application|জন্ম|date|dob|অফিস|office)/i.test(candidate)) continue;
        if (isUsableName(candidate) && !/^\d+$/.test(normalizeDigits(candidate))) return candidate;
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
        /^json\s*(?:convert|format|to\s*json)\s*[:：]?/i.test(text) ||
        /^json\s*[:：]/i.test(text) ||
        /^(?:json|জেসন)\s*(?:কর|কনভার্ট|convert)/i.test(text)
    );
}

function jsonConvertPayload(text) {
    return cleanText(text)
        .replace(/^\/json\s*/i, '')
        .replace(/^json\s*(?:convert|format|to\s*json)\s*[:：]?\s*/i, '')
        .replace(/^json\s*[:：]\s*/i, '')
        .replace(/^(?:json|জেসন)\s*(?:কর|কনভার্ট|convert)\s*[:：]?\s*/i, '')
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
            .replace(/^[\s`*_~•♦✴️🔹🔸▶️➡️⬇️↓↑]+/u, '')
            .trim()
        )
        .join('\n');

    const hasDate =
        !!extractBirthDate(stripped) ||
        /date\s+of\s+birth\s*[:：=-]?\s*\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4}/i.test(stripped);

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
    // Zon-10 has two distinct offices: North and Dhaka South City.
    // Keep ZON_10 as the North alias for legacy records, while allowing an
    // explicit ZON_10_SOUTH config entry for South City.
    if (id === 'NORTH' || id === 'ZON_10') return config.NORTH_OFFICE || null;
    if (id === 'ZON_10_SOUTH') {
        if (config.ZON_10_SOUTH) return config.ZON_10_SOUTH;
        return getOffices().find(o => o.id === 'ZON_10_SOUTH') || null;
    }
    return getOffices().find(o => o.id === id) || null;
}

function findOffice(text, options = {}) {
    const raw = cleanText(text);
    const t = normalizeText(raw);
    if (!t) return null;

    // IMPORTANT: Dhaka South City alone does NOT mean Zon-10. Zone-03,
    // Zone-08, Zone-09 etc. can also belong to Dhaka South City. South City is
    // only used to disambiguate an EXPLICIT Zon-10/অঞ্চল-10.
    const isSouthCity = /(?:ঢাকা\s*দক্ষিণ\s*সিটি|দক্ষিণ\s*সিটি\s*কর্পোরেশন|দক্ষিণ\s*সিটি|dhaka\s*south\s*city|south\s*city)/iu.test(t);
    const isNorthCity = /(?:ঢাকা\s*উত্তর\s*সিটি|উত্তর\s*সিটি\s*কর্পোরেশন|উত্তর\s*সিটি|উত্তর\s*অফিস|north\s*city)/iu.test(t);

    // Explicit zone label is always parsed first. This prevents a source/group
    // default from turning Zon-03 + Dhaka South into Zon-10 South.
    const explicitZone = t.match(/(?:\b(?:zon|zone)\s*-?\s*0?([3,6,7,8,9]|10)\b|জোন\s*-?\s*০?([৩৬৭৮৯]|১০)\b|অঞ্চল\s*-?\s*0?([3,6,7,8,9]|10)\b|অঞ্চল\s*-?\s*০?([৩৬৭৮৯]|১০)\b)/iu);
    if (explicitZone) {
        const rawN = explicitZone.slice(1).find(Boolean);
        const bn = '০১২৩৪৫৬৭৮৯';
        const n = String(rawN || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));

        if (n === '10') {
            const isSouth = isSouthCity || /(?:\b(?:south)\b|দক্ষিণ)/iu.test(t);
            const isNorth = isNorthCity || /(?:\bnorth\b|উত্তর)/iu.test(t);
            if (isSouth && !isNorth) return officeById('ZON_10_SOUTH');
            if (isNorth && !isSouth) return officeById('NORTH');
            // Bare Zon-10 is intentionally ambiguous. Do not guess.
            return null;
        }

        const id = ({
            '3': 'ZON_03',
            '6': 'ZON_06',
            '7': 'ZON_07',
            '8': 'ZON_08',
            '9': 'ZON_09'
        })[n];
        if (id) return officeById(id);
    }

    // Real-world shorthand: 'জুন-০৩' etc.  Zon-10 is deliberately excluded
    // because North/South must be explicit for that zone.
    if (options.allowShort) {
        const junZone = t.match(/(?:জুন|jun)\s*[- ]?\s*0?([36789])\b/i);
        if (junZone) {
            const id = ({
                '3': 'ZON_03',
                '6': 'ZON_06',
                '7': 'ZON_07',
                '8': 'ZON_08',
                '9': 'ZON_09'
            })[junZone[1]];
            if (id) return officeById(id);
        }
    }

    if (options.allowShort && /^(?:mymensingh|ময়মনসিংহ)$/i.test(t)) {
        return officeById('ZON_07');
    }

    // Bare numeric shorthand for office replies only. 10 is excluded because
    // North/South Zon-10 is ambiguous without a qualifier.
    if (options.allowShort) {
        const shortMap = {
            '9': 'ZON_09', '8': 'ZON_08', '7': 'ZON_07', '3': 'ZON_03', '6': 'ZON_06',
            '৯': 'ZON_09', '৮': 'ZON_08', '৭': 'ZON_07', '৩': 'ZON_03', '৬': 'ZON_06'
        };
        const shortCandidates = [t, ...raw.split(/\r?\n/).map(line => normalizeText(line.trim()))];
        for (const candidate of shortCandidates) {
            if (shortMap[candidate]) return officeById(shortMap[candidate]);
        }
    }

    for (const office of getOffices()) {
        for (const keyword of (office.keywords || [])) {
            if (t.includes(normalizeText(keyword))) return office;
        }
    }

    const north = config.NORTH_OFFICE;
    // Never let a bare Zon-10 become North.
    const hasBareZon10 = /(?:\b(?:zon|zone)\s*-?\s*0?10\b|জোন\s*-?\s*১০\b|অঞ্চল\s*-?\s*১০\b)/iu.test(t);
    const hasNorthQualifier = isNorthCity || /(?:\b(?:north)\b|উত্তর)/iu.test(t);
    if (!hasBareZon10 || hasNorthQualifier) {
        for (const keyword of (north?.keywords || [])) {
            if (t.includes(normalizeText(keyword))) return north;
        }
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
    return ids;
}

function isConfiguredGroupMessage(message) {
    const from = String(message?.from || '').trim();
    if (!from.endsWith('@g.us')) return true;
    return configuredGroupIds().has(from);
}

function autoOfficeForSource(message) {
    const rule = autoOfficeRoutingForSource(message?.from);
    if (!rule || !rule.defaultOfficeId) return null;
    return officeById(rule.defaultOfficeId);
}

function applicationOfficeForMessage(message, text) {
    // Application text is authoritative. Source/group AUTO-OFFICE is ONLY a
    // fallback when the Application contains no explicit office/zone.
    const explicit = findOffice(text, { allowShort: true });
    if (explicit) return explicit;
    return autoOfficeForSource(message);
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
        await client.sendMessage(group.id._serialized, media, {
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

async function sendFormatToOffice(message, sender) {
    const officeRaw = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
    const target = `${officeRaw}@c.us`;
    const count = increaseFormatDailyCount();
    const formatIdentity = isGroupMessage(message) ? canonicalGroupId(message) : canonicalCustomerId(message);
    const formatCount = identityCounts.increment(
        isGroupMessage(message) ? 'FORMAT_GROUP' : 'FORMAT_PERSONAL',
        formatIdentity || message.from,
        ''
    );
    const formatSerial = `জাম-${String(count).padStart(2, '0')}`;

    // Format is NOT sent to FORMAT_GROUP. It is sent only to the configured Office.
    // A separate 3-minute window starts now for up to MAX_DOCUMENTS documents.
    saveFormatSession(message, {
        formatSerial,
        active: true,
        expectsDocument: true,
        applicationNumber: null,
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
            await client.sendMessage(target, media, { caption: `${formatSerial}\nFormat Document 1/${config.MAX_DOCUMENTS || 6}` });
            const session = resolveFormatSession(message);
            if (session) {
                session.documentCount = 1;
                session.updatedAt = Date.now();
                saveFormatSession(message, session);
            }
        }

        await message.reply(`ফরম্যাট জমা হয়েছে ${formatSerial} ✅\nডকুমেন্টস দেওয়ার সময় ৩ মিনিট। সর্বোচ্চ ৬টি।`).catch(() => {});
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
    saveFormatSession(message, {
        formatSerial,
        active: true,
        expectsDocument: true,
        applicationNumber: null
    });

    // Format content itself must never be forwarded to any Office.
    // The configured Format Group receives only the submission marker.
    const submissionMarker = formatSerial;

    try {
        await client.sendMessage(group.id._serialized, submissionMarker);

        if (message.hasMedia) {
            const media = await message.downloadMedia();

            if (media) {
                await client.sendMessage(
                    group.id._serialized,
                    media,
                    { caption: `${formatSerial}` }
                );
                // Every submitted Format is also delivered to the configured Office.
                const formatOffice = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
                await client.sendMessage(
                    `${formatOffice}@c.us`,
                    media,
                    { caption: `${formatSerial}\nFormat Count: ${formatCount}` }
                );
            }
        } else {
            const formatOffice = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
            await client.sendMessage(`${formatOffice}@c.us`, `${formatSerial}\nFormat Count: ${formatCount}`);
        }

        await message.reply(`ফরম্যাট জমা হয়েছে ${formatSerial} ✅`);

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
        /(?:আবেদনপত্র\s*)?নম্বর\s*[:：\-]?\s*([0-9]{9})(?!\d)/gi,
        /application\s*(?:no|number|id)\s*[:：\-]?\s*([0-9]{9})(?!\d)/gi
    ];
    for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(normalized))) found.push(match[1]);
    }
    const tokens = normalized.match(/(^|[^\d])([0-9]{9})(?!\d)/g) || [];
    for (const token of tokens) {
        const match = token.match(/([0-9]{9})/);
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
    const number = cleanNumber(target);
    if (!number) return false;

    // WhatsApp numbers must be addressed in international format.
    // Keep the configured 88xxxxxxxxxx number untouched.
    const normalized = number.startsWith('880')
        ? number
        : (number.startsWith('0') ? `88${number}` : number);

    const directId = `${normalized}@c.us`;

    try {
        // First try WhatsApp's number resolver.
        let resolved = null;
        try {
            resolved = await client.getNumberId(normalized);
        } catch (e) {
            console.log(`⚠️ getNumberId failed → ${normalized}: ${e.message}`);
        }

        const targetId = resolved && resolved._serialized
            ? resolved._serialized
            : directId;

        // Direct @c.us fallback is important for business/office accounts
        // where getNumberId can fail even though sendMessage can address them.
        await client.sendMessage(targetId, text);

        console.log(`✅ Office message sent → ${normalized}`);
        return true;
    } catch (error) {
        console.log(`❌ Office send error → ${normalized}:`, error.message);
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

async function forwardMedia(message, target, serial = null, documentNo = null, app = null) {
    ensureSerializedMessageId(message);
    const rawTarget = cleanNumber(target);
    const normalizedTarget = rawTarget.startsWith('880') ? rawTarget : (rawTarget.startsWith('0') ? `88${rawTarget}` : rawTarget);
    const targetIds = [];
    try {
        const id = await client.getNumberId(normalizedTarget);
        if (id?._serialized) targetIds.push(id._serialized);
    } catch (e) {
        console.log(`⚠️ Media getNumberId failed → ${normalizedTarget}: ${e.message}`);
    }
    const directId = `${normalizedTarget}@c.us`;
    if (!targetIds.includes(directId)) targetIds.push(directId);

    const officeSerial = serial == null ? '00' : String(serial).padStart(2, '0');
    const docNo = documentNo == null ? '00' : String(documentNo).padStart(2, '0');
    const caption = `${app?.applicationNumber || ''} Documents`;

    let media;
    try {
        media = await downloadMediaWithRetry(message);
    } catch (error) {
        console.log(`❌ Media download failed → ${error?.stack || error?.message || error}`);
        return false;
    }

    for (const targetId of targetIds) {
        try {
            await client.sendMessage(targetId, media, { caption, sendMediaAsDocument: false });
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

function officeMatchDbPath() {
    return path.resolve(
        __dirname,
        config.OFFICE_MATCH_DB_FILE || 'office-match-applications.json'
    );
}

function loadOfficeMatchApplications() {
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) return;

    try {
        const file = officeMatchDbPath();
        if (!fs.existsSync(file)) return;

        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(data)) return;

        for (const app of data) {
            if (!app || !app.applicationNumber || !app.customerChatId) continue;
            officeMatchApplications.set(
                `${app.applicationNumber}:${app.customerChatId}`,
                app
            );
        }

        console.log(`📚 Office-match database loaded: ${officeMatchApplications.size}`);
    } catch (e) {
        console.log('⚠️ Office-match database load error:', e.message);
    }
}

function saveOfficeMatchApplications() {
    try {
        const file = officeMatchDbPath();
        const dir = path.dirname(file);

        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        fs.writeFileSync(
            file,
            JSON.stringify([...officeMatchApplications.values()], null, 2),
            'utf8'
        );
    } catch (e) {
        console.log('⚠️ Office-match database save error:', e.message);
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

function rememberApplicationForOfficeMatch(message, app) {
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false) return;
    if (!app || !app.applicationNumber || !app.birthDate) return;

    const customerChatId =
        String(
            message.from && !String(message.from).endsWith('@g.us')
                ? message.from
                : (
                    app.customerId ||
                    canonicalCustomerId(message) ||
                    app.sender ||
                    ''
                )
        ).trim();

    if (!customerChatId) return;

    const normalizedDob = officeMatcher.normalizeBirthDate(app.birthDate);
    if (!normalizedDob) return;

    const candidates = [
        ...(Array.isArray(app.nameCandidates) ? app.nameCandidates : []),
        app.nameBn,
        app.nameEn,
        app.name,
        extractName(message.body)
    ].filter(isUsableName);

    const record = {
        applicationNumber: String(app.applicationNumber),
        name: app.name || candidates[0] || '',
        nameBn: app.nameBn || '',
        nameEn: app.nameEn || '',
        nameCandidates: [...new Set(candidates)],
        birthDate: normalizedDob,
        birthRegistrationNumber:
            app.birthRegistrationNumber ||
            officeMatcher.extractBirthRegistrationNumber(message.body) ||
            null,
        customerChatId,
        customerId: app.customerId || canonicalCustomerId(message) || '',
        groupId: app.groupId || canonicalGroupId(message) || '',
        officeId: app.officeId || '',
        officeName: app.officeName || '',
        officeNumber: app.target ? cleanNumber(app.target) : '',
        deliveredCount: Number(app.deliveredCount || 0),
        createdAt: app.createdAt || Date.now(),
        updatedAt: Date.now()
    };

    officeMatchApplications.set(
        `${record.applicationNumber}:${record.customerChatId}`,
        record
    );

    saveOfficeMatchApplications();

    console.log(
        `📚 OFFICE MATCH SAVED → ${record.applicationNumber} → ${record.birthDate} → ${record.customerChatId}`
    );
}

function officeMatchSerial(record) {
    const key = `OFFICE_MATCH:${record.customerChatId}:${new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Dhaka'
    })}`;

    const n = (dailyCounts.get(key) || 0) + 1;
    dailyCounts.set(key, n);

    return serialEmoji(n);
}

async function resolveCustomerDeliveryTarget(record) {
    const raw = String(record?.customerChatId || '').trim();
    if (!raw) return '';

    // A customer may be stored as an opaque WhatsApp @lid. Sending the
    // certificate directly to that LID can silently fail on some WA Web
    // runtimes. Resolve it to the real customer phone before delivery.
    if (raw.endsWith('@lid')) {
        const explicit = config.CUSTOMER_LID_TO_PHONE && config.CUSTOMER_LID_TO_PHONE[raw];
        if (explicit) return `${canonicalNumberForConfig(explicit)}@c.us`;
        try {
            if (typeof client.getContactById === 'function') {
                const contact = await client.getContactById(raw);
                const phone = contact?.number || contact?.phone || contact?.id?.user;
                if (phone) return `${canonicalNumberForConfig(phone)}@c.us`;
            }
        } catch (e) {
            console.log(`⚠️ CUSTOMER LID RESOLVE FAILED → ${raw} → ${e?.message || e}`);
        }
    }

    if (raw.includes('@')) return raw;
    return `${canonicalNumberForConfig(raw)}@c.us`;
}

async function sendMatchedOfficeCertificate(message, record, office, media) {
    if (!media) return false;

    const deliveryTarget = await resolveCustomerDeliveryTarget(record);
    if (!deliveryTarget) return false;

    const deliveryKey = `${record.customerChatId}:${record.applicationNumber}`;
    const persistedCount = Number(record.deliveredCount || 0);
    const prevCount = Math.max(officeCertificateDeliveryCounts.get(deliveryKey) || 0, persistedCount);
    const deliveryNo = prevCount + 1;
    const cappedNo = Math.min(deliveryNo, 2);
    officeCertificateDeliveryCounts.set(deliveryKey, cappedNo);
    record.deliveredCount = cappedNo;
    record.updatedAt = Date.now();
    officeMatchApplications.set(`${record.applicationNumber}:${record.customerChatId}`, record);
    saveOfficeMatchApplications();
    const deliveryBn = toBanglaDigits(String(cappedNo));

    // The matched certificate is delivered as media with the completion text in
    // the same message. No separate text-only delivery message is sent.
    const caption =
        `✅ আপনার জন্ম সনদ ডেলিভারি প্রক্রিয়াটি সফলভাবে সম্পন্ন হয়েছে।\n` +
        `${deliveryBn}/২ আমাদের সেবা নেওয়ার জন্য ধন্যবাদ।`;

    await client.sendMessage(deliveryTarget, media, { caption });

    console.log(`📤 OFFICE CERTIFICATE MATCHED → ${record.applicationNumber} → ${deliveryTarget} → ${deliveryBn}/২`);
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

function officeIdentityMatchesRecord(info, record, config) {
    if (!record) return false;
    const expectedDob = officeMatcher.normalizeBirthDate(record.birthDate);
    const actualDob = officeMatcher.normalizeBirthDate(info?.birthDate);
    if (actualDob && expectedDob && actualDob !== expectedDob) return false;
    if (actualDob && !expectedDob) return false;

    if (config.OFFICE_NAME_OPTIONAL !== false && Array.isArray(info?.names) && info.names.length && Array.isArray(record?.nameCandidates) && record.nameCandidates.length) {
        const score = officeMatcher.nameScore(info.names, record);
        if (score < Number(config.OFFICE_MATCH_NAME_THRESHOLD || 0.72)) return false;
    }
    return true;
}

async function handleOfficeImageMatch(message) {
    reloadRuntimeConfigIfChanged();
    // HARD GATE: only a configured Office identity can enter this pipeline.
    // This check also considers the author/sender of group messages so an Office
    // posting a PDF/image inside an allowed group is still treated as Office media.
    if (!message?.hasMedia) return false;
    const office = incomingOfficeForMessage(message);
    if (!office) return false;
    // An Office media event must never fall through into customer 1/6 document
    // intake, even when OCR fails, DOB is missing, or no customer match exists.
    if (config.OFFICE_IMAGE_MATCHING_ENABLED === false || config.OFFICE_DOB_MATCH_DELIVERY_ENABLED === false) {
        return true;
    }

    const mediaId = message.id && (message.id._serialized || message.id.$1) ? (message.id._serialized || message.id.$1) : null;
    if (mediaId && officeMatchedMedia.has(mediaId)) return true;
    if (mediaId) officeMatchedMedia.add(mediaId);

    const queueKey = office.id || office.number || 'OFFICE';
    const previous = officeMediaQueues.get(queueKey) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
        try {
            const media = await downloadMediaWithRetry(message);
            if (!media) return true;

            const info = await officeMatcher.analyzeMedia(media, config);
            console.log(`🔎 OFFICE ${String(info.kind || 'MEDIA').toUpperCase()} RECEIVED → ${office.name} → ${office.id || office.number}`);
            console.log('🔍 OFFICE DOC DOB:', info.birthDate || 'none');

            if (!info.birthDate) {
                console.log(`⛔ OFFICE ${String(info.kind || 'MEDIA').toUpperCase()} MATCH BLOCKED → DOB NOT READ`);
                return true;
            }

            // Filter saved DOB-matched records by incoming office when office info is present,
            // falling back to all records only if none carry office metadata.
            const allRecords = [...officeMatchApplications.values()];
            const incomingOfficeId = String(office?.id || '').trim();
            const incomingOfficeNum = cleanNumber(office?.number || '');
            const incomingOfficeName = String(office?.name || '').trim().toLowerCase();
            const hasOfficeMeta = r => Boolean(String(r?.officeId || '').trim() || cleanNumber(r?.officeNumber || '') || String(r?.officeName || '').trim());
            const matchesOffice = r => {
                if (incomingOfficeId && String(r?.officeId || '').trim() === incomingOfficeId) return true;
                if (incomingOfficeNum && cleanNumber(r?.officeNumber || '') === incomingOfficeNum) return true;
                if (incomingOfficeName && String(r?.officeName || '').trim().toLowerCase() === incomingOfficeName) return true;
                return false;
            };
            const officeFiltered = allRecords.filter(matchesOffice);
            const records = officeFiltered.length ? officeFiltered : allRecords.filter(r => !hasOfficeMeta(r));
            const result = officeMatcher.chooseMatchByDob
                ? officeMatcher.chooseMatchByDob(info, records, config)
                : officeMatcher.chooseMatch(info, records, config);

            if (result.status === 'matched') {
                const matches = Array.isArray(result.matches) && result.matches.length
                    ? result.matches
                    : (result.match ? [result.match] : []);
                let delivered = false;
                const sentKeys = new Set();
                for (const entry of matches) {
                    const record = entry?.record;
                    if (!record) continue;
                    const key = `${record.customerChatId || ''}:${record.applicationNumber || record.formatSerial || ''}`;
                    if (sentKeys.has(key)) continue;
                    sentKeys.add(key);
                    delivered = (await sendMatchedOfficeCertificate(message, record, office, media)) || delivered;
                }
                console.log(`📤 OFFICE DOB MATCH DELIVERY → ${matches.length} customer/application match(es)`);
                return true;
            }

            console.log(`⛔ OFFICE ${String(info.kind || 'MEDIA').toUpperCase()} NO CUSTOMER MATCH → kept out of Customer 1/6 flow`);
            return true;
        } catch (e) {
            console.log(`❌ Office ${String(message.mimetype || '').toLowerCase().includes('pdf') ? 'PDF' : 'image'} matching error:`, e.message);
            return true;
        }
    });
    officeMediaQueues.set(queueKey, current);
    try { return await current; }
    finally { if (officeMediaQueues.get(queueKey) === current) officeMediaQueues.delete(queueKey); }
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
        await client.sendMessage(groupId, media, { caption });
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

// ============================================================
// CUSTOMER DONE
// ============================================================

async function ensureApplicationSerial(app) {
    if (!app) return null;
    if (!app.officeSerial && app.target) {
        app.officeSerial = nextOfficeSerial(app.target);
        app.officeSerialReservedAt = Date.now();
        console.log(`🔢 OFFICE SERIAL RESERVED → ${app.officeName} → ${String(app.officeSerial).padStart(2, '0')} → ${app.applicationNumber}`);
    }
    return app.officeSerial || null;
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

async function sendApplicationToOffice(app) {
    if (!app || !app.target || !app.applicationNumber) return false;
    if (app.officeApplicationSent === true) return true;
    const serial = app.officeSerial;
    if (!serial) return false;
    const text =
        `জমা -${toBanglaDigits(String(serial).padStart(2, '0'))}\n` +
        `আবেদন নম্বর: ${app.applicationNumber}\n` +
        `নাম: ${app.name || 'পাওয়া যায়নি'}\n` +
        `জন্ম তারিখ: ${app.birthDate || 'পাওয়া যায়নি'}\n` +
        `অফিস: ${app.officeName || 'পাওয়া যায়নি'}` +
        (() => {
            const url = getOfficeCaseUrl(app);
            return url ? `\n\n🔗 Office Case: ${url}` : '';
        })();
    const sent = await sendToTarget(app.target, text);
    if (sent) {
        app.officeApplicationSent = true;
        console.log(`✅ APPLICATION HEADER SENT TO OFFICE → ${app.applicationNumber} → জমা ${String(serial).padStart(2, '0')}`);
    }
    return sent;
}

async function sendApplicationReceived(message, app) {
    try {
        // Reserve the application's Office Serial at acceptance time so the
        // customer sees the same serial that will be used when Documents arrive.
        await ensureApplicationSerial(app);
        // Record each accepted Application once, separately for Personal and Group identities.
        if (app.applicationCounted !== true) {
            countMessageIdentity(message, isGroupMessage(message) ? 'APPLICATION_GROUP' : 'APPLICATION_PERSONAL', app.applicationNumber);
            app.applicationCounted = true;
        }
        try { caseStore.upsertCaseFromApplication(app); }
        catch (caseError) { console.log(`⚠️ Case creation failed → ${app.applicationNumber}: ${caseError.message}`); }
        if (message) saveCanonicalApplication(message, app);
        const serial = app.officeSerial
            ? toBanglaDigits(String(app.officeSerial).padStart(2, '0'))
            : '';
        await message.reply(
            `✅ আবেদন নম্বর ${app.applicationNumber} সফলভাবে গ্রহণ করা হয়েছে।` +
            (serial ? `\nআজকের জমা-${serial}` : '') +
            `\n\n📄 ডকুমেন্টস দিন।`
        );
        console.log(`✅ APPLICATION RECEIVED MESSAGE SENT → ${app.applicationNumber}`);
        return true;
    } catch (e) {
        console.log('❌ Application received message error:', e.message);
        return false;
    }
}

async function sendDocumentProgress(message, app, submittedCount) {
    try {
        await message.reply(`📄 ডকুমেন্টস ${toBanglaDigits(submittedCount)} জমা হয়েছে।`);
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

function findOfficeByIncomingChat(from) {
    const n = cleanNumber(String(from).split('@')[0]);

    for (const office of getOffices()) {
        if (cleanNumber(office.number) === n) return office;
    }

    if (
        config.NORTH_OFFICE &&
        cleanNumber(config.NORTH_OFFICE.number) === n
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

function incomingOfficeForMessage(message) {
    const candidates = [
        message?.from,
        message?.author,
        message?.senderId,
        message?.sender,
        getSender(message)
    ].filter(Boolean).map(v => String(v).trim());

    const seen = new Set();
    for (const id of candidates) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const office = findOfficeByIncomingChat(id);
        if (office) return office;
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
// QR
// ============================================================

client.on('qr', qr => {
    console.log('\n📱 NORMAL WHATSAPP QR CODE\n');
    qrcode.generate(qr, { small: true });
    console.log('\nNormal WhatsApp দিয়ে QR Scan করুন।\n');
});

let readyReceived = false;
let botStarted = false;
let connectedFallbackTimer = null;
let statePollTimer = null;

async function startBotAfterConnection(source) {
    if (botStarted) return;
    botStarted = true;

    console.log(`\n==========================================`);
    console.log(`🚀 NORMAL WHATSAPP BOT READY (${source})`);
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

    try {
        loadOfficeMatchApplications();
    } catch (e) {
        console.log('⚠️ Office match database load error:', e.message);
    }

    try {
        sixDigitCodeMonitor.start();
    } catch (e) {
        console.log('⚠️ Six-digit code monitor start skipped:', e.message);
    }

    try {
        startDailyReportTimer();
    } catch (e) {
        console.log('⚠️ Daily report timer start skipped:', e.message);
    }
}

client.on('ready', async () => {
    readyReceived = true;
    if (connectedFallbackTimer) clearTimeout(connectedFallbackTimer);
    if (statePollTimer) clearInterval(statePollTimer);
    console.log('✅ WhatsApp READY event received');
    await startBotAfterConnection('READY event');
});

async function checkConnectedState(source = 'state check') {
    if (readyReceived || botStarted) return;

    try {
        const state = await client.getState();
        console.log(`🔎 WhatsApp state check: ${state}`);
        if (String(state || '').toUpperCase() === 'CONNECTED') {
            if (connectedFallbackTimer) clearTimeout(connectedFallbackTimer);
            connectedFallbackTimer = setTimeout(() => {
                if (readyReceived || botStarted) return;
                startBotAfterConnection(`CONNECTED fallback (${source})`).catch(e => {
                    console.log('❌ CONNECTED fallback startup error:', e.message);
                });
            }, 2000);
        }
    } catch (e) {
        console.log('⚠️ WhatsApp state check failed:', e.message);
    }
}

client.on('change_state', state => {
    console.log(`🔄 WhatsApp state: ${state}`);
    if (String(state || '').toUpperCase() === 'CONNECTED') {
        checkConnectedState('change_state').catch(e => {
            console.log('⚠️ Connected-state check error:', e.message);
        });
    }
});

client.on('authenticated', () => {
    console.log('✅ Normal WhatsApp authenticated');
    console.log('⏳ Waiting for WhatsApp READY state...');

    if (statePollTimer) clearInterval(statePollTimer);
    let checks = 0;
    statePollTimer = setInterval(() => {
        checks += 1;
        checkConnectedState('authenticated poll').catch(() => {});
        if (checks >= 15 || readyReceived || botStarted) {
            clearInterval(statePollTimer);
            statePollTimer = null;
        }
    }, 2000);
});

client.on('auth_failure', error => {
    console.log('❌ WhatsApp authentication failed:', error.message || error);
});

let reconnecting = false;
let reconnectTimer = null;

client.on('disconnected', reason => {
    console.log('⚠️ WhatsApp disconnected:', reason);
    readyReceived = false;
    botStarted = false;
    if (connectedFallbackTimer) { clearTimeout(connectedFallbackTimer); connectedFallbackTimer = null; }
    if (statePollTimer) { clearInterval(statePollTimer); statePollTimer = null; }

    if (reconnecting) return;
    reconnecting = true;

    reconnectTimer = setTimeout(async () => {
        try {
            console.log('🔄 WhatsApp reconnecting...');
            await client.initialize();
        } catch (error) {
            console.log('❌ WhatsApp reconnect failed:', error?.message || error);
        } finally {
            reconnecting = false;
            reconnectTimer = null;
        }
    }, 3000);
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
    saveApplication(message || { from: app.source || '', author: app.sender || '' }, app);
    if (message && app.applicationNumber && app.birthDate && app.officeName && app.target && missingApplicationFields(app).length === 0) {
        rememberApplicationForOfficeMatch(message, app);
    }
    return app;
}

async function handleIncomingMessage(message) {
    try {
        reloadRuntimeConfigIfChanged();
        // Never process the bot's own outbound messages as customer input.
        // This guard must run before classification, auto-routing, persistence,
        // replies, or any application/document state mutation.
        if (message?.fromMe || isBotSelfMessage(message)) {
            console.log(`⏭️ BOT SELF MESSAGE IGNORED → ${message.from || ''}`);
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
            const explicitOfficeForLog = findOffice(text, { allowShort: true });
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

        // Trusted Office media is completely isolated from customer JSON/order/document flows.
        if (await handleOfficeImageMatch(message)) return;

        if (await handleJsonConvert(message)) return;

        const activeAppsBefore = getCustomerApplications(message, { activeOnly: true });
        const explicitOrderCommand = /^(?:\/orders?|\/myorders?)\b/i.test(text) || /^order\s+system$/i.test(text) || /^🛒\s*order/i.test(text) || /^\/?order\s*(?:1[0-3]|[1-9])\s*$/i.test(text);
        if (explicitOrderCommand || activeAppsBefore.length === 0) {
            if (await orderSystem.handle(message)) return;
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
        const isGroupMessage = String(message.from || '').endsWith('@g.us');
        if (isGroupMessage) {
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

        if (await handleOfficeImageMatch(message)) return;

        // FORMAT ALWAYS has priority over an active Application. Format
        // content must never complete an Application or reach an Office.
        if (!incomingApplicationNumber && !message.hasMedia &&
            (messageClass.type === 'format' || isBirthRegistrationFormat(text))) {
            expireApplicationsForFormat(message);
            await sendFormatToOffice(message, sender);
            return;
        }

        if (!incomingApplicationNumber && message.hasMedia) {
            const formatSession = resolveFormatSession(message);
            if (formatSession && formatSession.active && formatSession.expectsDocument) {
                const now = Date.now();
                const maxDocs = Number(formatSession.maxDocuments || config.MAX_DOCUMENTS || 6);
                if (now > Number(formatSession.documentDeadlineAt || 0)) {
                    formatSessions.delete(formatSessionKey(message));
                    console.log(`⌛ FORMAT DOCUMENT WINDOW EXPIRED → ${formatSession.formatSerial || ''}`);
                    return;
                }
                if (Number(formatSession.documentCount || 0) >= maxDocs) {
                    console.log(`⛔ FORMAT DOCUMENT LIMIT REACHED → ${maxDocs}`);
                    return;
                }
                if (documentTypeAllowed(message)) {
                    try {
                        const media = await downloadMediaWithRetry(message);
                        if (media) {
                            const officeRaw = String(config.FORMAT_OFFICE_NUMBER || '8801747697869').replace(/^\+/, '');
                            const documentNo = Number(formatSession.documentCount || 0) + 1;
                            await client.sendMessage(`${officeRaw}@c.us`, media, {
                                caption: `${formatSession.formatSerial}\nFormat Document ${documentNo}/${maxDocs}`
                            });
                            formatSession.documentCount = documentNo;
                            formatSession.updatedAt = now;
                            saveFormatSession(message, formatSession);
                            console.log(`📄 FORMAT DOCUMENT SENT TO OFFICE → ${formatSession.formatSerial} → ${documentNo}/${maxDocs}`);
                            if (documentNo >= maxDocs) formatSessions.delete(formatSessionKey(message));
                            return;
                        }
                    } catch (e) {
                        console.log(`❌ FORMAT DOCUMENT OFFICE SEND ERROR: ${e.message}`);
                    }
                }
            }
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
                        birthDate: extractBirthDate(text),
                        officeName: office ? office.name : null,
                        target: office ? office.number : null,
                        officeId: office ? office.id : null,
                        applicationReceivedSent: false,
                        applicationSent: false,
                        status: 'ambiguous_documents',
                        sessionActive: true,
                        documentCount: 0,
                        documentDeadlineAt: Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 180000),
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
            const parsedOffice = findOffice(text, { allowShort: true }) || fixedOffice;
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
                    target: office ? office.number : null,
                    officeId: office ? office.id : null,
                    applicationReceivedSent: false,
                    applicationSent: false,
                    status: 'waiting_document',
                    sessionActive: true,
                    documentCount: 0,
                    documentDeadlineAt: Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 180000),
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
                    app.target = parsedOffice.number;
                    app.officeId = parsedOffice.id;
                } else if (office && !app.officeName) {
                    app.officeName = office.name;
                    app.target = office.number;
                    app.officeId = office.id;
                }
                app.name = app.name || extractName(text);
                app.birthDate = app.birthDate || extractBirthDate(text);
                app.birthRegistrationNumber = app.birthRegistrationNumber || officeMatcher.extractBirthRegistrationNumber(text);
            }

            saveCanonicalApplication(message, app);
            const autoRoute = isAutoOfficeRoutingSource(message);
            if (autoRoute && !parsedOffice && (!app.officeName || !app.target)) {
                const autoOffice = applicationOfficeForMessage(message, text);
                if (autoOffice) {
                    app.officeName = autoOffice.name;
                    app.target = autoOffice.number;
                    app.officeId = autoOffice.id;
                }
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
            if (!app.documentDeadlineAt) app.documentDeadlineAt = Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 180000);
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
                    for (const item of getApplicationBatch(app).items) {
                        await enrichApplicationFromDocument(app, item.message);
                    }
                    saveCanonicalApplication(message, app);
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
                await enrichApplicationFromDocument(app, message);
                saveCanonicalApplication(message, app);
                if (queueApplicationDocument(app, message)) await processApplicationBatch(app);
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
                        await enrichApplicationFromDocument(app, message);
                        if (queueApplicationDocument(app, message)) await processApplicationBatch(app);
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

            // A document arriving after the 3-minute window belongs to no active
            // application. Do NOT hold it as a pre-application document, because that
            // would incorrectly attach it to a later Application Number.
            if (activeApps.some(app => String(app.status || '') === 'document_window_expired')) {
                console.log(`⌛ DOCUMENT IGNORED → APPLICATION DOCUMENT WINDOW EXPIRED`);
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
            const selectedOffice = findOffice(text, { allowShort: true });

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
                const candidateDate = extractBirthDate(text);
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
                if (!app.documentDeadlineAt) app.documentDeadlineAt = Date.now() + (config.APPLICATION_DOCUMENT_WINDOW_MS || 180000);
                app.status = 'waiting_document';

                if (!app.applicationReceivedSent) {
                    app.applicationReceivedSent = true;
                    await sendApplicationReceived(message, app);
                }
                saveCanonicalApplication(message, app);

                discardPreApplicationDocuments(message, 'fields_completed');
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

async function routeIncomingEvent(message, source) {
    try {
        if (!message) return;
        // /make is a personal/customer workflow and must work even when the
        // sender is not in a configured work group. Deduplicate BEFORE awaiting
        // the async handler because both message_create and message can deliver
        // the same WhatsApp message.
        const makeText = cleanText(message.body || '');
        const makeKeyValue = makeKey(message);
        const hasActiveMakeSession = !message.fromMe && makeSessions.has(makeKeyValue);
        const isMakeCommand = /^(?:\/make|\/মেইক)\s*$/iu.test(makeText);
        if (!message.fromMe && (isMakeCommand || hasActiveMakeSession) && isDuplicateMakeMessage(message)) {
            console.log(`↩️ Duplicate Make message ignored (${source})`);
            return;
        }
        if (await handleMakeCommand(message)) return;
        // Hard gate for ordinary/unconfigured groups.
        if (!isConfiguredGroupMessage(message)) return;

        ensureSerializedMessageId(message);

        const key = incomingMessageKey(message);
        if (!message.fromMe && handledIncomingMessageIds.has(key)) {
            console.log(`↩️ Duplicate incoming message ignored (${source}) → ${key}`);
            return;
        }
        if (!message.fromMe) {
            handledIncomingMessageIds.add(key);
            if (handledIncomingMessageIds.size > 5000) {
                const first = handledIncomingMessageIds.values().next().value;
                if (first) handledIncomingMessageIds.delete(first);
            }
        }
        await handleIncomingMessage(message);
    } catch (e) {
        console.log(`❌ Incoming event bridge error (${source}):`, e?.message || e);
    }
}

client.on('message_create', message => {
    // Log first and let routeIncomingEvent decide whether the message is allowed.
    // This is required for personal /make messages: message_create can fire for
    // personal chats, and the old early group gate silently dropped them before
    // /make had a chance to handle the message.
    console.log(`📝 message_create → From=${message?.from} FromMe=${message?.fromMe}`);
    routeIncomingEvent(message, 'message_create').catch(e => {
        console.log(`❌ message_create route error: ${e?.message || e}`);
    });
});

// Do not register a second `message` route here. In current WhatsApp Web 2.3000.x,
// both `message_create` and `message` can represent the same incoming message.
// `message_create` is already used above and is sufficient for this bot; keeping
// a second route can win the dedupe race and silently consume the real message.


client.on('loading_screen', (percent, message) => {
    console.log(`⏳ WhatsApp loading: ${percent}%${message ? ` → ${message}` : ''}`);
});

client.on('change_state', state => {
    console.log(`🔄 WhatsApp state: ${state}`);
});

// ============================================================
// START
// ============================================================

console.log('\n==========================================');
console.log('🚀 Starting NORMAL WhatsApp Forward Bot');
console.log('==========================================\n');

client.initialize().catch(error => {
    console.log('❌ WhatsApp initialize error:', error.message);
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
    missingApplicationFields
};
