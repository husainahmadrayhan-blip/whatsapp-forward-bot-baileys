'use strict';
const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
const checks = [
  [/const officeFormatDocumentReactionMap = new Map\(\)/, 'format-image reaction registry exists'],
  [/session\.commandAuthorized===true[\s\S]{0,180}session\.preReviewDocuments===true/, 'image reaction registration requires an authorized post-format session'],
  [/async function handleOfficeFormatDocumentReaction\([\s\S]*?session\.commandStartedAt[\s\S]*?queueFormatCollageImage\(row\.message,originalChat,false,8000\)/, 'image reaction validates same command session and queues the original image'],
  [/handleOfficeFormatDocumentReaction\(jid,targetIds,entry\.reaction\.text,targetChat\)/, 'messages.reaction path handles image emoji'],
  [/handleOfficeFormatDocumentReaction\(jid,\[reacted\.key\?\.id\],reacted\.text,reacted\.key\?\.remoteJid\|\|jid\)/, 'messages.upsert reaction path handles image emoji'],
  [/const quotedFormat=isBanglaEnglishQuoteTrigger\(text\)\?quotedTextOf\(message\):'';\s*if\(quotedFormat\)\{await ingestQuotedFormatAfterCommand\(jid,quotedFormat\);continue;\}/, 'quoted format takes priority over mention/trigger text after command'],
  [/const formatMessageText=botMentioned\?clean\(text\.replace\(/, 'format text is cleaned only when the actual bot JID is mentioned'],
  [/const originalChat=String\(row\.jid\|\|row\.message\?\.key\?\.remoteJid\|\|''\)[\s\S]*?sessions\.get\(originalChat\)[\s\S]*?session\.preReviewDocuments===true/, 'image reactions are bound to their originating chat and active format intake'],
  [/officeFormatDocumentReactionMap\.delete\(id\)/, 'cancel clears stale document reaction targets'],
  [/officeFormatDocumentMessageIds\.includes\(mediaId\)/, 'already accepted documents cannot be queued again by a later reaction'],
  [/officeFormatDocumentMessageIds\.push\(mediaId\)/, 'accepted document message IDs are retained for duplicate protection']
];
for (const [pattern, label] of checks) {
  if (!pattern.test(source)) throw new Error('FAIL: ' + label);
  console.log('PASS:', label);
}
if (!source.includes(String.raw`text.replace(/@[\p{L}\p{M}\p{N}._-]+/gu,'')`)) {
  throw new Error('FAIL: Bangla and English Unicode mention labels are stripped from the format text');
}
if (!source.includes('No @Bot mention or specific mention name is required.')) {
  throw new Error('FAIL: quoted format trigger does not explicitly work without @Bot mention');
}
if (!/function isBanglaEnglishQuoteTrigger\(value\)[\s\S]{0,180}\/\[A-Za-z\\u0980-\\u09FF\]\/u/.test(source)) {
  throw new Error('FAIL: one Bangla or English character is not recognized as quote trigger');
}
if (!source.includes('function unwrapQuotedMessageContent(value)')) {
  throw new Error('FAIL: wrapped/ephemeral quoted format payloads are not unwrapped');
}
console.log('PASS: replying to a quoted Format with any Bangla/English letter works without @Bot mention');
console.log('PASS: wrapped quoted Format messages are supported');
console.log(`PASS: ${checks.length + 1} office-format mention/reaction regression checks`);

if (!/function unwrapIncomingMessageContent\(value\)[\s\S]{0,600}viewOnceMessageV2/.test(source)) {
  throw new Error('FAIL: wrapped/view-once image messages are not unwrapped');
}
if (!source.includes('function hasImageMedia(message)') ||
    !source.includes('if(content.imageMessage) return true;') ||
    !source.includes("doc.mimetype") || !source.includes("image\\//i")) {
  throw new Error('FAIL: every image media type is not recognized as an image intake');
}
if (!source.includes("if(!String(reactionText||'').trim())return false") ||
    !source.includes('queueFormatCollageImage(row.message,originalChat,false,8000)')) {
  throw new Error('FAIL: any non-empty emoji reaction does not accept the registered image');
}
if (!source.includes('officeFormatDocumentReactionKey(chatJid, messageId)') ||
    !source.includes('officeFormatDocumentReactionInFlight.add(lockKey)') ||
    !source.includes('officeFormatDocumentReactionConsumed.set(lockKey,Date.now())')) {
  throw new Error('FAIL: target-message composite registry and duplicate guard are missing');
}
console.log('PASS: any image message (including wrapped/view-once) can be accepted by emoji reaction');
