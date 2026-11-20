'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { resolveVerifiedNames } = require('./verified-name-resolver');
const { overlayScreenshot, serializeSessionTask } = require('./screenshot-name-overlay');

const validPerson = () => ({
  firstNameBn: 'রবীন্দ্র\u200Bনাথ', lastNameBn: 'ঠাকুর',
  firstNameEn: 'McDONALD  John', lastNameEn: 'O’NEIL'
});
const coordinates = {
  firstBn: { x: 20, y: 45, fontSize: 20 },
  lastBn: { x: 20, y: 75, fontSize: 20 },
  firstEn: { x: 20, y: 105, fontSize: 18 },
  lastEn: { x: 20, y: 135, fontSize: 18 }
};

(async () => {
  const resolved = resolveVerifiedNames(validPerson());
  assert.strictEqual(resolved.valid, true, 'four exact fields should resolve');
  assert.strictEqual(resolved.firstBn, 'রবীন্দ্রনাথ', 'zero-width characters should be removed');
  assert.strictEqual(resolved.lastBn, 'ঠাকুর');
  assert.strictEqual(resolved.firstEn, 'McDONALD John', 'English case must be preserved');
  assert.strictEqual(resolved.lastEn, 'O’NEIL');

  const nfc = resolveVerifiedNames({ ...validPerson(), firstNameBn: 'কা\u09bf' });
  assert.strictEqual(nfc.firstBn, 'কাি'.normalize('NFC'));
  assert.strictEqual(resolveVerifiedNames({ ...validPerson(), lastNameEn: '   ' }).valid, false, 'empty field must fail');
  assert.deepStrictEqual(resolveVerifiedNames({ nameBn: 'পূর্ণ নাম', nameEn: 'Full Name' }).missing,
    ['firstNameBn', 'lastNameBn', 'firstNameEn', 'lastNameEn'], 'full-name aliases must never be split or used');
  assert.strictEqual(resolveVerifiedNames(null).valid, false, 'invalid JSON person must fail safely');
  assert.deepStrictEqual(resolveVerifiedNames(null).missing, ['firstNameBn', 'lastNameBn', 'firstNameEn', 'lastNameEn']);
  assert.strictEqual(resolveVerifiedNames({ ...validPerson(), firstNameEn: 42 }).valid, false, 'non-string name must fail');

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'v155-name-overlay-'));
  try {
    const original = path.join(temp, 'source.png');
    const final = path.join(temp, 'final.png');
    await sharp({ create: { width: 320, height: 180, channels: 4, background: '#ffffff' } }).png().toFile(original);
    const before = crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex');
    const fontPath = path.resolve(__dirname, '..', '..', '..', 'Make-Server', 'fonts', 'NotoSansBengali-Regular.ttf');
    const result = await overlayScreenshot({ originalScreenshot: original, finalScreenshot: final, person: validPerson(), coordinates, fontPath });
    const after = crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex');
    assert.strictEqual(before, after, 'original screenshot must remain byte-identical');
    assert.strictEqual(result.width, 320);
    assert.strictEqual(result.height, 180);
    assert.notStrictEqual(result.originalScreenshot, result.finalScreenshot);
    const finalMeta = await sharp(final).metadata();
    assert.strictEqual(finalMeta.width, 320, 'final resolution width must match');
    assert.strictEqual(finalMeta.height, 180, 'final resolution height must match');
    assert.notStrictEqual(result.finalSha256, result.originalSha256, 'overlay output must differ from the untouched original');
    const secondFinal = path.join(temp, 'second-user-final.png');
    const secondPerson = { ...validPerson(), firstNameBn: 'অন্য ব্যবহারকারী' };
    const second = await overlayScreenshot({ originalScreenshot: original, finalScreenshot: secondFinal, person: secondPerson, coordinates, fontPath });
    assert.notStrictEqual(second.finalSha256, result.finalSha256, 'different application names must produce isolated image output');
    await assert.rejects(() => overlayScreenshot({ originalScreenshot: original, finalScreenshot: original, person: validPerson(), coordinates }), /overwrite/);
    await assert.rejects(() => overlayScreenshot({ originalScreenshot: original, finalScreenshot: path.join(temp, 'bad.png'), person: { ...validPerson(), firstNameBn: '' }, coordinates }), /Verified name validation failed/);
    await assert.rejects(() => overlayScreenshot({ originalScreenshot: original, finalScreenshot: path.join(temp, 'no-coords.png'), person: validPerson(), coordinates: {} }), /coordinates missing/);

    // Two applications can run concurrently, while tasks within one session serialize.
    const sessionA = { screenshotOverlayTail: Promise.resolve() };
    const sessionB = { screenshotOverlayTail: Promise.resolve() };
    const order = [];
    let activeA = 0, maxActiveA = 0;
    const task = (session, label) => serializeSessionTask(session, async () => {
      activeA++; maxActiveA = Math.max(maxActiveA, activeA); order.push(`${label}:start`);
      await new Promise(resolve => setTimeout(resolve, 15));
      order.push(`${label}:end`); activeA--;
    });
    await Promise.all([task(sessionA, 'A1'), task(sessionA, 'A2'), task(sessionB, 'B1')]);
    assert.strictEqual(maxActiveA, 2, 'different application sessions may proceed concurrently');
    assert(order.indexOf('A1:end') < order.indexOf('A2:start'), 'same-session screenshot tasks must serialize');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  console.log('V155 verified-name resolver + SVG screenshot overlay regression checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
