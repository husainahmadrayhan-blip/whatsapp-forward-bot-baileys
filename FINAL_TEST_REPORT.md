# FINAL TEST REPORT

## Baseline and dependencies
- Node target: 24.x
- whatsapp-web.js: 1.34.6
- puppeteer: 24.38.0
- puppeteer-core: 24.38.0

## Application/document flow
- Application before document: PASS
- Document before Application: PASS
- Incomplete/unaccepted Application blocks Office submission: PASS
- One document is submitted immediately: PASS
- Two/three documents are submitted immediately: PASS
- Same Application keeps same Office Serial: PASS
- New Application gets new Session + new Serial: PASS
- Six-document maximum: PASS
- Seventh document rejected: PASS
- Duplicate/re-emitted document protection: PASS
- Multi-Application ambiguity: PASS
- Explicit later Application Number mention routes document correctly: PASS
- Age/ordinary text not forwarded to Office: PASS
- Application/DOB text not forwarded as a document: PASS
- Failed Office submission has no false customer confirmation: PASS
- Format priority and Format Group flow: PASS
- Runtime WhatsApp Web LID MessageId normalization: PASS

## Office certificate delivery
- Image exact full DOB matching: PASS
- Image name matching after DOB: PASS
- PDF text extraction: PASS
- PDF year+month matching followed by name matching: PASS
- Bangla/English cross-script name matching: PASS
- Certificate delivered only as media with completion caption: PASS
- Delivery sequence ১/২ then ২/২: PASS

## Input corpus
- 100 Application input variants: PASS
- 100 Format input variants: PASS
- Total variant cases: 200 PASS

## Commands
- `node --check index.js`: PASS
- `node --check office_matcher.js`: PASS
- `node message_variants_test.js`: PASS
- `node certificate_match_test.js`: PASS
- `npm test`: PASS

## Windows PDF/OCR note
PDF text extraction uses `pdftotext`; scanned PDF fallback uses `pdftoppm` plus the configured Tesseract OCR path. On Windows, these executables must be available on PATH or configured in `config.js`.
