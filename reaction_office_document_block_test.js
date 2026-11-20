const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync(require('path').join(__dirname, 'V153-Engine/src/index.js'), 'utf8');
const start = source.indexOf('function isTextOnlyReactionOffice(');
const end = source.indexOf('\nfunction resolveReactionOffice(', start);
if (start < 0 || end < 0) throw new Error('Office policy helper not found');
const snippet = source.slice(start, end) + '\nthis.isTextOnlyReactionOffice = isTextOnlyReactionOffice;';
const context = {};
vm.createContext(context);
vm.runInContext(snippet, context);
const check = context.isTextOnlyReactionOffice;
const cases = [
  [{id:'ZON_07', name:'অঞ্চল-০ / Zon-07'}, {}, true],
  [{id:'ZON_01', name:'জুন-০১'}, {}, true],
  [{id:'CUSTOM_01', name:'জুন/১'}, {}, true],
  [{id:'v20-2', name:'অঞ্চল-০৭ / Zon-07'}, {}, true],
  [{id:'ZON_09', name:'Zon-09'}, {}, false],
  [{id:'ZON_17', name:'Zon-17'}, {}, false],
  [{id:'ZON_10', name:'Zon-10'}, {}, false],
  [{id:'OTHER', name:'Other'}, {officeLabel:'অঞ্চল-০১'}, true]
];
for (const [office, row, expected] of cases) {
  const actual = check(office, row);
  if (actual !== expected) throw new Error(`${JSON.stringify(office)} => ${actual}, expected ${expected}`);
}
const handlerStart = source.indexOf('async function handleSubmittedApplicationReaction');
const handlerEnd = source.indexOf('\nasync function handleIncomingReactionEntries', handlerStart);
const handler = source.slice(handlerStart, handlerEnd);
if (!handler.includes('if (!textOnlyOffice) for(const [index,file]')) {
  throw new Error('Document send loop is not guarded for text-only offices');
}
const bot = fs.readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
if (bot.includes('await message.reply(`ফরম্যাট জমা হয়েছে')) {
  throw new Error('Format submission acknowledgement is still active');
}
console.log('PASS: Zone-01/07 document forwarding blocked; other zones unaffected; Format acknowledgement removed.');
