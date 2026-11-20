'use strict';
const fs=require('fs');
const source=fs.readFileSync(require('path').join(__dirname,'src/index.js'),'utf8');
const start=source.indexOf('async function ingestQuotedFormatAfterCommand');
const end=source.indexOf('\n\nfunction birthYearFromData',start);
if(start<0||end<0)throw new Error('quoted intake function not found');
const fn=source.slice(start,end);
if(fn.includes("if(!verdict.isFormat){await send(jid,'এই quoted message-টি Format condition পূরণ করেনি:")) {
  throw new Error('quoted application intake still rejects on Strong Regex');
}
if(!fn.includes("'regex-bypassed-for-application'"))throw new Error('bypass marker missing');
if(!fn.includes("if(verdict.isFormat) updateFormatIntake"))throw new Error('only genuine Format may create a Format intake record');
if(!fn.includes("session.state='collecting-documents'"))throw new Error('quoted application input does not continue into document intake');
console.log('PASS: quoted application input bypasses Format-only Strong Regex rejection');
