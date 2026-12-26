'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const gateway = require('./gateway');

test('service routes match only the two enabled services', () => {
  assert.equal(gateway.matchService('/platform/services/make/').target, 'http://127.0.0.1:3000');
  assert.equal(gateway.matchService('/platform/services/react-parser/api/health').target, 'http://127.0.0.1:62829');
  assert.equal(gateway.matchService('/make/').routePrefix, '/make');
  assert.equal(gateway.matchService('/make/api/health').publicPrefix, '/platform/services/make');
  assert.equal(gateway.matchService('/platform/services/data-store/'), undefined);
  assert.equal(gateway.matchService('/platform/services/make-evil/'), undefined);
});

test('HTML, CSS and JavaScript absolute paths are rewritten under the service prefix', () => {
  const prefix = '/platform/services/make';
  const input = '<script src="/api/app.js"></script> url(/assets/a.png) `/health` "http://127.0.0.1:3000/api/ping"';
  const output = gateway.rewriteText(input, prefix);
  assert.ok(output.includes('/platform/services/make/api/app.js'));
  assert.ok(output.includes('/platform/services/make/assets/a.png'));
  assert.ok(output.includes('/platform/services/make/health'));
  assert.ok(output.includes('/platform/services/make/api/ping'));
});

test('same-origin redirects are rewritten but external redirects are preserved', () => {
  const service = gateway.SERVICES['/platform/services/make'];
  assert.equal(gateway.rewriteLocation('/preview?id=1', service), '/platform/services/make/preview?id=1');
  assert.equal(gateway.rewriteLocation('https://example.com/help', service), 'https://example.com/help');
});

test('upstream cookies are scoped below their service prefix', () => {
  const result = gateway.rewriteSetCookies(['sid=abc; Path=/; HttpOnly', 'csrf=def; Path=/api; SameSite=Lax'], '/platform/services/make');
  assert.equal(result[0], 'sid=abc; Path=/platform/services/make/; HttpOnly');
  assert.equal(result[1], 'csrf=def; Path=/platform/services/make/api; SameSite=Lax');
});

test('origin validation blocks cross-origin writes', () => {
  assert.equal(gateway.originAllowed({ method: 'POST', headers: { host: 'app.example', origin: 'https://app.example' } }), true);
  assert.equal(gateway.originAllowed({ method: 'POST', headers: { host: 'app.example', origin: 'https://evil.example' } }), false);
  assert.equal(gateway.originAllowed({ method: 'POST', headers: { host: 'app.example' } }), false);
  assert.equal(gateway.originAllowed({ method: 'GET', headers: { host: 'app.example' } }), true);
});

test('requests without a platform session are rejected before proxying', async () => {
  assert.equal(await gateway.verifySession({ headers: {} }), null);
});
