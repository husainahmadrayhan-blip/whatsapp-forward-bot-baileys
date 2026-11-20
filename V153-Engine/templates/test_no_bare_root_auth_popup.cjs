const fs=require('fs');
const s=fs.readFileSync(require('path').join(__dirname,'src/public-review-tunnel.js'),'utf8');
const checks=[
  ['bare root is rejected before auth challenge',s.includes("if(bareRoot){res.writeHead(403")],
  ['valid review token remains supported',s.includes("u.searchParams.has('review') && tokenRe.test")],
  ['full parser remains password protected',s.includes("if(fullApi||fullPath){if(!fullAccessAuthorized(req))return challenge(res);")],
  ['full route remains available',s.includes("requestUrl.pathname==='/full'||requestUrl.pathname==='/full/'")]
];
for(const [name,ok] of checks){console.log((ok?'PASS: ':'FAIL: ')+name);if(!ok)process.exitCode=1;}
