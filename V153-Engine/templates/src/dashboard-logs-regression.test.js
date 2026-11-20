'use strict';
const assert = require('assert');
const http = require('http');
const { createDashboardGateway } = require('./dashboard-gateway');

(async () => {
  const gateway = createDashboardGateway({
    host: '127.0.0.1', port: 0, token: 'test-dashboard-token-1234567890',
    getLogs: (limit, filter) => ({ rows: ['2026-11-14 [INFO] review consent', '2026-11-14 [ERROR] playwright failed'].filter(x => !filter || x.toLowerCase().includes(filter.toLowerCase())).slice(-limit), file: 'logs/v154-runtime.log' })
  });
  await gateway.listen();
  const port = gateway.server.address().port;
  const request = (pathname, token = '') => new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, headers: token ? { Authorization: `Bearer ${token}` } : {} }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', x => body += x); res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] }));
    }); req.on('error', reject);
  });
  try {
    const page = await request('/logs');
    assert.equal(page.status, 200); assert.match(page.body, /V154 Live Logs/);
    const denied = await request('/api/dashboard/logs');
    assert.equal(denied.status, 401);
    const ok = await request('/api/dashboard/logs?filter=playwright', 'test-dashboard-token-1234567890');
    assert.equal(ok.status, 200); assert.match(ok.body, /playwright failed/); assert.doesNotMatch(ok.body, /review consent/);
    console.log('V154 dashboard live-logs access regression checks passed.');
  } finally { await gateway.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
