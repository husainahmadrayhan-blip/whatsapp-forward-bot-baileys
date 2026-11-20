'use strict';
const assert = require('node:assert/strict');
const { BdrisSession, parseSubmitResult } = require('./bdris-api-client');

(async () => {
  const html = `<!doctype html><html><body>
    <div class="alert alert-success"><strong>Success,</strong>
    <span>আবেদনপত্রটি সফল ভাবে সাবমিট করা হয়েছে</span></div>
    <div>আবেদনপত্র নম্বর : <span>123456789</span></div>
  </body></html>`;
  const parsed = parseSubmitResult(html, '');
  assert.equal(parsed.success, true, 'official Bengali success text recognized');
  assert.equal(parsed.applicationNumber, '123456789', 'application number extracted');

  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options.method, cookie: options.headers.Cookie || '' });
    if (options.method === 'POST') {
      return new Response('', { status: 302, headers: { Location: '/br/application', 'Set-Cookie': 'POSTSESSION=abc; Path=/' } });
    }
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html', 'Set-Cookie': 'RESULTSESSION=xyz; Path=/' } });
  };
  try {
    const session = new BdrisSession({ applicationId: 'test-app-302', baseUrl: 'https://bdris.test', csrfToken: 'test-csrf' });
    const result = await session.submitApplication({ fields: { _csrf: 'test-csrf', name: 'test' }, files: [] });
    assert.equal(calls.length, 2, 'POST then redirect GET');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].url, 'https://bdris.test/br/application');
    assert.match(calls[1].cookie, /POSTSESSION=abc/, 'redirect response cookie retained');
    assert.equal(result.ok, true);
    assert.equal(result.submitStatus, 302);
    assert.equal(result.status, 200);
    assert.equal(result.redirectCount, 1);
    assert.equal(result.applicationNumber, '123456789');
  } finally { global.fetch = originalFetch; }

  console.log('PASS: official Bengali success page parsing');
  console.log('PASS: HTTP 302 POST/Redirect/GET handling');
  console.log('PASS: redirect cookies retained');
  console.log('PASS: application number extracted only from official response');
})();
