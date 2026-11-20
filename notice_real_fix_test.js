const fs=require('fs');
const s=fs.readFileSync('./index.js','utf8');
if(!s.includes('NOTICE_AUTHORIZED_SENDER_IDS')) throw new Error('LID authorization missing');
if(!s.includes('const target = rawRecipient.includes')) throw new Error('recipient ID preservation missing');
if(!s.includes('c.officeId')) throw new Error('office-specific recipient filtering missing');
console.log('PASS: notice officer/LID/office-recipient fix');
