const assert = require('assert');
const { analyzeMedia } = require('./office_matcher');
(async () => {
  const ogg = Buffer.from('OggS' + '\0'.repeat(40)).toString('base64');
  const a = await analyzeMedia({ data: ogg, mimetype: 'audio/ogg' });
  assert.equal(a.kind, 'unsupported');
  const b = await analyzeMedia({ data: ogg, mimetype: 'image/jpeg' });
  assert.equal(b.kind, 'unsupported');
  const pdf = Buffer.from('%PDF-1.7\n').toString('base64');
  const c = await analyzeMedia({ data: pdf, mimetype: 'application/octet-stream' });
  assert.equal(c.kind, 'pdf');
  console.log('office media signature tests: PASS');
})().catch(e => { console.error(e); process.exit(1); });
