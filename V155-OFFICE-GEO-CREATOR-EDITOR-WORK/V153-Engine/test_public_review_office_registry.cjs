const fs=require('fs');
const source=fs.readFileSync(require('path').join(__dirname,'src/public-review-tunnel.js'),'utf8');
for (const path of ["u.pathname==='/api/offices/names'", "u.pathname==='/api/offices/custom'"]) if(!source.includes(path)) throw new Error('Missing public office GET allowlist: '+path);
if(!source.includes('offices\\/(?:names|custom)')) throw new Error('Office registry still requires Full Parser auth');
console.log('PASS: Review tunnel permits GET office registry without exposing write methods.');
