
const fs=require('fs');
const s=fs.readFileSync('./config.js','utf8');
if (!/sourceId:\s*'34562155540586@lid'[\\s\\S]*?defaultOfficeId:\s*'NORTH'/.test(s)) process.exit(1);
console.log('34562155540586@lid -> NORTH PASS');
