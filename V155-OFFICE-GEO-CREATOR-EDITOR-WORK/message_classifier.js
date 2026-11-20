'use strict';

const fs = require('fs');
const path = require('path');

const packagedLibrary=path.join(__dirname,'data','message_pattern_library.json');
const DEFAULT_LIBRARY = process.env.MESSAGE_PATTERN_LIBRARY_FILE || (fs.existsSync(packagedLibrary)?packagedLibrary:path.join(__dirname,'message_pattern_library.json'));
let cached = null;

function loadPatternLibrary(file = DEFAULT_LIBRARY) {
    if (cached && cached.file === file) return cached.data;
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    cached = { file, data };
    return data;
}

function normalizeDigits(text) {
    const bn = '০১২৩৪৫৬৭৮৯';
    return String(text || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));
}

function clean(text) {
    return normalizeDigits(text)
        .toLowerCase()
        .replace(/[\u200B-\u200D\uFEFF]/g, ' ')
        .replace(/[‐‑‒–—]/g, '-')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripForComparison(text) {
    return clean(text)
        .replace(/[★✴️♦️🗣️🔹🔸▶️➡️⬇️↓↑`*_~]/gu, ' ')
        .replace(/[^\u0980-\u09ffa-z0-9\s:/.-]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function applicationNumbers(text) {
    const t = normalizeDigits(text);
    return [...t.matchAll(/(?<!\d)2\d{8}(?!\d)/g)].map(m => m[0]);
}

function hasApplicationNumber(text) {
    return applicationNumbers(text).length > 0;
}

function hasDate(text) {
    const t = normalizeDigits(text);
    return /\b(?:19|20)\d{2}[./-]\d{1,2}[./-]\d{1,2}\b/.test(t) ||
        /\b\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2}\b/.test(t) ||
        /\b\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+(?:19|20)\d{2}\b/i.test(t) ||
        /\b\d{1,2}\s+(?:জানুয়ারি|জানুয়ারি|ফেব্রুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর)\s+(?:19|20)\d{2}\b/.test(t);
}

function hasStrongApplicationLabel(text, aliases) {
    const t = stripForComparison(text);
    const generic = [
        'আবেদন নম্বর','আবেদনপত্র নম্বর','আবেদন নং','application number','application no','application id','application number :','আবেদন আইডি'
    ];
    return [...(aliases || []), ...generic].some(a => t.includes(clean(a)));
}

function hasNameContext(text, aliases) {
    const t = stripForComparison(text);
    const nameLabels = [...(aliases || []), 'নাম', 'name', 'নাম বাংলায়', 'নাম বাংলায়', 'name english', 'ইংরেজি নাম'];
    if (nameLabels.some(a => t.includes(clean(a)))) return true;
    // Real history also contains free-form lines: application number, name, DOB, office.
    // Consider a non-label textual line near the application number + date as name context.
    const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const numIdx = lines.findIndex(x => /(?<!\d)2\d{8}(?!\d)/.test(normalizeDigits(x)));
    if (numIdx >= 0) {
        const window = lines.slice(Math.max(0, numIdx - 1), numIdx + 4).join(' ');
        if (hasDate(window) && /[A-Za-z\u0980-\u09FF]{2,}/.test(window.replace(/(?:আবেদন|application|number|নম্বর|date|জন্ম|office|zon|zone)/ig,''))) return true;
    }
    return false;
}

function markerCount(text, aliases) {
    const t = stripForComparison(text);
    let count = 0;
    for (const alias of aliases || []) {
        if (t.includes(clean(alias))) count++;
    }
    return count;
}

function tokenSet(text) {
    return new Set(stripForComparison(text).split(/\s+/).filter(x => x.length >= 2));
}

function exampleSimilarity(text, example) {
    const a = tokenSet(text);
    const b = tokenSet(example);
    if (!a.size || !b.size) return 0;
    let hit = 0;
    for (const token of a) if (b.has(token)) hit++;
    return hit / Math.sqrt(a.size * b.size);
}

function looksLikeFormatContext(text, formatAliases) {
    const t = stripForComparison(text);
    const fields = [
        /(?:নাম|name)\s*[:ঃ=]/i,
        /(?:জন্ম\s*তারিখ|date\s*of\s*birth|dob)\s*[:ঃ=\-]/i,
        /(?:পিতার|father|বাবার)\s*(?:নাম|information|তথ্য)?/i,
        /(?:মাতার|mother|মায়ের|মায়ের)\s*(?:নাম|information|তথ্য)?/i,
        /(?:লিঙ্গ|gender|sex)\s*[:ঃ=]/i,
        /(?:জন্মস্থান|birth\s*place)\s*[:ঃ=]/i,
        /(?:ঠিকানা|address|গ্রাম|village|post\s*office|উপজেলা|district)\s*[:ঃ=]/i,
        /(?:কত\s*তম\s*সন্তান|child\s*order|সন্তান\s*নং)/i,
        /(?:নতুন\s*নিবন্ধনের\s*তথ্য|জন্ম\s*নিবন্ধনের\s*জন্য\s*চাহিত\s*তথ্য|birth\s*registration)/i
    ];
    let hits = fields.filter(re => re.test(t)).length;
    hits += Math.min(3, markerCount(text, formatAliases));
    return hits >= 4;
}

function classifyText(text, options = {}) {
    const raw = String(text || '').trim();
    const lib = loadPatternLibrary(options.libraryFile || DEFAULT_LIBRARY);
    if (!raw) return { type: 'ordinary_text', confidence: 0, reasons: [] };

    const normalized = stripForComparison(raw);
    const appNums = applicationNumbers(raw);
    const appNumber = appNums.length > 0;
    const date = hasDate(raw);
    const appAliases = lib.aliases?.application_number || [];
    const nameAliases = lib.aliases?.name || [];
    const officeAliases = lib.aliases?.office || [];
    const formatAliases = lib.aliases?.format_markers || [];

    const appLabel = hasStrongApplicationLabel(raw, appAliases) ? 1 : 0;
    const nameContext = hasNameContext(raw, nameAliases) ? 1 : 0;
    const officeLabel = markerCount(raw, officeAliases);
    const fmtMarkers = markerCount(raw, formatAliases);

    let bestAppExample = 0;
    for (const p of lib.application_patterns || []) {
        bestAppExample = Math.max(bestAppExample, exampleSimilarity(raw, p.text || ''));
        if (bestAppExample >= 0.78) break;
    }

    // A standalone 9-digit token is itself a valid Application Number in the
    // customer workflow. Keep the score high enough that the classifier does
    // not label a plain Application Number as ordinary text. The routing layer
    // still performs the full Application field validation before Office use.
    if (appNumber && appNums.length === 1 && /^\s*2\d{8}\s*$/.test(normalized)) {
        return {
            type: 'application',
            confidence: 0.76,
            applicationNumbers: appNums,
            reasons: ['standalone valid 2xxxxxxxx application number'],
            scores: { application: 0.76, format: 0 }
        };
    }

    // Application needs an actual 9-digit candidate plus context.
    let appScore = 0;
    if (appNumber) appScore += 0.48;
    if (appLabel) appScore += 0.18;
    if (date) appScore += 0.16;
    if (nameContext) appScore += 0.12;
    if (officeLabel > 0) appScore += 0.08;
    appScore = Math.min(1, appScore + bestAppExample * 0.10);

    let formatScore = 0;
    if (date) formatScore += 0.16;
    if (fmtMarkers >= 2) formatScore += 0.18;
    if (fmtMarkers >= 4) formatScore += 0.18;
    if (/(?:পিতার|father|বাবার|মাতার|mother|মায়ের|মায়ের)/i.test(normalized)) formatScore += 0.18;
    if (/(?:লিঙ্গ|gender|sex)/i.test(normalized)) formatScore += 0.08;
    if (/(?:গ্রাম|village|post office|উপজেলা|district|বিভাগ|division|ঠিকানা|address)/i.test(normalized)) formatScore += 0.08;
    if (/(?:নতুন নিবন্ধনের তথ্য|জন্ম নিবন্ধনের জন্য চাহিত তথ্য|birth registration)/i.test(normalized)) formatScore += 0.18;
    let bestFormatExample = 0;
    for (const p of lib.format_patterns || []) {
        bestFormatExample = Math.max(bestFormatExample, exampleSimilarity(raw, p.text || ''));
        if (bestFormatExample >= 0.78) break;
    }
    formatScore = Math.min(1, formatScore + bestFormatExample * 0.16);

    const threshold = lib.thresholds || {};
    const appMin = Number(threshold.application_min_score || 0.72);
    const fmtMin = Number(threshold.format_min_score || 0.60);

    if (appNumber && appScore >= appMin) {
        return {
            type: 'application', confidence: Math.min(0.99, appScore),
            applicationNumbers: appNums,
            reasons: ['valid 2xxxxxxxx application number', appLabel ? 'application label' : null, date ? 'birth date' : null, nameContext ? 'name context' : null, officeLabel ? 'office marker' : null].filter(Boolean),
            scores: { application: appScore, format: formatScore }
        };
    }

    // A strong Format must not contain an Application Number.
    if (!appNumber && (formatScore >= fmtMin || looksLikeFormatContext(raw, formatAliases))) {
        return {
            type: 'format', confidence: Math.min(0.99, Math.max(formatScore, 0.74)),
            reasons: ['birth-registration format structure'],
            scores: { application: appScore, format: formatScore }
        };
    }

    return {
        type: 'ordinary_text', confidence: Math.max(appScore, formatScore),
        reasons: [], scores: { application: appScore, format: formatScore }
    };
}

function isAllowedDocumentMedia(message) {
    if (!message?.hasMedia) return false;
    const mime = String(message?.mimetype || '').toLowerCase();
    const type = String(message?.type || '').toLowerCase();
    return type === 'image' || mime.startsWith('image/') || type === 'document' || mime === 'application/pdf' || mime.endsWith('/pdf');
}

function classifyMessage(message, options = {}) {
    // Actual WhatsApp media payload is authoritative as DOCUMENT.
    // A filename typed as text is NOT a document.
    if (message?.hasMedia) {
        const allowed = isAllowedDocumentMedia(message);
        return {
            type: allowed ? 'document' : 'unsupported_media',
            confidence: allowed ? 0.99 : 0.95,
            reasons: [allowed ? 'actual WhatsApp image/PDF media payload' : 'unsupported media type']
        };
    }
    return classifyText(message?.body || '', options);
}

module.exports = { loadPatternLibrary, classifyText, classifyMessage, isAllowedDocumentMedia, hasApplicationNumber, applicationNumbers, hasDate };
