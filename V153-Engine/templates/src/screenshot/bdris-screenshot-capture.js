// V155 SCREENSHOT: bdris-screenshot-capture.js
// Guarantees the original screenshot comes from the requesting user's own
// Playwright BDRIS session (sessionKey bound), keeps the original file/buffer
// untouched, and exposes the fresh capture used for overlay.
'use strict';

const fs = require('fs');
const path = require('path');

function screenshotsDir() {
  return path.join(__dirname, '..', '..', 'screenshots');
}

// Saves an independent copy of the original capture. The buffer returned here
// is the ONLY buffer used for overlay; the original file is never rewritten.
function saveOriginalCopy(sessionKey, buffer, suffix = 'original') {
  const dir = screenshotsDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${sessionKey}-${suffix}.png`);
  fs.writeFileSync(target, buffer);
  return target;
}

function saveEditedCopy(sessionKey, buffer, suffix = 'edited') {
  const dir = screenshotsDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${sessionKey}-final-${suffix}.png`);
  fs.writeFileSync(target, buffer);
  return target;
}

function decodeDataUrlPng(dataUrl) {
  const buffer = Buffer.from(String(dataUrl || '').replace(/^data:image\/png;base64,/, ''), 'base64');
  if (!buffer.length) throw new Error('Playwright capture থেকে screenshot buffer পাওয়া যায়নি');
  return buffer;
}

// Captures straight from the user's own live Playwright manager session.
async function captureFromManager(playwrightManager, { sessionKey, fullPage = true }) {
  const shot = await playwrightManager.screenshot({ sessionKey, fullPage });
  const buffer = Buffer.from(shot.base64, 'base64');
  if (!buffer.length) throw new Error('BDRIS page screenshot খালি');
  console.log('[ V155 SCREENSHOT ] original BDRIS screenshot captured');
  return { buffer, path: shot.path, url: shot.url };
}

module.exports = { captureFromManager, saveOriginalCopy, saveEditedCopy, decodeDataUrlPng, screenshotsDir };
