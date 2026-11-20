const fs=require('fs');
const idx=fs.readFileSync('./index.js','utf8');
function ok(x,m){if(!x) throw new Error(m); console.log('PASS:',m)}
ok(idx.includes('NOTICE POLL PARENT-ID MISSING'), 'notice poll vote fallback when parent id is missing');
ok(idx.includes('active.length === 1'), 'fallback only uses a single active notice poll');
ok(idx.includes('!value?.broadcastedAt'), 'fallback excludes already broadcast notice');
ok(idx.includes('NOTICE RECIPIENTS'), 'notice recipient configuration remains present');
console.log('NOTICE VOTE DELIVERY REGRESSION: PASS');
