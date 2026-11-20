const assert = require('node:assert/strict');
const { createDashboardGateway } = require('../src/dashboard-gateway');

(async () => {
  const token = 'T'.repeat(48);
  let starts = 0;
  const gateway = createDashboardGateway({
    host: '127.0.0.1', port: 0, token,
    allowedOrigins: ['https://ui.example.vercel.app'],
    getStatus: () => ({ botOnline: true, controlReady: true }),
    getMappings: () => [{ id: 'A1' }],
    getOtp: () => ({ session: null, waitingCount: 0 }),
    startBot: async () => { starts++; return { ok: true, requested: true }; }
  });
  await gateway.listen();
  const port = gateway.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const unauthorized = await fetch(base + '/api/dashboard/status');
  assert.equal(unauthorized.status, 401, 'missing token must be rejected');
  const forbidden = await fetch(base + '/api/dashboard/status', { headers: { Origin: 'https://evil.example', Authorization: `Bearer ${token}` } });
  assert.equal(forbidden.status, 403, 'unapproved browser origin must be rejected');
  const status = await fetch(base + '/api/dashboard/status', { headers: { Origin: 'https://ui.example.vercel.app', Authorization: `Bearer ${token}` } });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).botOnline, true);
  const start = await fetch(base + '/api/dashboard/bot/start', { method: 'POST', headers: { Origin: 'https://ui.example.vercel.app', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(start.status, 200);
  assert.equal(starts, 1);
  const ext = await fetch(base + '/next-command', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(ext.status, 404, 'Extension API routes must not be exposed');
  await gateway.close();
  process.stdout.write('Dashboard Gateway tests: 6 assertions passed\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
