'use strict';

const assert = require('assert');
const { resolvePreviewScreenshot } = require('./preview-screenshot-policy');

const missing = resolvePreviewScreenshot({
  previewOpened: true,
  screenshot: '',
  screenshotError: 'BDRIS_SCREENSHOT_NAME_COORDINATES configured হয়নি'
});
assert.strictEqual(missing.previewOpened, true);
assert.strictEqual(missing.imageBuffer, null);
assert.match(missing.screenshotError, /BDRIS_SCREENSHOT_NAME_COORDINATES/);

const validBytes = Buffer.from('png-test-data');
const available = resolvePreviewScreenshot({
  previewOpened: true,
  screenshot: `data:image/png;base64,${validBytes.toString('base64')}`
});
assert.deepStrictEqual(available.imageBuffer, validBytes);
assert.strictEqual(available.screenshotError, '');

assert.throws(
  () => resolvePreviewScreenshot({ previewOpened: false, screenshot: '' }),
  error => error.code === 'PREVIEW_NOT_OPENED'
);

console.log('Preview screenshot delivery policy tests passed: missing image does not block Preview/OTP; unsafe fallback is never used.');
