const fs=require('fs');
const p='C:/projacts/whatsapp-forward-bot-baileys/index.js';
let s=fs.readFileSync(p,'utf8');
const ensure=/async function ensureApplicationSerial\(app\)\s*\{[\s\S]*?\n\}/;
if(!ensure.test(s)) throw new Error('ensureApplicationSerial function not found');
s=s.replace(ensure, `async function ensureApplicationSerial(app) {
    if (!app || !app.target) return app?.officeSerial || null;
    const previous = app.officeSerial;
    const serial = officeSubmissionGuard.reserveSerial(app, () => nextOfficeSerial(app.officeId || app.target));
    if (!previous && serial) {
        console.log('[OFFICE SERIAL RESERVED/REUSED] ' + (app.officeName || app.officeId) + ' | ' + String(serial).padStart(2, '0') + ' | ' + app.applicationNumber);
        saveCanonicalApplication(null, app);
    }
    return serial || null;
}`);
const rawStart='async function sendApplicationToOffice(app) {';
if(!s.includes(rawStart)) throw new Error('sendApplicationToOffice function not found');
s=s.replace(rawStart,'async function sendApplicationToOfficeRaw(app) {');
const anchor='\nasync function sendApplicationReceived(message, app) {';
if(!s.includes(anchor)) throw new Error('sendApplicationReceived anchor not found');
const wrapper=`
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
`;
s=s.replace(anchor,'\n'+wrapper+anchor);
s=s.replace(`if (!app.officeSerial) { app.officeSerial = nextOfficeSerial(app.officeId || app.target); app.officeSerialReservedAt = Date.now(); }`,
            `if (!app.officeSerial) { await ensureApplicationSerial(app); saveCanonicalApplication(batch.items[0]?.message || null, app); }`);
fs.writeFileSync(p,s,'utf8');
console.log('Patched ensureApplicationSerial + guarded office header + batch serial reservation.');
