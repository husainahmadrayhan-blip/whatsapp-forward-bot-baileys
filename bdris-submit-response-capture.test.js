'use strict';
const assert = require('assert');
const { BdrisSession, BdrisApiError, ERR } = require('./bdris-api-client');

function fakeResponse(status, body, location = '') {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  if (location) headers.set('location', location);
  headers.set('x-request-id', `req-${status}`);
  return { status, text: body, location, contentType: headers.get('content-type'), res: { headers } };
}

(async () => {
  const session = new BdrisSession({ applicationId: 'test-app-1', csrfToken: 'csrf-secret' });
  const calls = [
    fakeResponse(302, '<html>Redirecting</html>', '/br/application/result?token=secret'),
    fakeResponse(200, '<html><body><div>Validation error: date is invalid</div><div>OTP 123456 expired</div></body></html>'),
  ];
  session._request = async () => calls.shift();
  let thrown;
  try {
    await session.submitApplication({ fields: { _csrf: 'csrf-secret', applicantName: 'Test Person', birthPlaceLocationId: '12345', permAddrLocationId: '12345', attachments: ['a', 'b'] }, files: [] });
  } catch (e) { thrown = e; }
  assert(thrown instanceof BdrisApiError);
  assert.strictEqual(thrown.code, ERR.SUBMIT_REJECTED);
  assert.strictEqual(thrown.detail.submitStatus, 302);
  assert.strictEqual(thrown.detail.finalStatus, 200);
  assert.strictEqual(thrown.detail.redirectCount, 1);
  assert.strictEqual(thrown.detail.redirectChain.length, 2);
  assert.match(thrown.detail.redirectChain[0].location, /token=%5BREDACTED%5D/);
  assert(!JSON.stringify(thrown.detail).includes('csrf-secret'));
  assert(!JSON.stringify(thrown.detail).includes('123456'));
  assert.strictEqual(session.stages.submitDiagnostics.result, 'REJECTED');
  assert.strictEqual(session.stages.submitDiagnostics.finalPageKind, 'OTP_ERROR');
  assert.match(session.stages.submitDiagnostics.redirectChain[1].visibleText, /expired/i);

  const success = new BdrisSession({ applicationId: 'test-app-2', csrfToken: 'csrf-secret' });
  success._request = async () => fakeResponse(200, '<html><body>Application successfully submitted. Application Number: 987654321</body></html>');
  const result = await success.submitApplication({ fields: { _csrf: 'csrf-secret', applicantName: 'Test Person', birthPlaceLocationId: '12345', permAddrLocationId: '12345', attachments: ['a', 'b'] }, files: [] });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.applicationNumber, '987654321');
  assert.strictEqual(result.diagnostics.redirectChain.length, 1);
  const jsonSuccess = new BdrisSession({ applicationId: 'test-app-3', csrfToken: 'csrf-secret' });
  jsonSuccess._request = async () => ({ ...fakeResponse(200, '{"success":true,"applicationNumber":"123456789"}'), contentType: 'application/json' });
  const jsonResult = await jsonSuccess.submitApplication({ fields: { applicantName: 'Test Person', birthPlaceLocationId: '12345', permAddrLocationId: '12345', attachments: ['a', 'b'] }, files: [] });
  assert.strictEqual(jsonResult.applicationNumber, '123456789');

  const login = new BdrisSession({ applicationId: 'test-app-4', csrfToken: 'csrf-secret' });
  login._request = async () => fakeResponse(200, '<html><title>Login</title><body>Please sign in</body></html>');
  let loginError;
  try { await login.submitApplication({ fields: { applicantName: 'Test Person', birthPlaceLocationId: '12345', permAddrLocationId: '12345', attachments: ['a', 'b'] }, files: [] }); } catch (e) { loginError = e; }
  assert(loginError);
  assert.strictEqual(loginError.detail.finalPageKind, 'LOGIN_OR_AUTH');
  console.log('BDRIS submit response capture tests: PASS (4 scenarios)');
})().catch(err => { console.error(err); process.exit(1); });
