'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const sharp = require('sharp');
function xml(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;'); }
function wrapText(value, maxChars = 105) {
  const lines = [];
  for (const raw of String(value || '').split(/\r?\n/)) {
    if (!raw) { lines.push(' '); continue; }
    let line = '';
    for (const word of raw.split(/\s+/)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= maxChars) line += ' ' + word;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}
async function pdfPages(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-pdf-'));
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
    execFileSync(exe, ['-png', '-r', '130', input, prefix], { windowsHide: true, stdio: 'pipe', timeout: 120000 });
    const files = fs.readdirSync(dir).filter(x => /^page-\d+\.png$/i.test(x))
      .sort((a,b) => Number(a.match(/-(\d+)/)[1]) - Number(b.match(/-(\d+)/)[1]));
    if (!files.length) throw new Error('PDF থেকে কোনো পৃষ্ঠা Image করা যায়নি');
    return files.map(name => fs.readFileSync(path.join(dir, name)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
async function prepareDocument(media, app, documentSerial, totalDocuments, pageStart = 1) {
  if (!media?.data) throw new Error('Document media data missing');
  const source = Buffer.from(media.data, 'base64');
  if (!source.length) throw new Error('Empty document');
  const isPdf = /pdf/i.test(String(media.mimetype || '')) || /\.pdf$/i.test(String(media.filename || ''));
  const pages = isPdf ? await pdfPages(source) : [source];
  const originalText = String(app?.originalSubmissionText || '').trim();
  const results = [];
  for (let i = 0; i < pages.length; i++) {
    const base = sharp(pages[i], { failOn: 'none' }).rotate();
    const meta = await base.metadata();
    const resized = await base.resize({ width: Math.min(1800, Math.max(800, Number(meta.width || 1200))), withoutEnlargement: true }).png().toBuffer();
    const resizedMeta = await sharp(resized).metadata();
    const w = Number(resizedMeta.width || 1200);
    const serialLine = totalDocuments > 1
      ? 'Document ' + String(documentSerial).padStart(2,'0') + (isPdf ? ' • PDF Page ' + (i+1) + '/' + pages.length : '')
      : (isPdf ? 'PDF Page ' + (i+1) + '/' + pages.length : '');
    const lines = wrapText(originalText, Math.max(55, Math.floor(w / 13)));
    const headerLines = [serialLine, 'Original WhatsApp Text:', ...lines].filter((x,idx) => x || idx === 0);
    const fontSize = Math.max(15, Math.min(23, Math.floor(w / 65)));
    const lineHeight = Math.round(fontSize * 1.55), pad = 22;
    const bannerHeight = Math.max(58, pad * 2 + headerLines.length * lineHeight);
    const textSvg = '<svg width="' + w + '" height="' + bannerHeight + '" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#ffffff"/><rect x="0" y="0" width="9" height="100%" fill="#137a45"/>' +
      headerLines.map((line,idx) => '<text x="' + pad + '" y="' + (pad + fontSize + idx*lineHeight) + '" font-family="Nirmala UI, Arial, sans-serif" font-size="' + fontSize + '" font-weight="' + (idx===0 ? 700 : 500) + '" fill="' + (idx===0 && serialLine ? '#b42318' : '#111827') + '">' + xml(line) + '</text>').join('') + '</svg>';
    const out = await sharp({ create: { width:w, height:bannerHeight + Number(resizedMeta.height || 1), channels:3, background:'#ffffff' } })
      .composite([{ input:Buffer.from(textSvg), top:0, left:0 }, { input:resized, top:bannerHeight, left:0 }])
      .jpeg({ quality:90, mozjpeg:true }).toBuffer();
    results.push({ data:out.toString('base64'), mimetype:'image/jpeg',
      filename:String(app.applicationNumber || 'application') + '-doc-' + documentSerial + '-page-' + (pageStart+i) + '.jpg',
      pageNumber:i+1, pageCount:pages.length });
  }
  return results;
}
module.exports = { prepareDocument };
