'use strict';
const assert = require('assert');
const { BdrisSession, BdrisApiError, ERR } = require('./bdris-api-client');
function response(status, body, location = '') {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  if (location) headers.set('location', location);
  return { status, text: body, location, contentType: headers.get('content-type'), res: { headers } };
}
(async () => {
  // Home-page navigation contains a "লগইন" menu item and an × glyph. Neither
  // is an official authentication error or a useful rejection reason.
  const home = new BdrisSession({ applicationId: 'home-redirect-test', csrfToken: 'secret-csrf' });
  const queue = [
    response(302, 'Redirecting', '/'),
    response(200, '<html><head><title>জন্ম নিবন্ধন</title></head><body><nav>লগইন English হোম আবেদন প্রক্রিয়া</nav><main>×</main></body></html>')
  ];
  home._request = async () => queue.shift();
  let error;
  try { await home.submitApplication({ fields: { _csrf: 'secret-csrf', attachments: ['a', 'b'] }, files: [] }); }
  catch (e) { error = e; }
  assert(error instanceof BdrisApiError);
  assert.strictEqual(error.code, ERR.SUBMIT_REJECTED);
  assert.strictEqual(error.detail.finalPageKind, 'HOME_PAGE');
  assert.match(error.message, /exact rejection reason is not present/i);
  assert.match(error.message, /POST Redirect Location: \//);
  assert.strictEqual(error.detail.postRedirectLocation, '/');
  assert.strictEqual(error.detail.postRedirectStatus, 302);
  assert.doesNotMatch(error.message, /thChild|কোনো ফিল্ড খালি/);
  assert.doesNotMatch(error.message, /^BDRIS Final Submit নিশ্চিত হয়নি। কারণ: ×/);
  assert.doesNotMatch(JSON.stringify(error.detail), /secret-csrf/);

  // A login form is still classified as an authentication/session failure.
  const login = new BdrisSession({ applicationId: 'login-form-test', csrfToken: 'secret-csrf' });
  login._request = async () => response(200, '<html><title>Login</title><form action="/login"><input type="password"></form></html>');
  let loginError;
  try { await login.submitApplication({ fields: { attachments: ['a', 'b'] }, files: [] }); }
  catch (e) { loginError = e; }
  assert(loginError);
  assert.strictEqual(loginError.detail.finalPageKind, 'LOGIN_OR_AUTH');

  // HTTP 200 without explicit success remains rejected.
  const generic = new BdrisSession({ applicationId: 'generic-200-test', csrfToken: 'secret-csrf' });
  generic._request = async () => response(200, '<html><body>Welcome</body></html>');
  let genericError;
  try { await generic.submitApplication({ fields: { attachments: ['a', 'b'] }, files: [] }); }
  catch (e) { genericError = e; }
  assert(genericError);
  assert.strictEqual(genericError.code, ERR.SUBMIT_REJECTED);
  console.log('V153 final submit error detail regression: PASS (3 scenarios)');
})().catch(e => { console.error(e); process.exit(1); });
