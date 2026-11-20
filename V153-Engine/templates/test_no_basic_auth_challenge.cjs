const fs = require('fs');
const s = fs.readFileSync(require('path').join(__dirname, 'src', 'public-review-tunnel.js'), 'utf8');
const checks = [
  ['no Basic Auth challenge response', !/WWW-Authenticate\s*:\s*['\"]Basic/i.test(s)],
  ['Full Parser root is public without a token', /return !u\.searchParams\.has\('review'\) \|\| tokenRe\.test\(token\)/.test(s)],
  ['Review token still validated when supplied', /tokenRe\.test\(token\)/.test(s)],
  ['Full Parser parse endpoint allowed', /publicFullParse=req\.method==='POST'&&requestUrl\.pathname==='\/api\/parse'/.test(s)],
  ['Private key and admin endpoints remain blocked', /sensitiveLocalApi/.test(s)],
  ['AI usage endpoint remains blocked', /requestUrl\.pathname==='\/api\/ai-usage'/.test(s)],
];
let failed = false;
for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`); if (!ok) failed = true; }
if (failed) process.exit(1);
