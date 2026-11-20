'use strict';

const DEFAULT_PREVIEW_VIEWPORT = Object.freeze({ width: 1779, height: 1000 });

// Coordinates are calibrated against the supplied filled BDRIS Preview sample
// at 1779 CSS pixels wide. The screenshot is captured at this viewport width
// so the BDRIS identity panel uses the same desktop/table layout.
const DEFAULT_NAME_COORDINATES = Object.freeze({
  firstBn: Object.freeze({ x: 678, y: 355, fontSize: 13, fontFamily: 'Noto Sans Bengali', color: '#111111', fontWeight: '700' }),
  lastBn: Object.freeze({ x: 1242, y: 355, fontSize: 13, fontFamily: 'Noto Sans Bengali', color: '#111111', fontWeight: '700' }),
  firstEn: Object.freeze({ x: 678, y: 390, fontSize: 12, fontFamily: 'Arial, sans-serif', color: '#111111', fontWeight: '700' }),
  lastEn: Object.freeze({ x: 1242, y: 390, fontSize: 12, fontFamily: 'Arial, sans-serif', color: '#111111', fontWeight: '700' })
});

function resolvePreviewScreenshotLayout(rawCoordinates) {
  const raw = String(rawCoordinates || '').trim();
  if (!raw) {
    return {
      viewport: { ...DEFAULT_PREVIEW_VIEWPORT },
      coordinates: Object.fromEntries(Object.entries(DEFAULT_NAME_COORDINATES).map(([key, value]) => [key, { ...value }])),
      source: 'built-in-reference-layout'
    };
  }
  let coordinates;
  try { coordinates = JSON.parse(raw); }
  catch (_) { throw new Error('BDRIS_SCREENSHOT_NAME_COORDINATES valid JSON নয়'); }
  if (!coordinates || typeof coordinates !== 'object' || Array.isArray(coordinates)) {
    throw new Error('BDRIS_SCREENSHOT_NAME_COORDINATES object হতে হবে');
  }
  return {
    viewport: { ...DEFAULT_PREVIEW_VIEWPORT },
    coordinates,
    source: 'environment-override'
  };
}

module.exports = { DEFAULT_PREVIEW_VIEWPORT, DEFAULT_NAME_COORDINATES, resolvePreviewScreenshotLayout };
