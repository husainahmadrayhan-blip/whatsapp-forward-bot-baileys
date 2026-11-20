const fs = require('fs');
const s = fs.readFileSync(require('path').join(__dirname, 'src/public-review-tunnel.js'), 'utf8');
const env = fs.readFileSync(require('path').join(__dirname, '.env.example'), 'utf8');
const docs = fs.readFileSync(require('path').join(__dirname, 'TAILSCALE-FULL-PARSER-ACCESS-BN.md'), 'utf8');
const checks = [
  ['root Full Parser allowed without review token', /return !u\.searchParams\.has\('review'\) \|\| tokenRe\.test\(token\)/.test(s)],
  ['review token remains validated', /tokenRe\.test\(token\)/.test(s)],
  ['full parser parse endpoint allowed', /publicFullParse=req\.method==='POST'&&requestUrl\.pathname==='\/api\/parse'/.test(s)],
  ['static full parser assets allowed', /u\.pathname\.startsWith\('\/full\/assets\/'\)/.test(s)],
  ['AI usage endpoint blocked', /requestUrl\.pathname==='\/api\/ai-usage'/.test(s)],
  ['local key/config writes blocked', /local-\[\^\/\]\+/.test(s)],
  ['no HTTP Basic challenge code', !/WWW-Authenticate\s*:\s*['"]Basic/i.test(s)],
  ['obsolete Tailscale app credentials removed from env example', !/TAILSCALE_APP_(?:USER|PASSWORD)/.test(env)],
  ['docs state no HTTP username/password', /Username\/Password Login নেই/.test(docs)],
];
let failed=0;
for (const [name,ok] of checks) { console.log(`${ok?'PASS':'FAIL'}: ${name}`); if(!ok) failed++; }
if(failed) process.exit(1);
