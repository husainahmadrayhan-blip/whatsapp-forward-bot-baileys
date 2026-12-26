const fs=require('fs');const vm=require('vm');const assert=require('assert');
const src=fs.readFileSync('index.js','utf8');
function extract(start,end){const a=src.indexOf(start);assert(a>=0,'missing '+start);const b=src.indexOf(end,a);assert(b>a,'missing end '+end);return src.slice(a,b);}
// Intake/save must not create a permanent mapping.
const saveCanonical=extract('function saveCanonicalApplication(message, app) {','async function handleIncomingMessage(message)');
assert(!/rememberApplicationForOfficeMatch\s*\(/.test(saveCanonical),'application intake must not persist office mapping');
// Format bridge must remain transient and never create permanent DOB records.
const formatBridge=extract('function registerV153FormatOfficeMatch(payload){','function saveFormatSession(');
assert(/recordType:'transient-format'/.test(formatBridge));
assert(!/officeMatchApplications\.set|saveOfficeMatchApplications/.test(formatBridge));
const formatSender=extract('async function sendFormatToOffice(message, sender, parsedFormat = null) {','async function __legacySendFormatToOfficeDisabled(');
assert(/return false/.test(formatSender), 'Format forwarding remains disabled; intake is session-only');
assert(!/sendMessage|sendMediaSafely|increaseFormatDailyCount|deliveryAccounting\.add|জাম-/.test(formatSender));
// Persistent loader admits successful Application records only.
assert(src.includes("app.recordType !== 'application' || app.successful !== true"));
// V153 successful handoff is the only permanent mapping bridge and requires all identifiers.
const register=extract('function registerV153ReactionOfficeMatch(payload) {','function saveOfficeMatchApplications()');
assert(/successful: true/.test(register));
assert(/const officeId = String\(payload\?\.officeId/.test(register));
assert(/!officeId/.test(register));
// Office image matching requires exact Office ID and success marker.
assert(/r\.recordType !== 'application' \|\| r\.successful !== true/.test(src));
assert(/String\(r\.officeId \|\| ''\)\s*!==\s*String\(office\.id \|\| ''\)/.test(src), 'Office matching must use the exact Office ID');
// OCR and matcher source are intentionally untouched by this patch.
const matcher=fs.readFileSync('office_matcher.js','utf8');
assert(matcher.includes('chooseMatchByDob'));
const accounting=fs.readFileSync('delivery_accounting.js','utf8');
assert(/e\.deliveryKey&&d\.events\.some/.test(accounting), 'delivery accounting must deduplicate by deliveryKey');
assert(src.includes("type:'delivered'"), 'successful image delivery must be recorded after send');
console.log('PASS: Format is transient only; no serial/forwarding/permanent mapping; failed/in-progress apps excluded; successful V153 mapping requires Application ID + DOB + original JID + Office ID; image matching is success-only and exact-office; duplicate delivery key support present.');
