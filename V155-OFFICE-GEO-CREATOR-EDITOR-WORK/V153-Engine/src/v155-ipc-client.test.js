'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { V153EngineClient } = require('./v153-engine-client');
const { PlaywrightWorkerClient } = require('./playwright-worker-client');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v155-ipc-'));
  const v153Stub = path.join(dir, 'v153-stub.js');
  const pwStub = path.join(dir, 'pw-stub.js');
  fs.writeFileSync(v153Stub, String.raw`
    const crypto = require('crypto');
    let hostResolve;
    const hostResult = new Promise(resolve => { hostResolve = resolve; });
    process.on('message', async m => {
      if (m.type === 'host-response') { hostResolve(m.result); return; }
      if (m.type !== 'rpc') return;
      let result;
      if (m.method === 'shouldOwnRawMessage') result = true;
      else if (m.method === 'handleIncomingRaw') result = { received: !!m.args[0]?.key?.id };
      else if (m.method === 'handleIncomingReactionEntries') result = { reactions: m.args[0]?.length || 0 };
      else if (m.method === 'echoBuffer') result = { isBuffer: Buffer.isBuffer(m.args[0]), text: m.args[0]?.toString() };
      else if (m.method === 'getHostEcho') result = await hostResult;
      process.send({ type: 'response', id: m.id, ok: true, result });
    });
    process.send({ type: 'ready', pid: process.pid });
    process.send({ type: 'route-state', jid: 'active@lid', active: true, commandStartedAt: Date.now(), state: 'awaiting-otp' });
    process.send({ type: 'host-call', id: 'host-echo', method: 'sendMessage', args: ['123@lid', { text: 'IPC ping' }] });
  `);
  fs.writeFileSync(pwStub, String.raw`
    process.on('message', m => {
      if (m.type !== 'rpc') return;
      const result = m.method === 'status' ? { ok: true, sessionKey: m.args[0] } : { ok: true };
      process.send({ type: 'response', id: m.id, ok: true, result });
    });
    process.send({ type: 'ready', pid: process.pid });
    process.send({ type: 'event', event: { type: 'TEST_EVENT', sessionKey: 'ipc-test' } });
  `);

  let remembered = 0;
  const transport = {
    sock: {
      ws: { readyState: 1 },
      async sendMessage(jid, content) { return { key: { id: 'sent-1' }, jid, content }; }
    },
    _rememberBotOutbound(message) { remembered++; return { ...message, remembered: true }; }
  };

  const v153 = new V153EngineClient({ isOfficeCommand: name => String(name).replace(/[\s\-]+/g, '') === 'অঞ্চল৭' });
  v153.workerScript = v153Stub;
  v153.groupCommandsFile = path.join(dir, 'group-commands.json');
  fs.writeFileSync(v153.groupCommandsFile, JSON.stringify({ '123@g.us': { command: '/অঞ্চল - ৭' } }));
  v153.setOfficeMatchRegistrar(async payload => ({ recordType: 'application', payload }));
  await v153.startEmbedded(transport);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'active@lid' }, message: { conversation: 'OTP 1234' } }), true, 'active V153 session routing must be local and synchronous');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'other@lid' }, message: { conversation: 'hello' } }), false, 'ordinary messages must stay in the V5.6 router');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'new@lid' }, message: { conversation: '/আবেদন জন্ম-07' } }), true, 'reserved BDRIS commands must route without waiting for V153 IPC');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'new@lid' }, message: { conversation: '/7' } }), true, 'numeric office shortcuts must route locally');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'new@lid' }, message: { conversation: '/retry' } }), true, 'V153 retry commands must route locally');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'new@lid' }, message: { conversation: '/অঞ্চল - ৭' } }), true, 'configured Office names must route locally');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: 'new@lid' }, message: { conversation: '/make' } }), false, 'V5.6 Make commands must not be intercepted');
  assert.strictEqual(v153.shouldOwnRawMessage({ key: { remoteJid: '123@g.us', fromMe: true }, message: { conversation: 'registered group command' } }), true, 'configured owner-group messages must route to V153');
  assert.deepStrictEqual(await v153.handleIncomingRaw({ key: { id: 'msg-1' } }), { received: true });
  assert.deepStrictEqual(await v153.handleIncomingReactionEntries([{ reaction: true }]), { reactions: 1 });
  assert.deepStrictEqual(await v153.call('echoBuffer', Buffer.from('advanced-ipc')), { isBuffer: true, text: 'advanced-ipc' });
  const hostEcho = await v153.call('getHostEcho');
  assert.strictEqual(hostEcho.remembered, true, 'V153 sendMessage must route through the one master socket');
  assert.strictEqual(remembered, 1);
  v153.close();

  let receivedEvent = false;
  const pw = new PlaywrightWorkerClient({ onEvent: event => { if (event.type === 'TEST_EVENT') receivedEvent = true; } });
  pw.workerScript = pwStub;
  assert.deepStrictEqual(await pw.status('session-1'), { ok: true, sessionKey: 'session-1' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(receivedEvent, true, 'Playwright worker events must reach the V153 process');
  await pw.close();

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('V155 IPC client tests passed: V153 socket proxy, local non-blocking routing, advanced message transport, Playwright RPC and event forwarding.');
})().catch(error => { console.error(error); process.exitCode = 1; });
