const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync(require.resolve('./index.js'), 'utf8');
const start = source.indexOf('function isOfficeDocumentForwardingDisabled(app) {');
const end = source.indexOf('// ============================================================\n// BDRIS /make BOT FLOW', start);
assert(start >= 0 && end > start, 'document guard and process function must exist');
const snippet = source.slice(start, end);

function normalizeDigits(value) {
  const bn = '০১২৩৪৫৬৭৮৯';
  return String(value || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));
}
function normalizeText(value) {
  return normalizeDigits(value).toLowerCase().replace(/[‐‑‒–—]/g, '-').replace(/\s+/g, ' ').replace(/\s*-\s*/g, '-').trim();
}

async function runCase(officeId, officeName, shouldBlock) {
  const app = { officeId, officeName, target: '8801000000000', applicationNumber: '212345678', documentCount: 0 };
  const batch = { items: [{ message: { id: 'doc-1' } }, { message: { id: 'doc-2' } }], processing: false };
  const calls = { application: 0, document: 0, saved: 0 };
  const ctx = {
    normalizeText, normalizeDigits, Date, console: { log() {} },
    applicationDocumentBatches: new Map([['key', batch]]),
    applicationBatchKey: () => 'key',
    isApplicationAcceptedForDocuments: () => true,
    config: { MAX_DOCUMENTS: 6 },
    nextOfficeSerial: () => 1,
    sendApplicationToOffice: async a => { calls.application++; a.officeApplicationSent = true; return true; },
    saveCanonicalApplication: () => { calls.saved++; },
    sendOfficeFileHeader: async () => { calls.document++; return true; },
    forwardMedia: async () => { calls.document++; return true; },
    downloadMediaWithRetry: async () => ({ data: 'ZmFrZQ==' }),
    crypto: require('crypto'), Buffer,
    documentIdentity: () => 'doc',
    countMessageIdentity() {}, isGroupMessage: () => false,
    identityCounts: { increment() {} }, caseStore: { attachCustomerDocument() {} },
    logDocumentToBotWhatsApp: async () => {}, sendDocumentProgress: async () => {},
    applicationDocumentBatchesDelete: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(snippet, ctx);
  assert.strictEqual(ctx.isOfficeDocumentForwardingDisabled(app), shouldBlock, `${officeId}/${officeName} policy`);
  await ctx.processApplicationBatch(app);
  if (shouldBlock) {
    assert.strictEqual(calls.application, 1, 'Application text should be sent once');
    assert.strictEqual(calls.document, 0, 'No Office document marker/media should be sent');
    assert.strictEqual(batch.items.length, 0, 'Blocked documents should be removed from pending send queue');
    assert.strictEqual(app.documentForwardingDisabled, true);
  }
}

(async () => {
  await runCase('ZON_07', 'অঞ্চল-০৭ / Zon-07', true);
  await runCase('CUSTOM_01', 'জুন/১', true);
  await runCase('ZON_09', 'অঞ্চল-০৯ / Zon-09', false);
  console.log('PASS: Zone-07 and June/Zone-01 send Application text only; no documents. Zone-09 remains unaffected.');
})().catch(error => { console.error(error); process.exitCode = 1; });
