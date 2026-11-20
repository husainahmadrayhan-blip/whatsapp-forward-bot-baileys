const assert = require('assert');
const { OrderSystem, SERVICES } = require('./order_system');

const sent = [];
const client = {
  sendMessage: async (to, text, opts) => {
    const m = { id: { _serialized: `m${sent.length + 1}` } };
    sent.push({ to, text, opts, message: m });
    return m;
  }
};
const config = {
  ORDER_SYSTEM_ENABLED: true,
  ORDER_ADMIN_NUMBERS: ['8801111111111'],
  ORDER_DESTINATIONS: {
    SAIN: '18042018042', BIOMETRIC: '8801852608729', USER_PASS: '8801852608729', BIKASH_INFO: '8801111111111', SMART_CARD: '8801111111111', SERVER_COPY: '8801111111111', BENEFIT_DOWNLOAD: '8801111111111'
  },
  ORDER_DB_FILE: 'orders.test.json'
};
const fs = require('fs');
try { fs.unlinkSync('orders.test.json'); } catch {}
const os = new OrderSystem(config, client);
assert.strictEqual(os.findService('/order cdr 3m'), 'CDR_3M');
assert.strictEqual(os.findService('/order 2'), 'BIOMETRIC');
assert.strictEqual(os.findService('Nid'), 'BIOMETRIC');
assert.strictEqual(os.findService('Nid অর্ডার'), 'BIOMETRIC');
assert.strictEqual(os.findService('/order 13'), 'IMEI');
assert.strictEqual(Object.keys(SERVICES).length, 13);

let replies = [];
function msg(body, overrides={}) {
  return {
    from: '8802222222222@c.us', author: '', fromMe: false, body,
    hasQuotedMsg: !!overrides.hasQuotedMsg,
    reply: async t => { replies.push(t); return { id: { _serialized: `reply${replies.length}` } }; },
    ...overrides
  };
}
(async () => {
  await os.handle(msg('/order biometric'));
  assert(replies.at(-1).includes('CONFIRM'));
  await os.handle(msg('CONFIRM', { hasQuotedMsg: true, getQuotedMessage: async () => ({ id: { _serialized: 'nope' } }) }));
  assert(sent.some(x => x.to === '8801852608729@c.us'));
  const before = sent.length;
  await os.handle(msg('hello', { hasQuotedMsg: false }));
  assert.strictEqual(sent.length, before);
  await os.handle(msg('/order cdr 3m'));
  assert(replies.at(-1).includes('sensitive-data'));
  try { fs.unlinkSync('orders.test.json'); } catch {}
  console.log('ORDER SYSTEM TESTS PASS');
})().catch(e => { console.error(e); process.exit(1); });
