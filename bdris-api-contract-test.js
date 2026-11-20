'use strict';
const assert = require('assert');
const http = require('http');
const { BdrisSession, parseSubmitResult } = require('./bdris-api-client');

(async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/api/otp/sent?')) {
      res.end(JSON.stringify({ code: 'MESSAGE_SENT' }));
    } else if (req.url.startsWith('/api/otp/verify?')) {
      res.end(JSON.stringify({ isVerified: true }));
    } else if (req.url === '/br/application') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<meta name="_csrf" content="mock-csrf">');
    } else {
      res.statusCode = 404; res.end('{}');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const s = new BdrisSession({ applicationId: 'test-app-1', baseUrl });
    await s.initialize();
    await s.sendOtp({ appType: 'BIRTH_REGISTRATION_APPLICATION', phone: '8801000000000', relation: 'SELF', applicantName: 'Test User' });
    await s.verifyOtp('123456', { appType: 'BIRTH_REGISTRATION_APPLICATION', phone: '8801000000000', relation: 'SELF' });
    const send = seen.find(x => x.url.startsWith('/api/otp/sent?'));
    const verify = seen.find(x => x.url.startsWith('/api/otp/verify?'));
    assert(send, 'OTP send request captured');
    assert.strictEqual(send.method, 'POST');
    assert(send.url.includes('appType=BIRTH_REGISTRATION_APPLICATION'));
    assert(send.url.includes('phone=8801000000000'));
    assert.strictEqual(send.headers['content-type'], 'application/x-www-form-urlencoded; charset=UTF-8');
    assert(send.body.includes('relation=SELF'));
    assert(verify, 'OTP verify request captured');
    assert.strictEqual(verify.method, 'POST');
    assert(verify.url.includes('otp=123456'));
    assert(verify.url.includes('appType=BIRTH_REGISTRATION_APPLICATION'));
    assert.strictEqual(verify.body, '');
    assert.strictEqual(parseSubmitResult('<div>আবেদনপত্রটি সফল ভাবে সাবমিট করা হয়েছে</div>', '').success, true);
    assert.strictEqual(parseSubmitResult('<div>অন্য পেজ</div>', '').success, false);
    console.log('PASS: initialize, OTP send wire contract, OTP verify wire contract, submit success gate');
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(err => { console.error(err); process.exitCode = 1; });
