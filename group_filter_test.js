const assert = require('assert');
const fs = require('fs');
const config = require('./config');
const source = fs.readFileSync('./index.js', 'utf8');

function t(name, fn) {
  try { fn(); console.log(`PASS: ${name}`); }
  catch (e) { console.error(`FAIL: ${name}`); throw e; }
}

t('configured group filter exists', () => {
  assert.ok(source.includes('function configuredGroupIds()'));
  assert.ok(source.includes('function isConfiguredGroupMessage(message)'));
  assert.ok(source.includes('if (!isConfiguredGroupMessage(message)) return;'));
});

t('ordinary group is blocked before main handler', () => {
  const marker = 'async function routeIncomingEvent(message, source)';
  const start = source.indexOf(marker);
  const body = source.slice(start, start + 1800);
  assert.ok(body.indexOf('if (!isConfiguredGroupMessage(message)) return;') < body.indexOf('await handleIncomingMessage(message);'));
});

t('messages.upsert is the single incoming transport event', () => {
  const marker = "client.onMessagesUpsert((message, source) => {";
  const start = source.indexOf(marker);
  const body = source.slice(start, start + 500);
  assert.ok(body.indexOf('routeIncomingEvent(message') >= 0);
});

t('known configured groups remain allowed', () => {
  const allowed = new Set([
    config.MAIN_GROUP_ID,
    config.FORMAT_GROUP_ID,
    config.DOCUMENT_LOG_GROUP_ID,
    ...(config.WORK_GROUP_IDS || []),
    ...(config.AUTO_OFFICE_ROUTING_SOURCES || []).map(x => x.sourceId)
  ].filter(Boolean));
  assert.ok(allowed.has('120363429732077636@g.us'));
  assert.ok(allowed.has('120363429304136711@g.us'));
});

t('an ordinary group ID is not configured', () => {
  const allowed = new Set([
    config.MAIN_GROUP_ID,
    config.FORMAT_GROUP_ID,
    config.DOCUMENT_LOG_GROUP_ID,
    ...(config.WORK_GROUP_IDS || []),
    ...(config.AUTO_OFFICE_ROUTING_SOURCES || []).map(x => x.sourceId)
  ].filter(Boolean));
  assert.ok(!allowed.has('120363499999999999@g.us'));
});

console.log('ALL GROUP FILTER TESTS PASS');
