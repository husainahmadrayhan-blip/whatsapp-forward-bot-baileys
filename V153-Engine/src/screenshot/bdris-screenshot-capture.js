// V155: Orchestrates the whole last-page screenshot pipeline for ONE session.
// Everything lives in local variables per call: no global shared name state,
// so concurrent/multi-user tasks can never mix names.
const fs = require('fs');
const path = require('path');
const { resolveVerifiedNames } = require('./verified-name-resolver');
const { overlayNamesOnScreenshot } = require('./screenshot-name-overlay');
const { validateFinalScreenshot } = require('./screenshot-validation');

function log(step, detail = '') {
  console.log(`[ V155 SCREENSHOT ] ${step}${detail ? ' :: ' + detail : ''}`);
}

async function buildFinalScreenshot({ sessionKey, applicationId, verifiedJson, original }) {
  // original: manager.screenshotWithNameSlots() result for THIS sessionKey only.
  if (!original?.base64) {
    log('FAILED: original capture', 'no original BDRIS screenshot buffer');
    return { ok: false, stage: 'CAPTURE', reason: 'ORIGINAL_SCREENSHOT_MISSING' };
  }
  log('original BDRIS screenshot captured', `${sessionKey} -> ${path.basename(original.path || '')}`);
  const originalBuffer = Buffer.from(original.base64, 'base64');

  const resolved = resolveVerifiedNames(verifiedJson);
  if (!resolved.ok) {
    log('FAILED: verified json', resolved.reason);
    return { ok: false, stage: 'VERIFIED_JSON', reason: resolved.reason };
  }
  log('verified JSON loaded', applicationId ? `application ${applicationId}` : '');
  const names = resolved.names;
  for (const [key, label] of [['firstBn', 'Bangla first name'], ['lastBn', 'Bangla last name'], ['firstEn', 'English first name'], ['lastEn', 'English last name']]) {
    if (names[key]) log(`${label} resolved`);
    else log(`${label} missing in verified JSON`, key);
  }

  const slots = ['firstBn', 'lastBn', 'firstEn', 'lastEn'].map(id => {
    const slot = original.slots?.[id] || {};
    return { id, value: names[id] || '', rect: slot.rect, bangla: /Bn$/.test(id), filled: slot.filled, found: slot.found };
  });

  let overlay;
  try {
    overlay = await overlayNamesOnScreenshot(originalBuffer, slots, detail => log(detail));
  } catch (error) {
    log('FAILED: overlay', error.message);
    return { ok: false, stage: 'OVERLAY', reason: error.message };
  }
  log('name overlay completed');

  const validation = await validateFinalScreenshot({
    originalBuffer, finalBuffer: overlay.buffer, names, drawn: overlay.drawn
  });
  if (!validation.ok) {
    log('FAILED: validation', validation.problems.join(', '));
    return { ok: false, stage: 'VALIDATION', reason: validation.problems.join(', ') };
  }
  log('image validation passed', `${validation.finalMeta.width}x${validation.finalMeta.height}`);

  const finalPath = String(original.path || '').replace(/-final\.png$/, '-final-named.png');
  try { fs.writeFileSync(finalPath, overlay.buffer); }
  catch (error) {
    log('FAILED: final file write', error.message);
    return { ok: false, stage: 'WRITE', reason: error.message };
  }
  return {
    ok: true,
    sessionKey, applicationId: applicationId || '',
    originalPath: original.path, originalBuffer,
    finalPath, finalBuffer: overlay.buffer,
    dataUrl: `data:image/png;base64,${overlay.buffer.toString('base64')}`,
    drawn: overlay.drawn,
    width: validation.finalMeta.width, height: validation.finalMeta.height
  };
}

module.exports = { buildFinalScreenshot };
