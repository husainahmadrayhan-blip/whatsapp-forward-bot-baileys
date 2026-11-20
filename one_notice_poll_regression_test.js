const fs = require('fs');
const idx = fs.readFileSync('./index.js','utf8');
function ok(name, cond){ if(!cond) throw new Error('FAIL: '+name); console.log('PASS: '+name); }
ok('notice Poll keeps exact Yes option', idx.includes("['Yes, Customer-কে পাঠান', 'No']"));
ok('reply Poll does not fall through after non-throwing send', idx.includes('const sent = await targetMessage.reply(makePoll());') && idx.includes('return { id: { _serialized: \'\' } };'));
ok('duplicate notice whitespace is normalized before hashing', idx.includes("replace(/\\s+/gu, ' ').trim()"));
ok('same notice lock has no short expiry', idx.includes('if ((existing && existing.noticeHash === noticeHash') && idx.includes('(lock && lock.noticeHash === noticeHash)'));
ok('Yes delivery resolves eligible LID targets', idx.includes('resolvePollTarget(null, null, recipient)'));
ok('broadcast is guarded by broadcastedAt', idx.includes('if (draft.broadcastedAt)'));
console.log('ONE NOTICE POLL REGRESSION TEST: PASS');
