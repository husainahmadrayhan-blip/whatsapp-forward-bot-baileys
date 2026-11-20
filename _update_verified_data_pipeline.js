const fs = require('fs');
const p = 'C:\\projacts\\whatsapp-forward-bot-baileys\\index.js';
let s = fs.readFileSync(p, 'utf8');

const valStart = s.indexOf('function validateMakeVerifiedData(data, session){');
const valEnd = s.indexOf('\nfunction removeInvalidMakeWard(', valStart);
if (valStart === -1 || valEnd === -1) throw new Error('validateMakeVerifiedData block not found');

const newValidateAndHelper = `function extractVerifiedResultObject(rawPayload) {
    if (!rawPayload || typeof rawPayload !== 'object') return {};
    const inner = rawPayload.data;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        const hasInnerFields =
            Array.isArray(inner.allFields) ||
            'nameBn' in inner ||
            'nameEn' in inner ||
            'fatherBn' in inner ||
            'fatherEn' in inner ||
            'motherBn' in inner ||
            'motherEn' in inner ||
            'registrationOffice' in inner ||
            'brn' in inner;
        if (hasInnerFields || 'ok' in rawPayload || 'verifiedScreenshot' in rawPayload) {
            return inner;
        }
    }
    return rawPayload;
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
    const hasAllFields = Array.isArray(d.allFields) && d.allFields.length > 0;
    const hasCore = Boolean(
        String(d.nameBn || '').trim() ||
        String(d.nameEn || '').trim() ||
        String(d.fatherBn || '').trim() ||
        String(d.fatherEn || '').trim() ||
        String(d.motherBn || '').trim() ||
        String(d.motherEn || '').trim() ||
        String(d.registrationOffice || '').trim() ||
        String(d.registerOfficeLocation || '').trim()
    );
    if (hasAllFields || hasCore) return { ok: true, missing: [] };
    return { ok: false, missing: ['BDRIS online result data'] };
}`;

s = s.slice(0, valStart) + newValidateAndHelper + s.slice(valEnd);

const pdfStart = s.indexOf('async function makeGeneratePDF(session, addressBn, addressEn) {');
const pdfEnd = s.indexOf('\n        const makePdfPageUrl = ', pdfStart);
if (pdfStart === -1 || pdfEnd === -1) throw new Error('makeGeneratePDF top block not found');

const newPdfTop = `async function makeGeneratePDF(session, addressBn, addressEn) {
    if (!String(addressBn||'').trim() || !String(addressEn||'').trim()) throw new Error('স্থায়ী ঠিকানার বাংলা ও English দুই লাইন ব্যবহারকারীর কাছ থেকে পাওয়া যায়নি।');
    const verifiedSourceObj = session?.verifiedData || session?.data || null;
    const data = verifiedSourceObj ? { ...verifiedSourceObj } : null;
    const image = session.pdfImage;
    const browser = await require('puppeteer').launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    try {
        const verifiedRows = Array.isArray(data?.allFields) ? data.allFields : [];
        const hasOnlineResult = Boolean(
            data && typeof data === 'object' && (
                String(data?.nameBn || '').trim() ||
                String(data?.nameEn || '').trim() ||
                String(data?.fatherBn || '').trim() ||
                String(data?.fatherEn || '').trim() ||
                String(data?.motherBn || '').trim() ||
                String(data?.motherEn || '').trim() ||
                String(data?.registrationOffice || '').trim() ||
                String(data?.registerOfficeLocation || '').trim() ||
                verifiedRows.some(row => Object.values(row || {}).some(value => String(value ?? '').trim()))
            )
        );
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
        const effectiveBrn = String(data?.brn || session?.brn || '').trim();
        const effectiveDob = String(data?.dob || session?.dob || '').trim();
        const effectiveOffice = String(data?.registrationOffice || data?.registerOfficeLocation || '').trim();
        if (!data.brn && effectiveBrn) data.brn = effectiveBrn;
        if (!data.dob && effectiveDob) data.dob = effectiveDob;
        if (!data.registrationOffice && effectiveOffice) data.registrationOffice = effectiveOffice;
        const pdfRequired = ['brn','dob','registrationOffice'];
        const pdfMissing = pdfRequired.filter(key => !String(data?.[key] || '').trim());
        if (pdfMissing.length) {
            throw new Error('Verified BDRIS data incomplete; PDF blocked. Missing: ' + pdfMissing.join(', '));
        }`;

s = s.slice(0, pdfStart) + newPdfTop + s.slice(pdfEnd);

s = s.replace(
`                if(autoResult?.data){
                    session.data=autoResult.data||{};`,
`                if(autoResult?.data){
                    attachVerifiedResultToSession(session, autoResult.data, 'auto-captcha-result');`
);

s = s.replace(
`            session.data = result.data || {};`,
`            attachVerifiedResultToSession(session, result, 'manual-submit-captcha');`
);

fs.writeFileSync(p, s, 'utf8');
console.log('VERIFIED_DATA_PIPELINE_UPDATED');
