'use strict';

// A missing/blocked final image is a delivery warning, not a Preview/OTP failure.
// Unsafe original screenshots are deliberately never used as a fallback.
function resolvePreviewScreenshot(result) {
  if (!result?.previewOpened) {
    const error = new Error('Playwright Preview page খোলেনি');
    error.code = 'PREVIEW_NOT_OPENED';
    throw error;
  }

  const encoded = typeof result.screenshot === 'string'
    ? result.screenshot.replace(/^data:image\/png;base64,/i, '').trim()
    : '';
  const imageBuffer = encoded ? Buffer.from(encoded, 'base64') : Buffer.alloc(0);
  if (!imageBuffer.length) {
    return {
      previewOpened: true,
      imageBuffer: null,
      screenshotError: String(result.screenshotError || 'Playwright final screenshot পাওয়া যায়নি').slice(0, 700)
    };
  }

  return { previewOpened: true, imageBuffer, screenshotError: '' };
}

module.exports = { resolvePreviewScreenshot };
