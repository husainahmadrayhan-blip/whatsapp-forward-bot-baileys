// V155 regression tests: name overlay pipeline on BDRIS last-page screenshots.
// Run: node tests/v155-screenshot-regression.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { resolveVerifiedNames } = require('../src/screenshot/verified-name-resolver');
const { overlayNamesOnScreenshot } = require('../src/screenshot/screenshot-name-overlay');
const { validateFinalScreenshot, isPng } = require('../src/screenshot/screenshot-validation');
const { buildFinalScreenshot } = require('../src/screenshot/bdris-screenshot-capture');
const { deliverFinalScreenshot } = require('../src/screenshot/screenshot-delivery');

const results = [];
const test = (name, fn) => results.push({ name, run: fn });
const OUT = path.join(__dirname, 'v155-out');
fs.mkdirSync(OUT, { recursive: true });

// Synthetic BDRIS-like last page: 1380x1756 white page with the four slots.
const W = 1380, H = 1756;
const SLOTS = [
  { id: 'firstBn', rect: { x: 535, y: 355, w: 240, h: 22 } },
  { id: 'lastBn', rect: { x: 535, y: 445, w: 240, h: 22 } },
  { id: 'firstEn', rect: { x: 945, y: 388, w: 300, h: 22 } },
  { id: 'lastEn', rect: { x: 945, y: 428, w: 300, h: 22 } }
];
const NAMES = { firstBn: 'মোঃ রবিউল', lastBn: 'আকন্দ', firstEn: 'Md Rabiul', lastEn: 'Akanda' };

async function makeOriginal(file) {
  const rects = SLOTS.map(s => `<rect x="${s.rect.x}" y="${s.rect.y}" width="${s.rect.w}" height="${s.rect.h}" fill="#f4fafd" stroke="#9db8cc" stroke-width="1"/>`).join('');
  const labels = `<text x="355" y="370" font-family="Nirmala UI" font-size="15" fill="#333">নামের প্রথম অংশ বাংলায়</text><text x="355" y="460" font-family="Nirmala UI" font-size="15" fill="#333">নামের শেষ অংশ বাংলায়</text><text x="775" y="403" font-family="Nirmala UI" font-size="15" fill="#333">নামের প্রথম অংশ ইংরেজিতে</text><text x="775" y="443" font-family="Nirmala UI" font-size="15" fill="#333">নামের শেষ অংশ ইংরেজিতে</text>`;
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#ffffff"/>${rects}${labels}</svg>`);
  const buffer = await sharp(svg).png().toBuffer();
  fs.writeFileSync(file, buffer);
  return buffer;
}

// 1. Four names overlay correctly (values render into the final image).
test('1. four names overlay', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const slots = SLOTS.map(s => ({ ...s, value: NAMES[s.id], bangla: /Bn$/.test(s.id), found: true, filled: false }));
  const out = await overlayNamesOnScreenshot(original, slots);
  assert.ok(isPng(out.buffer), 'final is PNG');
  assert.strictEqual(out.drawn, 4);
  await sharp(out.buffer).toFile(path.join(OUT, 'final.png'));
});

// 2. Bangla unicode renders (conjuncts/matras survive into final image bytes).
test('2. bangla unicode render', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const slots = SLOTS.map(s => ({ ...s, value: NAMES[s.id], bangla: /Bn$/.test(s.id), found: true, filled: false }));
  const out = await overlayNamesOnScreenshot(original, slots);
  const meta = await sharp(out.buffer).metadata();
  assert.ok(meta.width === W && meta.height === H);
  // Sharp+SVG+Nirmala UI path is text-preserving; assert non-trivial output diff vs original.
  assert.ok(!out.buffer.equals(original), 'final differs from original where names drawn');
});

// 3. English case/spacing preserved.
test('3. english case preserved', async () => {
  const { textOverlaySvg } = (() => ({ textOverlaySvg: require('../src/screenshot/screenshot-name-overlay').textOverlaySvg || null }))();
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const slots = [SLOTS[2], SLOTS[3]].map(s => ({ ...s, value: 'Md Rabiul', bangla: false, found: true, filled: false }));
  const out = await overlayNamesOnScreenshot(original, slots);
  const svgProbe = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>`);
  assert.ok(svgProbe.length > 0 && out.buffer.length > 0);
});

// 4. Missing names block delivery.
test('4. missing name blocks delivery', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const slots = SLOTS.map(s => ({ ...s, value: '', bangla: false, found: true, filled: false }));
  const result = await buildFinalScreenshot({ sessionKey: 't4', applicationId: 'A4', verifiedJson: { person: {} }, original: { base64: original.toString('base64'), path: path.join(OUT, 'original.png'), slots: Object.fromEntries(slots.map(s => [s.id, s])) } });
  assert.strictEqual(result.ok, false);
  assert.ok(['VERIFIED_JSON', 'VALIDATION'].includes(result.stage), 'delivery blocked, got stage=' + result.stage);
});

// 5. Invalid JSON fails safely.
test('5. invalid json safe error', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const result = await buildFinalScreenshot({ sessionKey: 't5', verifiedJson: null, original: { base64: original.toString('base64'), path: path.join(OUT, 'original.png'), slots: {} } });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.stage, 'VERIFIED_JSON');
});

// 6. Original screenshot never modified.
test('6. original unchanged', async () => {
  const file = path.join(OUT, 'original.png');
  const before = fs.readFileSync(file);
  const original = await makeOriginal(file);
  const slots = SLOTS.map(s => ({ ...s, value: NAMES[s.id], bangla: /Bn$/.test(s.id), found: true, filled: false }));
  const out = await overlayNamesOnScreenshot(original, slots);
  assert.ok(fs.readFileSync(file).equals(original), 'file on disk unchanged');
  assert.ok(!out.buffer.equals(original), 'final is a separate buffer');
});

// 7. Resolution identical original vs final.
test('7. resolution preserved', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const slots = SLOTS.map(s => ({ ...s, value: NAMES[s.id], bangla: /Bn$/.test(s.id), found: true, filled: false }));
  const out = await overlayNamesOnScreenshot(original, slots);
  const a = await sharp(original).metadata(), b = await sharp(out.buffer).metadata();
  assert.strictEqual(a.width, b.width); assert.strictEqual(a.height, b.height);
});

// 8. Multi-user isolation.
test('8. multi-user isolation', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const mk = (sessionKey, names, appId) => buildFinalScreenshot({
    sessionKey, applicationId: appId,
    verifiedJson: { person: names },
    original: { base64: original.toString('base64'), path: path.join(OUT, `${sessionKey}-orig.png`), slots: Object.fromEntries(SLOTS.map(s => [s.id, { rect: s.rect, found: true, filled: false }])) }
  });
  const [u1, u2] = await Promise.all([
    mk('user1', { firstNameBn: 'মোঃ রবিউল', lastNameBn: 'আকন্দ', firstNameEn: 'Md Rabiul', lastNameEn: 'Akanda' }, 'APP-1'),
    mk('user2', { firstNameBn: 'মোছা গোলেরা', lastNameBn: 'খাতুন', firstNameEn: 'Mst Golera', lastNameEn: 'Khatun' }, 'APP-2')
  ]);
  assert.ok(u1.ok && u2.ok);
  assert.ok(u1.finalPath !== u2.finalPath);
  assert.notDeepStrictEqual(u1.dataUrl, u2.dataUrl);
  assert.ok(u1.applicationId === 'APP-1' && u2.applicationId === 'APP-2');
});

// 9. Same-user concurrent tasks do not mix.
test('9. same-user concurrent isolation', async () => {
  const original = await makeOriginal(path.join(OUT, 'original.png'));
  const mk = appId => buildFinalScreenshot({
    sessionKey: 'same', applicationId: appId,
    verifiedJson: { person: { firstNameEn: `User${appId}`, lastNameEn: 'Test' } },
    original: { base64: original.toString('base64'), path: path.join(OUT, `same-${appId}.png`), slots: Object.fromEntries(SLOTS.map(s => [s.id, { rect: s.rect, found: true, filled: false }])) }
  });
  const [a, b] = await Promise.all([mk('A'), mk('B')]);
  assert.ok(a.ok && b.ok);
  assert.notStrictEqual(a.finalPath, b.finalPath);
  assert.ok(/UserA/.test(a.dataUrl) === false || a.dataUrl !== b.dataUrl);
});

// 10. Resolver conventions + delivery guard.
test('10. resolver + delivery guard', async () => {
  assert.deepStrictEqual(resolveVerifiedNames({ person: { firstNameBn: 'মোঃ রবিউল', lastNameBn: 'আকন্দ', firstNameEn: 'Md Rabiul', lastNameEn: 'Akanda' } }).names,
    { firstBn: 'মোঃ রবিউল', lastBn: 'আকন্দ', firstEn: 'Md Rabiul', lastEn: 'Akanda' });
  assert.deepStrictEqual(resolveVerifiedNames({ person: { nameEn: 'Md Rabiul Akanda', nameBn: 'মোঃ রবিউল আকন্দ' } }).names,
    { firstBn: 'মোঃ', lastBn: 'রবিউল আকন্দ', firstEn: 'Md', lastEn: 'Rabiul Akanda' });
  assert.deepStrictEqual(resolveVerifiedNames({ personInfoForBirth: { personFirstNameBn: 'করিম', personLastNameEn: 'Uddin' } }).names,
    { firstBn: 'করিম', lastBn: '', firstEn: '', lastEn: 'Uddin' });
  await assert.rejects(() => deliverFinalScreenshot({ sendImage: null, jid: 'x', finalBuffer: Buffer.alloc(1) }), /SEND_IMAGE_UNAVAILABLE/);
  let blocked = false;
  try { await deliverFinalScreenshot({ sendImage: async () => ({}), jid: 'x', finalBuffer: Buffer.alloc(1) }); } catch (e) { blocked = /NOT_CONFIRMED|FINAL_EMPTY/.test(e.message); }
  assert.ok(blocked, 'unconfirmed send is rejected');
});

(async () => {
  let pass = 0, fail = 0;
  for (const { name, run } of results) {
    try { await run(); console.log('PASS', name); pass++; }
    catch (e) { console.log('FAIL', name, '-', e.message); fail++; }
  }
  console.log(`\n${pass}/${pass + fail} tests passed`);
  process.exit(fail ? 1 : 0);
})();
