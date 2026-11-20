// V155 SCREENSHOT: orchestrator (index.js)
// Full pipeline for the BDRIS last-page screenshot:
//   1. real capture from the user's own Playwright BDRIS session
//   2. four name parts resolved from the Verified JSON
//   3. image-only overlay on the screenshot (form fill untouched)
//   4. validation (original untouched, resolution equal, non-corrupt output)
//   5. delivery through the existing shared Baileys sendImage
'use strict';

const { resolveVerifiedNames } = require('./verified-name-resolver');
const { overlayNamesOnScreenshot } = require('./screenshot-name-overlay');
const { validateFinalScreenshot } = require('./screenshot-validation');
const delivery = require('./screenshot-delivery');
const capture = require('./bdris-screenshot-capture');

// Runs the pipeline on an already-captured original buffer. Returns the edited
// buffer on success, or null when validation fails (caller then must NOT send
// the edited image; a separate fallback policy decides what to deliver).
async function buildFinalScreenshot({ sessionKey, applicationId, verifiedJson, originalBuffer, originalPath }) {
  const task = delivery.registerTask({ sessionKey, applicationId, verifiedJson });
  return delivery.withSessionLock(String(sessionKey || ''), async () => {
    delivery.attachOriginal(task, originalBuffer, originalPath || '');
    const resolved = resolveVerifiedNames(verifiedJson);
    if (!resolved.ok) {
      console.warn(`[ V155 SCREENSHOT ] FAILED at name resolution: ${resolved.error}`);
      return { ok: false, stage: 'name-resolution', error: resolved.error, task };
    }
    try {
      const overlayResult = await overlayNamesOnScreenshot(originalBuffer, resolved.names);
      const editedPath = capture.saveEditedCopy(sessionKey, overlayResult.buffer);
      const validation = await validateFinalScreenshot({
        originalBuffer, editedBuffer: overlayResult.buffer, editedPath, names: resolved.names
      });
      if (!validation.ok) {
        console.warn(`[ V155 SCREENSHOT ] FAILED at validation: ${validation.reason}`);
        return { ok: false, stage: 'validation', error: validation.reason, task };
      }
      delivery.attachFinal(task, overlayResult.buffer, editedPath);
      return { ok: true, editedBuffer: overlayResult.buffer, editedPath, names: resolved.names, missing: resolved.missing, task };
    } catch (error) {
      console.warn(`[ V155 SCREENSHOT ] FAILED at overlay: ${error.message}`);
      return { ok: false, stage: 'overlay', error: error.message, task };
    }
  });
}

module.exports = {
  buildFinalScreenshot,
  resolveVerifiedNames,
  overlayNamesOnScreenshot,
  validateFinalScreenshot,
  delivery,
  capture
};
