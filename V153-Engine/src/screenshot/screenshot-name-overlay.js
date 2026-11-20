'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { resolveVerifiedNames } = require('./verified-name-resolver');

const OVERLAY_IDS = Object.freeze(['firstBn', 'lastBn', 'firstEn', 'lastEn']);

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character]);
}

function validateCoordinates(coordinates) {
  if (!coordinates || typeof coordinates !== 'object') throw new Error('BDRIS name overlay coordinates configured হয়নি');
  const missing = OVERLAY_IDS.filter(id => {
    const item = coordinates[id];
    return !item || !Number.isFinite(Number(item.x)) || !Number.isFinite(Number(item.y)) ||
      !Number.isFinite(Number(item.fontSize)) || Number(item.fontSize) <= 0;
  });
  if (missing.length) throw new Error(`BDRIS name overlay coordinates missing/invalid: ${missing.join(', ')}`);
}

function createOverlaySvg(width, height, names, coordinates, fontData) {
  const texts = OVERLAY_IDS.map(id => {
    const point = coordinates[id];
    const fontSize = Number(point.fontSize);
    const family = point.fontFamily || 'Noto Sans Bengali';
    const fill = point.color || '#111111';
    const anchor = point.anchor || 'start';
    const weight = point.fontWeight || '400';
    const maxWidth = Number(point.maxWidth || 0);
    const clip = maxWidth > 0
      ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"`
      : '';
    return `<text id="${id}" x="${Number(point.x)}" y="${Number(point.y)}" font-family="${xmlEscape(family)}" font-size="${fontSize}" font-weight="${xmlEscape(weight)}" fill="${xmlEscape(fill)}" text-anchor="${xmlEscape(anchor)}" dominant-baseline="alphabetic"${clip}>${xmlEscape(names[id])}</text>`;
  }).join('');
  const fontFace = fontData
    ? `<style>@font-face{font-family:'Noto Sans Bengali';src:url(data:font/ttf;base64,${fontData}) format('truetype');font-weight:100 900}</style>`
    : '';
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${fontFace}${texts}</svg>`);
}

function serializeSessionTask(session, task) {
  if (!session || typeof task !== 'function') throw new Error('Session ও task আবশ্যক');
  const next = (session.screenshotOverlayTail || Promise.resolve()).catch(() => {}).then(task);
  session.screenshotOverlayTail = next;
  return next;
}

async function overlayScreenshot({ originalScreenshot, finalScreenshot, person, coordinates, fontPath }) {
  if (!originalScreenshot || !finalScreenshot) throw new Error('Original ও Final Screenshot path আবশ্যক');
  const originalPath = path.resolve(originalScreenshot);
  const finalPath = path.resolve(finalScreenshot);
  if (originalPath === finalPath) throw new Error('Original Screenshot overwrite করা যাবে না');
  if (!fs.existsSync(originalPath)) throw new Error(`Original Screenshot পাওয়া যায়নি: ${originalPath}`);

  const resolved = resolveVerifiedNames(person);
  if (!resolved.valid) {
    const error = new Error(`Verified name validation failed; missing=${resolved.missing.join(',') || 'none'} invalid=${resolved.invalid.join(',') || 'none'}`);
    error.code = 'VERIFIED_NAMES_INVALID';
    error.validation = resolved;
    throw error;
  }
  validateCoordinates(coordinates);

  const originalHash = crypto.createHash('sha256').update(fs.readFileSync(originalPath)).digest('hex');
  const metadata = await sharp(originalPath).metadata();
  if (!metadata.width || !metadata.height) throw new Error('Original Screenshot-এর resolution পড়া যায়নি');

  let fontData = '';
  if (fontPath && fs.existsSync(fontPath)) fontData = fs.readFileSync(fontPath).toString('base64');
  const svg = createOverlaySvg(metadata.width, metadata.height, resolved, coordinates, fontData);
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  await sharp(originalPath).composite([{ input: svg, left: 0, top: 0 }]).png().toFile(finalPath);

  const finalMetadata = await sharp(finalPath).metadata();
  const finalHash = crypto.createHash('sha256').update(fs.readFileSync(finalPath)).digest('hex');
  if (finalMetadata.width !== metadata.width || finalMetadata.height !== metadata.height) {
    try { fs.unlinkSync(finalPath); } catch (_) {}
    throw new Error('Overlay Screenshot resolution original-এর সঙ্গে মেলেনি');
  }
  const afterOriginalHash = crypto.createHash('sha256').update(fs.readFileSync(originalPath)).digest('hex');
  if (afterOriginalHash !== originalHash) {
    try { fs.unlinkSync(finalPath); } catch (_) {}
    throw new Error('Original Screenshot পরিবর্তিত হয়েছে; final image বাতিল করা হয়েছে');
  }

  return {
    originalScreenshot: originalPath,
    finalScreenshot: finalPath,
    width: metadata.width,
    height: metadata.height,
    originalSha256: originalHash,
    finalSha256: finalHash,
    names: resolved
  };
}

module.exports = { overlayScreenshot, validateCoordinates, createOverlaySvg, serializeSessionTask, OVERLAY_IDS };
