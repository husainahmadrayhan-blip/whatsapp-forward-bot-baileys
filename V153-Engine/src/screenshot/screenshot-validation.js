// V155: Validates the final edited screenshot before WhatsApp delivery.
// Any failure must block delivery of the final image.
const sharp = require('sharp');

function isPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
}

async function validateFinalScreenshot({ originalBuffer, finalBuffer, names, drawn }) {
  const problems = [];
  if (!Buffer.isBuffer(originalBuffer) || !originalBuffer.length) problems.push('ORIGINAL_SCREENSHOT_MISSING');
  if (!Buffer.isBuffer(finalBuffer) || !finalBuffer.length) problems.push('FINAL_SCREENSHOT_EMPTY');
  if (!names || typeof names !== 'object') problems.push('VERIFIED_JSON_MISSING');
  else {
    const provided = Object.values(names).filter(Boolean).length;
    if (!provided) problems.push('NAMES_ALL_MISSING');
    if (!drawn) problems.push('OVERLAY_NOT_APPLIED');
  }
  let originalMeta = null, finalMeta = null;
  try { originalMeta = isPng(originalBuffer) && await sharp(originalBuffer).metadata(); }
  catch { problems.push('ORIGINAL_CORRUPT'); }
  try { finalMeta = isPng(finalBuffer) && await sharp(finalBuffer).metadata(); }
  catch { problems.push('FINAL_CORRUPT'); }
  if (originalMeta && finalMeta && (originalMeta.width !== finalMeta.width || originalMeta.height !== finalMeta.height)) {
    problems.push('RESOLUTION_MISMATCH');
  }
  return { ok: problems.length === 0, problems, originalMeta, finalMeta };
}

module.exports = { validateFinalScreenshot, isPng };
