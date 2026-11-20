'use strict';
const assert = require('assert');
const { BdrisOrchestrator } = require('./bdris-orchestrator');

(async () => {
  const orchestrator = new BdrisOrchestrator();
  const seen = { files: null };
  const rec = {
    applicationId: 'binary-test-app', profileId: 'p1', sessionId: 's1',
    session: {
      stages: {},
      async submitApplication({ fields, files }) {
        seen.files = files;
        assert.deepStrictEqual(fields.attachments, ['att-41', 'att-40']);
        return { ok: true, applicationNumber: 'TEST-APP-001', diagnostics: { result: 'CONFIRMED' } };
      },
    },
    documents: [
      { attachmentId: 'att-41', typeId: '41', data: Buffer.from('same-pdf-bytes'), filename: 'prepared.pdf', contentType: 'application/pdf', fieldName: 'files' },
      { attachmentId: 'att-40', typeId: '40', data: Buffer.from('same-pdf-bytes'), filename: 'prepared.pdf', contentType: 'application/pdf', fieldName: 'files' },
    ],
    stageLog: new Set(), submitDiagnostics: null,
  };
  orchestrator.sessions.set(rec.applicationId, rec);
  const result = await orchestrator.submitApplication(rec.applicationId, { attachments: ['att-41', 'att-40'] }, []);
  assert.strictEqual(result.applicationNumber, 'TEST-APP-001');
  assert.strictEqual(seen.files.length, 2);
  assert.strictEqual(seen.files[0].name, 'files');
  assert.strictEqual(seen.files[1].name, 'files');
  assert.deepStrictEqual(seen.files[0].data, Buffer.from('same-pdf-bytes'));
  assert.deepStrictEqual(seen.files[1].data, Buffer.from('same-pdf-bytes'));
  assert.strictEqual(rec.documents.every(d => d.data === null), true, 'document bytes cleared after official success');
  console.log('PASS: final submit reuses both per-application binary document parts and clears bytes after success');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
