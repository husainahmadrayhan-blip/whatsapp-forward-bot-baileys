// V155 SCREENSHOT: screenshot-name-overlay.js
// Image-only overlay. The four verified name parts are drawn ON TOP of the real
// BDRIS last-page screenshot with sharp/SVG composite — BDRIS form fill is never
// touched. Resolution, crop, aspect ratio and every other pixel stay identical.
//
// Coordinates were measured on the real BDRIS last page (1380px reference width,
// Playwright fullPage capture):
//   left column  "নামের প্রথম অংশ বাংলায়    :"  colon ~x=518 → value baseline y≈374
//   left column  "নামের শেষ অংশ ইংরেজিতে    :"  colon ~x=518 → value baseline y≈464
//   right column "নামের শেষ অংশ বাংলায়     :"  colon ~x=955 → value baseline y≈353
//   right column "নামের প্রথম অংশ ইংরেজিতে  :"  colon ~x=955 → value baseline y≈409
// Coordinates scale proportionally with capture width (page layout is fixed-width).
'use strict';

const sharp = require('sharp');

const REFERENCE_WIDTH = 1380;
const BASE_ANCHORS = {
  firstNameBn: { x: 530, y: 374 },   // বাংলা প্রথম নাম (left column)
  lastNameBn:  { x: 966, y: 353 },   // বাংলা দ্বিতীয় নাম (right column)
  firstNameEn: { x: 966, y: 409 },   // English first name (right column)
  lastNameEn:  { x: 530, y: 464 }    // English last name (left column)
};

function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[char]);
}

// Bangla rendering follows the proven addApplicantNameHeader() pattern of this
// project: Nirmala UI via SVG <text> (librsvg/Pango shapes conjuncts, kars,
// fola and matras correctly). English case/spacing passes through untouched.
function overlaySvg(width, height, names) {
  const scale = width / REFERENCE_WIDTH;
  const bnSize = Math.max(12, Math.round(15 * scale));
  const enSize = Math.max(11, Math.round(14 * scale));
  const parts = [];
  const push = (key, value, font, size) => {
    if (!value) return;
    const anchor = BASE_ANCHORS[key];
    parts.push(`<text x="${Math.round(anchor.x * scale)}" y="${Math.round(anchor.y * scale)}" ` +
      `font-family="${font}" font-size="${size}" font-weight="600" fill="#111827">${xmlEscape(value)}</text>`);
  };
  push('firstNameBn', names.firstNameBn, 'Nirmala UI, Noto Sans Bengali, Vrinda, sans-serif', bnSize);
  push('lastNameBn', names.lastNameBn, 'Nirmala UI, Noto Sans Bengali, Vrinda, sans-serif', bnSize);
  push('firstNameEn', names.firstNameEn, 'Segoe UI, Arial, sans-serif', enSize);
  push('lastNameEn', names.lastNameEn, 'Segoe UI, Arial, sans-serif', enSize);
  // Full-canvas SVG: compositing clips to the overlay's own raster bounds, so a
  // partial-height SVG would drop the text entirely.
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join('')}</svg>`);
}

// originalPngBuffer is NEVER modified: a new edited buffer is returned.
async function overlayNamesOnScreenshot(originalPngBuffer, names) {
  if (!Buffer.isBuffer(originalPngBuffer) || !originalPngBuffer.length) {
    throw new Error('Original BDRIS screenshot buffer পাওয়া যায়নি');
  }
  if (!names || (!names.firstNameBn && !names.firstNameEn)) {
    throw new Error('নামের অংশ ছাড়া overlay করা হয়নি');
  }
  const meta = await sharp(originalPngBuffer, { failOn: 'none' }).metadata();
  const width = meta.width || 0;
  if (!width || !meta.height) throw new Error('Original screenshot-এর resolution পড়া যায়নি');

  const svg = overlaySvg(width, meta.height, names);
  let pipeline = sharp(originalPngBuffer, { failOn: 'none' })
    .composite([{ input: svg, left: 0, top: 0 }]);
  // Keep the exact channel layout of the original capture (composite promotes
  // RGB to RGBA; the original BDRIS capture is RGB).
  if ((meta.channels || 3) === 3) pipeline = pipeline.removeAlpha();
  const edited = await pipeline.png({ compressionLevel: 6 }).toBuffer();

  const outMeta = await sharp(edited, { failOn: 'none' }).metadata();
  if (outMeta.width !== meta.width || outMeta.height !== meta.height) {
    throw new Error(`Overlay-এ resolution পরিবর্তন হয়েছে: ${meta.width}x${meta.height} → ${outMeta.width}x${outMeta.height}`);
  }
  console.log('[ V155 SCREENSHOT ] name overlay completed');
  return { buffer: edited, width: meta.width, height: meta.height };
}

module.exports = { overlayNamesOnScreenshot, REFERENCE_WIDTH, BASE_ANCHORS };
