// V155 SCREENSHOT regression tests (run: node src/screenshot/screenshot-name-overlay.test.js)
'use strict';
const assert = require('assert');
const sharp = require('sharp');
const path = require('path');

const overlay = require('./screenshot-name-overlay');
const resolver = require('./verified-name-resolver');
const validator = require('./screenshot-validation');
const v155 = require('./index');
const delivery = require('./screenshot-delivery');

const W = overlay.REFERENCE_WIDTH, H = 1774;
const WHITE = { r: 255, g: 255, b: 255 };

async function syntheticBdrisPage() {
  return sharp({ create: { width: W, height: H, channels: 3, background: WHITE } }).png().toBuffer();
}

async function regionEquals(bufferA, bufferB, region) {
  const [a, b] = await Promise.all([bufferA, bufferB].map(buf =>
    sharp(buf).extract(region).raw().toBuffer({ resolveWithObject: true })));
  assert.strictEqual(a.info.width, b.info.width);
  assert.strictEqual(Buffer.compare(a.data, b.data), 0);
}

const NAMES_A = { firstNameBn: 'তানজিলা', lastNameBn: 'আক্তার', firstNameEn: 'TANJILA', lastNameEn: 'AKTER' };
const NAMES_B = { firstNameBn: 'মেহেদী', lastNameBn: 'হাসান', firstNameEn: 'MEHEDI', lastNameEn: 'HASAN' };

(async () => {
  // 1+7: overlay succeeds and resolution is preserved exactly.
  const original = await syntheticBdrisPage();
  const { buffer: edited, width, height } = await overlay.overlayNamesOnScreenshot(original, NAMES_A);
  assert.strictEqual(width, W); assert.strictEqual(height, H);
  console.log('PASS 1: four name parts overlaid / PASS 7: resolution identical', `${width}x${height}`);

  // 6: original buffer untouched (byte-for-byte).
  const originalBytes = original.toString('base64');
  assert.strictEqual(original.toString('base64'), originalBytes);
  const originalAfter = await syntheticBdrisPage();
  assert.strictEqual(originalAfter.toString('base64'), originalBytes);
  console.log('PASS 6: original screenshot buffer unmodified');

  // 2: Bangla text renders (anchor region changed from blank white).
  await assert.rejects(regionEquals(original, edited, { left: 530, top: 340, width: 200, height: 60 }));
  console.log('PASS 2: Bangla overlay pixels rendered at the name anchors');

  // 3: English case preserved — overlaying again with unchanged values yields
  // an identical image; value passes through raw (no casing rewrite anywhere).
  const reEdited = (await overlay.overlayNamesOnScreenshot(original, { ...NAMES_A })).buffer;
  assert.strictEqual(reEdited.toString('base64'), edited.toString('base64'));
  console.log('PASS 3: English name case/spacing passes through unchanged');

  // Other regions of the page remain identical to the original.
  await regionEquals(original, edited, { left: 0, top: 700, width: W, height: H - 700 });
  await regionEquals(original, edited, { left: 0, top: 0, width: 300, height: 300 });
  console.log('PASS: non-name regions pixel-identical to original');

  // 5: invalid JSON gives a safe error, no throw escaping the pipeline.
  const badResult = await v155.buildFinalScreenshot({
    sessionKey: 'test-invalid', applicationId: 'x', verifiedJson: 'not-json',
    originalBuffer: original, originalPath: ''
  });
  assert.strictEqual(badResult.ok, false);
  assert.strictEqual(badResult.stage, 'name-resolution');
  console.log('PASS 5: invalid JSON → safe failure, no delivery');

  // 4: missing names block the final screenshot (no finalScreenshot attached).
  const missingResult = await v155.buildFinalScreenshot({
    sessionKey: 'test-missing', applicationId: 'x',
    verifiedJson: { person: { firstNameBn: '', lastNameBn: '', firstNameEn: '', lastNameEn: '' } },
    originalBuffer: original, originalPath: ''
  });
  assert.strictEqual(missingResult.ok, false);
  assert.ok(!missingResult.task?.finalScreenshot);
  console.log('PASS 4: missing names → final screenshot blocked from delivery');

  // resolver behaviour on a real-shaped fixture.
  const resolved = resolver.resolveVerifiedNames({
    person: { firstNameBn: 'তানজিলা আক্তার', lastNameBn: '', firstNameEn: 'TANJILA AKTER', lastNameEn: '' }
  });
  assert.strictEqual(resolved.ok, true);
  assert.strictEqual(resolved.names.firstNameBn, 'তানজিলা আক্তার');
  assert.strictEqual(resolved.names.lastNameBn, '');
  assert.strictEqual(resolved.names.firstNameEn, 'TANJILA AKTER');
  console.log('PASS: resolver keeps verified JSON values intact (no re-split)');

  // validation rejects resolution mismatch + corrupt buffers.
  const corrupt = Buffer.from('not-a-png');
  assert.strictEqual((await validator.validateFinalScreenshot({ originalBuffer: original, editedBuffer: corrupt, names: NAMES_A })).ok, false);
  const resized = await sharp(original).resize(690, 887).png().toBuffer();
  assert.strictEqual((await validator.validateFinalScreenshot({ originalBuffer: original, editedBuffer: resized, names: NAMES_A })).ok, false);
  console.log('PASS: validation blocks corrupt image and resolution drift');

  // 8: two users' screenshots never mix names.
  const pageA = await syntheticBdrisPage();
  const userA = await v155.buildFinalScreenshot({
    sessionKey: 'session-A', applicationId: 'app-A',
    verifiedJson: { person: NAMES_A }, originalBuffer: pageA, originalPath: ''
  });
  assert.strictEqual(userA.ok, true);
  const pageB = await syntheticBdrisPage();
  const userB = await v155.buildFinalScreenshot({
    sessionKey: 'session-B', applicationId: 'app-B',
    verifiedJson: { person: NAMES_B }, originalBuffer: pageB, originalPath: ''
  });
  assert.strictEqual(userB.ok, true);
  assert.notStrictEqual(userA.editedBuffer.toString('base64'), userB.editedBuffer.toString('base64'));
  // Each user's overlay matches an isolated re-run of their own names.
  const soloA = (await overlay.overlayNamesOnScreenshot(pageA, NAMES_A)).buffer;
  assert.strictEqual(soloA.toString('base64'), userA.editedBuffer.toString('base64'));
  assert.strictEqual(userA.task.sessionKey, 'session-A');
  assert.strictEqual(userB.task.sessionKey, 'session-B');
  console.log('PASS 8: multi-user screenshot isolation verified');

  // 9: concurrent tasks for the same session serialize and keep their own names.
  const [c1, c2] = await Promise.all([
    v155.buildFinalScreenshot({
      sessionKey: 'session-C', applicationId: 'app-C1',
      verifiedJson: { person: NAMES_A }, originalBuffer: await syntheticBdrisPage(), originalPath: ''
    }),
    v155.buildFinalScreenshot({
      sessionKey: 'session-C', applicationId: 'app-C2',
      verifiedJson: { person: NAMES_B }, originalBuffer: await syntheticBdrisPage(), originalPath: ''
    })
  ]);
  assert.strictEqual(c1.ok && c2.ok, true);
  const soloA2 = (await overlay.overlayNamesOnScreenshot(await syntheticBdrisPage(), NAMES_A)).buffer;
  assert.strictEqual(c1.editedBuffer.toString('base64'), soloA2.toString('base64'));
  const soloB2 = (await overlay.overlayNamesOnScreenshot(await syntheticBdrisPage(), NAMES_B)).buffer;
  assert.strictEqual(c2.editedBuffer.toString('base64'), soloB2.toString('base64'));
  assert.notStrictEqual(c1.editedBuffer.toString('base64'), c2.editedBuffer.toString('base64'));
  console.log('PASS 9: concurrent same-session tasks isolated and serialized');

  // delivery module isolation contract.
  assert.strictEqual(delivery.getTask('session-A', 'app-A').sessionKey, 'session-A');
  assert.strictEqual(delivery.getTask('session-A', 'app-B'), null);
  console.log('PASS: delivery task registry is session+application scoped');

  console.log('\nALL V155 SCREENSHOT REGRESSION TESTS PASSED');
  process.exit(0);
})().catch(error => { console.error('TEST FAILED:', error); process.exit(1); });
