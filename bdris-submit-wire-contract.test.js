'use strict';
const assert = require('assert');
const { BdrisSession } = require('./bdris-api-client');

(async () => {
  const session = new BdrisSession({ applicationId: 'wire-contract-test', csrfToken: 'csrf-test' });
  let captured;
  session._request = async (method, url, options = {}) => {
    captured = { method, url, options };
    const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
    return { method, status: 200, text: '<html><body>Application successfully submitted. Application Number: 1234567890</body></html>', contentType: headers.get('content-type'), res: { headers }, location: '' };
  };
  const result = await session.submitApplication({
    fields: {
      _csrf: 'csrf-test',
      applicantName: 'Test Person', birthPlaceLocationId: '12345', permAddrLocationId: '12345',
      attachments: ['attachment-1', 'attachment-2'],
      phone: '+8801000000000', otp: '123456',
      'personInfoForBirth.personNameEn': 'Test Person',
      declaration: 'on'
    },
    files: [{ name: 'files', filename: 'document.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF-test') }]
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(captured.method, 'POST');
  assert.strictEqual(captured.url, '/br/application');
  const h = captured.options.headers;
  assert.match(h.Accept, /^text\/html,application\/xhtml\+xml/);
  assert.strictEqual(h.Origin, 'https://bdris.gov.bd');
  assert.strictEqual(h.Referer, 'https://bdris.gov.bd/br/application');
  assert.match(h['Content-Type'], /^multipart\/form-data; boundary=/);
  const body = captured.options.body.toString('utf8');
  for (const value of ['name="_csrf"', 'name="attachments"', 'attachment-1', 'attachment-2', 'name="phone"', 'name="otp"', 'name="files"; filename="document.pdf"']) {
    assert(body.includes(value), `multipart body missing ${value}`);
  }
  assert(!JSON.stringify(session.stages.submitDiagnostics).includes('csrf-test'));
  console.log('PASS: captured browser-style final-submit headers and multipart fields');
})().catch(err => { console.error(err); process.exit(1); });
