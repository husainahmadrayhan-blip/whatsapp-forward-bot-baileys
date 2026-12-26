'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const sharp = require('sharp');

async function pdfPages(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-collage-pdf-'));
  const input = path.join(dir, 'source.pdf');
  const prefix = path.join(dir, 'page');
  try {
    fs.writeFileSync(input, buffer);
    let exe = 'pdftoppm';
    try { execFileSync('where.exe', ['pdftoppm'], { windowsHide: true, stdio: 'ignore' }); }
    catch (_) {
      const known = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages',
        'oschwartz10612.Poppler_Microsoft.Winget.Source_8wekyb3d8bbwe', 'poppler-25.07.0', 'Library', 'bin', 'pdftoppm.exe');
      if (fs.existsSync(known)) exe = known;
    }
    execFileSync(exe, ['-png', '-r', '200', input, prefix], { windowsHide: true, stdio: 'pipe', timeout: 120000 });
    const files = fs.readdirSync(dir).filter(x => /^page-\d+\.png$/i.test(x))
      .sort((a,b) => Number(a.match(/-(\d+)/)[1]) - Number(b.match(/-(\d+)/)[1]));
    if (!files.length) throw new Error('PDF pages could not be rendered');
    return files.map(name => fs.readFileSync(path.join(dir, name)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function prepareApplicationCollage(mediaItems, app) {
  if (!Array.isArray(mediaItems) || !mediaItems.length) throw new Error('No application documents to collage');
  const tiles = [];
  for (const entry of mediaItems) {
    const media = entry.media || entry;
    if (!media?.data) throw new Error('Document media data missing');
    const source = Buffer.from(media.data, 'base64');
    if (!source.length) throw new Error('Empty document');
    const isPdf = /pdf/i.test(String(media.mimetype || '')) || /\.pdf$/i.test(String(media.filename || ''));
    const pages = isPdf ? await pdfPages(source) : [source];
    for (const page of pages) {
      const tile = await sharp(page, { failOn: 'none' }).rotate()
        .resize({ width: 1400, height: 2000, fit: 'inside', withoutEnlargement: true })
        .sharpen({ sigma: 0.8 })
        .flatten({ background: '#ffffff' }).jpeg({ quality: 94, mozjpeg: true }).toBuffer();
      const meta = await sharp(tile).metadata();
      tiles.push({ input: tile, width: Number(meta.width || 1400), height: Number(meta.height || 1800) });
    }
  }
  if (!tiles.length) throw new Error('No pages available for collage');
  const columns = tiles.length === 1 ? 1 : 2;
  const cellW = 1420, gap = 28, margin = 28;
  const rows = Math.ceil(tiles.length / columns);
  const rowHeights = [];
  for (let r = 0; r < rows; r++) {
    rowHeights.push(Math.max(...tiles.slice(r * columns, (r + 1) * columns).map(t => Math.round(t.height * Math.min(1, 1400 / t.width)))));
  }
  const width = margin * 2 + columns * cellW + (columns - 1) * gap;
  const height = margin * 2 + rowHeights.reduce((a,b) => a + b, 0) + (rows - 1) * gap;
  if (width > 4096 || height > 16000) throw new Error('Collage exceeds WhatsApp image dimensions; split source PDF or reduce pages');
  const composites = [];
  let y = margin, index = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns && index < tiles.length; c++, index++) {
      const tile = tiles[index];
      const left = margin + c * (cellW + gap) + Math.round((cellW - tile.width) / 2);
      composites.push({ input: tile.input, left, top: y });
    }
    y += rowHeights[r] + gap;
  }
  const output = await sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
    .composite(composites).jpeg({ quality: 93, mozjpeg: true }).toBuffer();
  return {
    data: output.toString('base64'),
    mimetype: 'image/jpeg',
    filename: String(app?.applicationNumber || 'application') + '-documents-collage.jpg'
  };
}
module.exports = { prepareApplicationCollage };
