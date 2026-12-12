const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function resolveCommand(configured, candidates) {
    const wanted = String(configured || '').trim();
    const all = [];
    if (wanted) all.push(wanted);
    for (const c of candidates || []) if (c && !all.includes(c)) all.push(c);
    for (const c of all) {
        if (path.isAbsolute(c) && fs.existsSync(c)) return c;
        if (!path.isAbsolute(c)) {
            const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
            for (const dir of pathDirs) {
                const full = path.join(dir, c);
                if (fs.existsSync(full)) return full;
                if (process.platform === 'win32' && fs.existsSync(`${full}.exe`)) return `${full}.exe`;
            }
        }
        if (fs.existsSync(c)) return c;
    }
    return wanted || all[0] || '';
}

function resolveTesseract(config) {
    return resolveCommand(config.TESSERACT_COMMAND, [
        'tesseract',
        'C:\\Program Files\\Tesseract-OCR\\tesseract.exe',
        'C:\\Program Files (x86)\\Tesseract-OCR\\tesseract.exe'
    ]);
}

function resolvePdfToText(config) {
    return resolveCommand(config.PDFTOTEXT_COMMAND, [
        'pdftotext',
        'C:\\Program Files\\poppler\\Library\\bin\\pdftotext.exe',
        'C:\\Program Files\\poppler\\bin\\pdftotext.exe'
    ]);
}

function resolvePdfToPpm(config) {
    return resolveCommand(config.PDFTOPPM_COMMAND, [
        'pdftoppm',
        'C:\\Program Files\\poppler\\Library\\bin\\pdftoppm.exe',
        'C:\\Program Files\\poppler\\bin\\pdftoppm.exe'
    ]);
}

function detectMediaFormat(media) {
    if (!media?.data) return '';
    const mime = String(media.mimetype || '').toLowerCase().split(';')[0].trim();
    let bytes;
    try { bytes = Buffer.isBuffer(media.data) ? media.data : Buffer.from(String(media.data).replace(/^data:[^,]*,/, ''), 'base64'); }
    catch { return ''; }
    if (bytes.length < 4) return '';
    // Trust file signatures, not the WhatsApp MIME label alone. This prevents
    // audio/voice-note payloads (e.g. OggS) from reaching Tesseract as images.
    if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
    if (bytes[0] === 0x89 && bytes.subarray(1, 4).toString('ascii') === 'PNG') return 'png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
    if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
    if (bytes.subarray(0, 3).toString('ascii') === 'GIF') return 'gif';
    if (bytes.subarray(0, 2).toString('ascii') === 'BM') return 'bmp';
    if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
        (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)) return 'tiff';
    return '';
}

function isPdfMime(media) {
    return detectMediaFormat(media) === 'pdf';
}

const BANGLA_MONTHS = {
    'জানুয়ারি': 1, 'জানুয়ারি': 1, 'জানুয়ারী': 1, 'জানুয়ারী': 1,
    'ফেব্রুয়ারি': 2, 'ফেব্রুয়ারি': 2, 'ফেব্রুয়ারী': 2, 'ফেব্রুয়ারী': 2,
    'মার্চ': 3, 'এপ্রিল': 4, 'মে': 5, 'জুন': 6, 'জুলাই': 7,
    'আগস্ট': 8, 'অগাস্ট': 8, 'সেপ্টেম্বর': 9, 'সেপ্টেম্বার': 9,
    'অক্টোবর': 10, 'নভেম্বর': 11, 'ডিসেম্বর': 12
};

const ENGLISH_MONTHS = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
    jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8,
    sep: 9, sept: 9, oct: 10, nov: 11, dec: 12
};

function digits(text) {
    const bn = '০১২৩৪৫৬৭৮৯';
    return String(text || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));
}

function textNorm(text) {
    return digits(text)
        .toLowerCase()
        .replace(/[‐‑‒–—]/g, '-')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripNamePrefixes(raw) {
    return digits(String(raw || ''))
        .normalize('NFC')
        .toLowerCase()
        .replace(/[.,:;()()[]{}'"`’‘“”]/g, ' ')
        .replace(/[‐‑‒–—-]/g, ' ')
        .replace(/(?:^|\s)(মোসাঃ?|মোসা|মোঃ|মো\.?|মুহাম্মদ|মোহাম্মদ|শেখ|জনাব|বেগম|মিসেস|মিস)(?=\s|$)/g, ' ')
        .replace(/\b(md|md\.|mohd|mohammad|mohammed|m\.?d|mst|most|mosammat|sheikh|shaikh|sk|mr|mrs|miss|ms)\b/g, ' ')
        .replace(/[^\u0980-\u09ffa-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function nameNorm(text) {
    return stripNamePrefixes(text);
}

function compactNameKey(text) {
    return stripNamePrefixes(text).replace(/\s+/g, '');
}

function isUsableName(name) {
    const n = String(name || '').trim();
    return n.length >= 2 &&
        /[\u0980-\u09ffA-Za-z]/.test(n) &&
        !/^(name|mother|father|nationality|sex|gender|address|date)$/i.test(n);
}

function validDate(day, month, year) {
    day = Number(digits(day));
    month = Number(month);
    year = Number(digits(year));
    if (!day || !month || !year || year < 1800 || year > 2200 || day > 31 || month > 12) return null;
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}

function monthNumber(name) {
    const n = nameNorm(name);
    return ENGLISH_MONTHS[n] || BANGLA_MONTHS[n] || null;
}

const NON_DOB_DATE_CONTEXT_RE = /(?:date\s*of\s*issuance|issuance\s*date|\bissuance\b|\bissue\b|date\s*of\s*registration|registration\s*date|\bregistration\b|ইস্যু(?:\s*তারিখ|\s*এর\s*তারিখ)?|নিবন্ধন(?:\s*তারিখ|\s*এর\s*তারিখ)?)/i;
const DOB_LABEL_RE = /(?:date\s*of\s*birth|\bdob\b|birth\s*date|জন্ম\s*তারিখ|জন্মতারিখ)/i;

function isNonDobDateText(line = '') {
    const dLine = digits(String(line || ''));
    return NON_DOB_DATE_CONTEXT_RE.test(dLine) && !DOB_LABEL_RE.test(dLine);
}

function stripNonDobDateLines(text = '') {
    return String(text || '')
        .split(/\r?\n/)
        .filter(line => !isNonDobDateText(line))
        .join('\n');
}

function extractBirthDateFromText(text) {
    const rawLines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);

    // 1. Prioritize lines explicitly mentioning Date of Birth / DOB / জন্ম তারিখ
    for (const line of rawLines) {
        if (DOB_LABEL_RE.test(digits(line))) {
            const direct = normalizeBirthDate(line);
            if (direct) return direct;
        }
    }

    // 2. Filter out Issuance / Registration lines and check remaining lines
    const cleanedLines = rawLines.filter(line => !isNonDobDateText(line));
    for (const line of cleanedLines) {
        const direct = normalizeBirthDate(line);
        if (direct) return direct;
    }

    return null;
}

function normalizeBirthDate(value) {
    const raw = String(value || '').trim();
    if (!raw || isNonDobDateText(raw)) return null;

    const t = digits(raw)
        .replace(/,/g, ' ')
        .replace(/\b(?:date\s*of\s*birth|dob|birth\s*date|জন্ম\s*তারিখ|জন্মতারিখ)\s*[:：=]?\s*/ig, '')
        .replace(/\s+/g, ' ')
        .trim();

    let m = t.match(/\b((?:18|19|20|21)\d{2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\b/);
    if (m) return validDate(m[3], m[2], m[1]);

    m = t.match(/\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*((?:18|19|20|21)\d{2})\b/);
    if (m) return validDate(m[1], m[2], m[3]);

    m = t.match(/\b(\d{1,2})\s+([A-Za-z\u0980-\u09ff]+)\s+((?:18|19|20|21)\d{2})\b/i);
    if (m) {
        const month = monthNumber(m[2]);
        if (month) return validDate(m[1], month, m[3]);
    }

    m = t.match(/\b([A-Za-z\u0980-\u09ff]+)\s+(\d{1,2})\s*,?\s*((?:18|19|20|21)\d{2})\b/i);
    if (m) {
        const month = monthNumber(m[1]);
        if (month) return validDate(m[2], month, m[3]);
    }

    m = t.match(/\b((?:18|19|20|21)\d{2})\s+([A-Za-z\u0980-\u09ff]+)\s+(\d{1,2})\b/i);
    if (m) {
        const month = monthNumber(m[2]);
        if (month) return validDate(m[3], month, m[1]);
    }

    return null;
}

function normalizeBirthDateVariants(value) {
    const raw = String(value || '').trim();
    const variants = new Set();
    const canonical = normalizeBirthDate(raw);
    if (canonical) variants.add(canonical);

    // Customer-entered numeric dates may be written DD/MM/YYYY or MM/DD/YYYY.
    // Keep both interpretations when both day/month values are valid, so an
    // Office document's unambiguous normal DD/MM/YYYY date can select the
    // correct interpretation later.
    const t = digits(raw).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    let m = t.match(/\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*((?:18|19|20|21)\d{2})\b/);
    if (m) {
        const a = Number(m[1]), b = Number(m[2]), y = Number(m[3]);
        const first = validDate(a, b, y);
        const reversed = validDate(b, a, y);
        if (first) variants.add(first);
        if (reversed) variants.add(reversed);
    }
    return [...variants];
}

function extractBirthRegistrationNumber(text) {
    const m = digits(text).match(/(?<!\d)\d{17}(?!\d)/g);
    return m && m[0] ? m[0] : null;
}

function extractNamesFromOCR(text) {
    const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const out = [];

    const push = value => {
        const v = String(value || '').replace(/[=\-_.:ঃ/\\|]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!isUsableName(v)) return;
        if (/[\u0980-\u09ff]/.test(v) && !/[A-Za-z]{3,}/.test(v)) {
            const bnWords = v.split(/\s+/).filter(Boolean);
            const bnLetters = v.replace(/\s+/g, '').length;
            const shortCnt = bnWords.filter(w => w.length <= 2).length;
            if (bnLetters < 5 || bnWords.length < 2 || shortCnt === bnWords.length || (bnWords.length >= 3 && shortCnt >= Math.ceil(bnWords.length * 0.6))) return;
        }
        if (!out.some(x => nameNorm(x) === nameNorm(v))) out.push(v);
    };

    for (const line of lines) {
        let m = line.match(/(?:^|[\s:ঃ])(?:নাম(?:\s*বাংলায়|\s*বাংলায়|\s*বাংলা)?|name|child'?s\s+name)\s*[:ঃ=]\s*([^|]+)/i);
        if (m) {
            const value = m[1].split(/\b(?:mother|father|nationality|sex|gender)\b/i)[0];
            push(value);
        }

        // Common certificate OCR: "মোঃ ... Name : Md ..."
        m = line.match(/([\u0980-\u09ff][\u0980-\u09ff\s।.]{2,})\s+\bName\s*[:ঃ=]/i);
        if (m) push(m[1]);

        // Bangla name-like fragment on a line that is not a parent/field label.
        if (/[\u0980-\u09ff]/.test(line) &&
            !/(mother|father|nationality|sex|gender|address|birth|date|জন্মস্থান|জাতীয়তা|পিতা|মাতা|লিঙ্গ)/i.test(line)) {
            const bn = line.match(/([\u0980-\u09ff][\u0980-\u09ff\s।.]{2,})/);
            if (bn) push(bn[1]);
        }
    }

    return out.slice(0, 8);
}

function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a) return b.length;
    if (!b) return a.length;
    let prev = Array.from({length: b.length + 1}, (_, i) => i);
    let cur = new Array(b.length + 1);

    for (let i = 1; i <= a.length; i++) {
        cur[0] = i;
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(
                cur[j-1] + 1,
                prev[j] + 1,
                prev[j-1] + (a[i-1] === b[j-1] ? 0 : 1)
            );
        }
        [prev, cur] = [cur, prev];
    }
    return prev[b.length];
}

const BANGLA_TO_LATIN = {
    'অ':'o','আ':'a','ই':'i','ঈ':'i','উ':'u','ঊ':'u','ঋ':'ri','এ':'e','ঐ':'oi','ও':'o','ঔ':'ou',
    'ক':'k','খ':'kh','গ':'g','ঘ':'gh','ঙ':'ng','চ':'ch','ছ':'chh','জ':'j','ঝ':'jh','ঞ':'n',
    'ট':'t','ঠ':'th','ড':'d','ঢ':'dh','ণ':'n','ত':'t','থ':'th','দ':'d','ধ':'dh','ন':'n',
    'প':'p','ফ':'f','ব':'b','ভ':'bh','ম':'m','য':'j','র':'r','ল':'l','শ':'sh','ষ':'sh','স':'s','হ':'h',
    'ড়':'r','ঢ়':'rh','য়':'y','ৎ':'t','ং':'ng','ঃ':'h','ঁ':'n','্':'',
    'া':'a','ি':'i','ী':'i','ু':'u','ূ':'u','ৃ':'ri','ে':'e','ৈ':'oi','ো':'o','ৌ':'ou'
};

function transliterateBangla(value) {
    const text = String(value || '').normalize('NFC');
    let out = '';
    for (const ch of text) out += Object.prototype.hasOwnProperty.call(BANGLA_TO_LATIN, ch) ? BANGLA_TO_LATIN[ch] : ch;
    return out
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function baseSimilarity(x, y) {
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.includes(y) || y.includes(x)) {
        return Math.min(0.99, Math.min(x.length, y.length) / Math.max(x.length, y.length) + 0.18);
    }
    return Math.max(0, 1 - levenshtein(x, y) / Math.max(x.length, y.length));
}

function similarity(a, b) {
    const x = nameNorm(a);
    const y = nameNorm(b);
    const cx = compactNameKey(a);
    const cy = compactNameKey(b);
    if (!x || !y) return 0;
    const direct = Math.max(baseSimilarity(x, y), baseSimilarity(cx, cy));
    const rx = transliterateBangla(x);
    const ry = transliterateBangla(y);
    const rcx = transliterateBangla(cx);
    const rcy = transliterateBangla(cy);
    const romanized = Math.max(
        rx && ry ? baseSimilarity(rx, ry) : 0,
        rcx && rcy ? baseSimilarity(rcx, rcy) : 0
    );
    return Math.max(direct, romanized);
}

function tokenSimilarity(a, b) {
    const aa = nameNorm(a).split(/\s+/).filter(Boolean);
    const bb = nameNorm(b).split(/\s+/).filter(Boolean);
    if (!aa.length || !bb.length) return 0;

    let total = 0;
    const used = new Set();

    for (const x of aa) {
        let best = 0, idx = -1;
        bb.forEach((y, i) => {
            if (used.has(i)) return;
            const s = similarity(x, y);
            if (s > best) { best = s; idx = i; }
        });
        if (best >= 0.72) {
            total += best;
            used.add(idx);
        }
    }

    return (total / aa.length) * 0.65 + (total / bb.length) * 0.35;
}

function appNameCandidates(app) {
    return [...new Set([
        ...(Array.isArray(app.nameCandidates) ? app.nameCandidates : []),
        app.nameBn, app.nameEn, app.name
    ].filter(isUsableName))];
}

function nameScore(ocrNames, app) {
    let best = 0;
    for (const ocrName of ocrNames || []) {
        for (const appName of appNameCandidates(app)) {
            best = Math.max(best, similarity(ocrName, appName), tokenSimilarity(ocrName, appName));
        }
    }
    return Math.min(1, best);
}

async function runOCR(media, config) {
    if (!media || !media.data) return '';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-office-ocr-'));
    const format = detectMediaFormat(media);
    if (!['png','webp','jpg','gif','bmp','tiff'].includes(format)) return '';
    const ext = format === 'tiff' ? '.tif' : `.${format}`;
    const input = path.join(dir, `input${ext}`);
    const configuredLang = (config.OCR_LANGUAGES || 'eng+ben').replace(/\s+/g, '');
    const languages = [...new Set([configuredLang, 'eng'].filter(Boolean))];

    try {
        fs.writeFileSync(input, Buffer.from(media.data, 'base64'));
        const psms = [...new Set([Number(config.OCR_PSM || 6), 11, 12]
            .filter(n => Number.isFinite(n) && n >= 3 && n <= 13))];
        const texts = [];
        for (const language of languages) {
            for (const psm of psms) {
                const outBase = path.join(dir, `ocr-${language.replace(/[^a-z0-9+]/gi, '_')}-${psm}`);
                try {
                    await execFileAsync(resolveTesseract(config), [input, outBase, '-l', language, '--psm', String(psm)], {
                        timeout: Number(config.OCR_TIMEOUT_MS || 60000),
                        maxBuffer: 4 * 1024 * 1024
                    });
                    const txt = `${outBase}.txt`;
                    if (fs.existsSync(txt)) {
                        const value = fs.readFileSync(txt, 'utf8').trim();
                        if (value) texts.push(value);
                    }
                } catch (e) {
                    console.log(`⚠️ OCR ${language} PSM ${psm} failed: ${e.message}`);
                }
            }
            if (language !== 'eng' && texts.length && scoreOCRTextQuality(texts.join('\n')) >= 4) break;
        }
        return texts.join('\n');
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

async function extractPdfText(media, config = {}) {
    if (!media || !media.data) return '';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-office-pdf-'));
    const input = path.join(dir, 'input.pdf');
    try {
        fs.writeFileSync(input, Buffer.from(media.data, 'base64'));
        const command = resolvePdfToText(config);
        const { stdout } = await execFileAsync(command, ['-layout', input, '-'], {
            timeout: Number(config.PDF_TEXT_TIMEOUT_MS || 30000),
            maxBuffer: 8 * 1024 * 1024
        });
        return String(stdout || '');
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

function scoreOCRTextQuality(text) {
    const value = String(text || '');
    if (!value.trim()) return 0;
    let score = 0;
    if (extractBirthRegistrationNumber(value)) score += 5;
    if (normalizeBirthDate(value)) score += 4;
    score += Math.min(4, extractNamesFromOCR(value).length);
    return score;
}

async function analyzeScannedPdf(media, config) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-office-pdf-ocr-'));
    const input = path.join(dir, 'input.pdf');
    try {
        fs.writeFileSync(input, Buffer.from(media.data, 'base64'));
        const outBase = path.join(dir, 'page');
        const dpi = Number(config.PDF_OCR_DPI || 250);
        const maxPages = Math.max(1, Math.min(12, Number(config.PDF_OCR_MAX_PAGES || 6)));

        // Render every page up to the configured limit. The old implementation
        // used -singlefile and therefore OCR'd page 1 only, which loses DOB/name
        // when the identifying fields are on a later page.
        await execFileAsync(resolvePdfToPpm(config), [
            '-f', '1', '-l', String(maxPages), '-png', '-r', String(dpi), input,
            path.join(dir, 'page')
        ], {
            timeout: Number(config.PDF_RENDER_TIMEOUT_MS || 120000),
            maxBuffer: 4 * 1024 * 1024
        });

        const files = fs.readdirSync(dir)
            .filter(name => /^page-\d+\.png$/i.test(name))
            .sort((a, b) => Number(a.match(/(\d+)/)?.[1] || 0) - Number(b.match(/(\d+)/)?.[1] || 0));

        const pageTexts = [];
        for (const file of files) {
            const png = path.join(dir, file);
            const pngMedia = {
                data: fs.readFileSync(png).toString('base64'),
                mimetype: 'image/png'
            };
            const text = await runOCR(pngMedia, config);
            if (text.trim()) pageTexts.push(text);
        }
        return pageTexts.join('\n');
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

async function analyzeMedia(media, config = {}) {
    if (!media || !media.data) return { kind: 'unknown', rawText: '', birthDate: null, names: [], birthRegistrationNumber: null };
    const format = detectMediaFormat(media);
    if (!format) {
        const mime = String(media.mimetype || 'unknown');
        console.log(`⏭️ OFFICE OCR skipped: unsupported/non-image media (${mime}); Tesseract was not called`);
        return { kind: 'unsupported', rawText: '', birthDate: null, names: [], birthRegistrationNumber: null };
    }
    if (format === 'pdf') {
        let rawText = '';
        try { rawText = await extractPdfText(media, config); } catch (e) {
            console.log('⚠️ PDF text extraction unavailable:', e.message);
        }

        // Text extraction can return headers/noise from a scanned PDF. Do not
        // treat any non-empty output as success. Prefer it only when it contains
        // useful identity fields; otherwise fall back to page OCR.
        if (scoreOCRTextQuality(rawText) >= 4) {
            return { kind: 'pdf', ...await applyBrnDobNormalization(analyzeOCRText(rawText)) };
        }

        try {
            const ocrText = await analyzeScannedPdf(media, config);
            return { kind: 'pdf', ...await applyBrnDobNormalization(analyzeOCRText([rawText, ocrText].filter(Boolean).join('\n'))) };
        } catch (e) {
            console.log('⚠️ PDF OCR render unavailable:', e.message);
        }
        return { kind: 'pdf', ...await applyBrnDobNormalization(analyzeOCRText(rawText)) };
    }
    const rawText = await runOCR(media, config);
    return { kind: 'image', ...await applyBrnDobNormalization(analyzeOCRText(rawText)) };
}

function chooseMatchMonthYear(info, records, config) {
    if (!info?.birthDate) return { status: 'none', candidates: [] };
    const ym = String(info.birthDate).slice(0, 7);
    const sameMonthYear = records.filter(r => r && normalizeBirthDate(r.birthDate)?.slice(0, 7) === ym);
    if (!sameMonthYear.length) return { status: 'none', candidates: [] };

    const scored = sameMonthYear.map(record => {
        const ns = nameScore(info.names, record);
        const brnExact = !!(info.birthRegistrationNumber && record.birthRegistrationNumber &&
            String(info.birthRegistrationNumber) === String(record.birthRegistrationNumber));
        let score = ns + (brnExact ? 0.15 : 0);
        return { record, nameScore: ns, brnExact, score: Math.min(1, score) };
    }).sort((a,b) => b.score - a.score);

    const threshold = Number(config.OFFICE_MATCH_NAME_THRESHOLD || 0.72);
    const margin = Number(config.OFFICE_MATCH_MIN_MARGIN || 0.10);
    const top = scored[0], second = scored[1];
    if (top.brnExact || (top.nameScore >= threshold && (!second || top.score - second.score >= margin))) {
        return { status: 'matched', match: top, candidates: scored };
    }
    return { status: 'ambiguous', candidates: scored };
}

function analyzeOCRText(text) {
    const date = extractBirthDateFromText(text);
    return {
        rawText: String(text || ''),
        birthDate: date,
        names: extractNamesFromOCR(text),
        birthRegistrationNumber: extractBirthRegistrationNumber(text)
    };
}

// When OCR reads the birth year wrong but the 17-digit BRN is right, override
// the DOB year using the BRN's first 4 digits (birth year). Supports English
// and Bengali digits directly in Node.js (no Python subprocess needed).
function normalizeDobWithBrn(dob, brn) {
    const toAscii = (s = '') => String(s).replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x09e6));
    const rawDob = toAscii(dob || '').trim();
    if (!rawDob) return '';

    const brnDigits = toAscii(brn || '').replace(/\D/g, '');
    const yrMatch = brnDigits.length === 17 ? brnDigits.match(/^(19|20)\d{2}/) : null;

    let day, month, year;
    let mIso = rawDob.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    let mDmy = rawDob.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);

    if (mIso) {
        year = Number(mIso[1]);
        month = Number(mIso[2]);
        day = Number(mIso[3]);
    } else if (mDmy) {
        day = Number(mDmy[1]);
        month = Number(mDmy[2]);
        year = Number(mDmy[3]);
    } else {
        return dob;
    }

    if (yrMatch) {
        year = Number(yrMatch[0]);
        if (day === 29 && month === 2) {
            const isLeap = (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
            day = isLeap ? 29 : 28;
        }
    }

    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        return dob;
    }

    const yyyy = String(year).padStart(4, '0');
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');

    if (mIso) return `${yyyy}-${mm}-${dd}`;
    return `${dd}/${mm}/${yyyy}`;
}

async function applyBrnDobNormalization(result) {
    if (result && result.birthRegistrationNumber && result.birthDate) {
        const normalized = normalizeDobWithBrn(result.birthDate, result.birthRegistrationNumber);
        if (normalized) result.birthDate = normalized;
    }
    return result;
}

function chooseMatch(info, records, config = {}) {
    const actualDobs = normalizeBirthDateVariants(info?.birthDate);
    if (!actualDobs.length) return { status: 'none', candidates: [] };
    const sameDob = records.filter(r => r && normalizeBirthDateVariants(r.birthDate).some(d => actualDobs.includes(d)));
    if (!sameDob.length) return { status: 'none', candidates: [] };

    const newest = new Map();
    for (const r of sameDob) {
        const savedLid = String(r.customerId || '').trim();
        const jid = (savedLid.endsWith('@lid') ? savedLid : String(r.customerChatId || r.customerId || r.applicationNumber || '')).trim();
        if (!jid) continue;
        const old = newest.get(jid);
        if (!old || Number(r.updatedAt || r.createdAt || 0) > Number(old.updatedAt || old.createdAt || 0)) newest.set(jid, r);
    }
    const distinct = [...newest.values()].sort((a, b) => Number(b?.updatedAt || b?.createdAt || 0) - Number(a?.updatedAt || a?.createdAt || 0));
    if (!distinct.length) return { status: 'none', candidates: [] };

    // Single unique customer/ID for this DOB -> match directly
    if (distinct.length === 1) {
        const record = distinct[0];
        return {
            status: 'matched',
            match: { record, score: 1, nameScore: 1 },
            matches: [{ record, score: 1, nameScore: 1 }],
            candidates: [{ record, score: 1, nameScore: 1 }]
        };
    }

    // Multiple IDs match same DOB -> pick one record without blocking/holding
    const names = Array.isArray(info?.names) ? info.names : [];
    const scored = distinct
        .map(record => ({ record, nameScore: names.length ? nameScore(names, record) : 0 }))
        .sort((a, b) => {
            if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
            return Number(b?.record?.updatedAt || b?.record?.createdAt || 0) - Number(a?.record?.updatedAt || a?.record?.createdAt || 0);
        });

    const chosen = scored[0];
    return { status: 'matched', match: chosen, matches: [chosen], candidates: scored };
}

function toMonthDayKey(val) {
    if (!val) return '';
    const norm = normalizeBirthDate(val);
    if (norm && /^\d{4}-\d{2}-\d{2}$/.test(norm)) return norm.slice(5);
    const raw = digits(String(val || '')).trim();
    const m = raw.match(/\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?:\s*[\/.\-]\s*\d{2,4})?\b/);
    if (m) {
        const a = Number(m[1]), b = Number(m[2]);
        if (a >= 1 && a <= 31 && b >= 1 && b <= 12) return `${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
        if (b >= 1 && b <= 31 && a >= 1 && a <= 12) return `${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    }
    return '';
}

function chooseMatchDayMonth(info, records, config = {}) {
    const rawDob = info?.birthDate || info?.rawText || '';
    const mdKey = toMonthDayKey(rawDob);
    if (!mdKey) return { status: 'none', candidates: [] };
    const sameMd = (Array.isArray(records) ? records : []).filter(r => r && toMonthDayKey(r.birthDate) === mdKey);
    if (!sameMd.length) return { status: 'none', candidates: [] };

    const newest = new Map();
    for (const r of sameMd) {
        const jid = String(r.customerChatId || r.customerId || r.applicationNumber || '').trim();
        if (!jid) continue;
        const old = newest.get(jid);
        if (!old || Number(r.updatedAt || r.createdAt || 0) > Number(old.updatedAt || old.createdAt || 0)) newest.set(jid, r);
    }
    const distinct = [...newest.values()].sort((a, b) => Number(b?.updatedAt || b?.createdAt || 0) - Number(a?.updatedAt || a?.createdAt || 0));
    if (!distinct.length) return { status: 'none', candidates: [] };

    const names = Array.isArray(info?.names) ? info.names : [];
    const scored = distinct
        .map(record => ({ record, nameScore: names.length ? nameScore(names, record) : 0 }))
        .sort((a, b) => {
            if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
            return Number(b?.record?.updatedAt || b?.record?.createdAt || 0) - Number(a?.record?.updatedAt || a?.record?.createdAt || 0);
        });
    const chosen = scored[0];
    return { status: 'matched', match: chosen, matches: [chosen], candidates: scored, matchedDayMonth: mdKey };
}

function chooseMatchByDob(info, records, config = {}) {
    return chooseMatch(info, records, config);
}

module.exports = {
    normalizeBirthDate,
    normalizeBirthDateVariants,
    extractBirthRegistrationNumber,
    extractNamesFromOCR,
    runOCR,
    analyzeOCRText,
    chooseMatch,
    chooseMatchByDob,
    chooseMatchDayMonth,
    toMonthDayKey,
    chooseMatchMonthYear,
    nameScore,
    extractPdfText,
    analyzeMedia,
    normalizeDobWithBrn,
    applyBrnDobNormalization
};
