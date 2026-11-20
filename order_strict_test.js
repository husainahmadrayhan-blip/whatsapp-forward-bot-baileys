const fs = require('fs');
const vm = require('vm');
const src = fs.readFileSync('./order_system.js','utf8');
function norm(v){return String(v??'').toLowerCase().replace(/[‐‑‒–—]/g,'-').replace(/\s+/g,' ').trim()}
const body = src.match(/findService\(text\) \{([\s\S]*?)\n  \}/)[1];
const fn = vm.runInNewContext(`(function(text){${body}})` , { norm });
const tests = [
 ['1', null], ['2', null], ['Order 1','SAIN'], ['Order1','SAIN'], ['/order 1','SAIN'], ['order 2','BIOMETRIC'], ['/order 2','BIOMETRIC'], ['Nid 2',null]
];
for (const [input,want] of tests){ const got=fn(input); if(got!==want) throw new Error(`${input}: ${got} != ${want}`); }
console.log('PASS strict order numeric mention tests');
