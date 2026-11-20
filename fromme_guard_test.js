const assert = require('assert');
const fs = require('fs');
const src = fs.readFileSync(require.resolve('./index.js'), 'utf8');

assert(src.includes('if (message?.fromMe || isBotSelfMessage(message))'));
assert(src.includes('function isBotSelfMessage(message)'));
assert(src.includes("BOT_SELF_ID"));
assert(src.includes('if (await handleNoticeCommand(message)) return;'));

console.log('FROM-ME + SELF-ID GUARD TEST: PASS');
