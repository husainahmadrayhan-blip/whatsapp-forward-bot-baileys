// V155 SCREENSHOT: screenshot-validation.js
// Final screenshot validation. Any failure blocks WhatsApp delivery of the
// edited image (the original capture is always kept untouched on disk).
'use strict';

const fs = require('fs');
const sharp = require('sharp');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

// Checks: original exists, verified JSON/names present, overlay produced a
// non-empty PNG file, and final resolution equals the original's.
async function validateFinalScreenshot({ originalBuffer, editedBuffer, editedPath, names }) {
  if (!Buffer.isBuffer(originalBuffer) || !originalBuffer.length) {
    return { ok: false, reason: 'original screenshot buffer পাওয়া যায়নি' };
  }
  if (!names || (!names.firstNameBn && !names.firstNameEn)) {
    return { ok: false, reason: 'verified JSON থেকে নামের value পাওয়া যায়নি' };
  }
  if (!isPng(editedBuffer) || !editedBuffer.length) {
    return { ok: false, reason: 'final image খালি বা corrupt' };
  }
  if (editedPath) {
    try {
      const stat = fs.statSync(editedPath);
      if (!stat.size) return { ok: false, reason: 'final image file খালি' };
    } catch (_) {
      return { ok: false, reason: 'final image file তৈরি হয়নি' };
    }
  }
  const [originalMeta, editedMeta] = await Promise.all([
    sharp(originalBuffer, { failOn: 'none' }).metadata(),
    sharp(editedBuffer, { failOn: 'none' }).metadata()
  ]);
  if (originalMeta.width !== editedMeta.width || originalMeta.height !== editedMeta.height) {
    return { ok: false, reason: `resolution mismatch ${originalMeta.width}x${originalMeta.height} vs ${editedMeta.width}x${editedMeta.height}` };
  }
  console.log('[ V155 SCREENSHOT ] image validation passed');
  return { ok: true, width: editedMeta.width, height: editedMeta.height };
}

module.exports = { validateFinalScreenshot, isPng };
