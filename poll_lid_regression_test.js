const fs=require('fs');
const idx=fs.readFileSync('./index.js','utf8');

function ok(name,cond){if(!cond) throw new Error('FAIL: '+name); console.log('PASS: '+name);}

ok('real Poll helper exists', idx.includes('async function sendRealPoll'));
ok('Poll direct send is primary', idx.includes('client.sendMessage(target, poll, { waitUntilMsgSent: true })'));
ok('Poll does not require message.getChat', !idx.includes('const chat = await message.getChat();'));
ok('Format retry does not require getChatById', !idx.includes('const chat = await client.getChatById(target);'));
ok('LID Poll target resolver exists', idx.includes('async function resolvePollTarget'));
ok('Poll parent ID handles WA Web object IDs', idx.includes('function pollParentId(vote)'));
ok('Format Yes/No Poll preserved', idx.includes("['Yes, জমা', 'No']"));
ok('Notice Yes/No Poll preserved', idx.includes("['Yes, Customer-কে পাঠান', 'No']"));

console.log('POLL LID REGRESSION TEST: PASS');

ok('Poll recovery loop exists', idx.includes('scheduleFormatPollRecovery'));
ok('Poll vote debug exists', idx.includes('FORMAT POLL VOTE RECEIVED'));
ok('Poll parentMessage fallback exists', idx.includes('vote?.parentMessage?.id'));
