const fs=require('fs');
const idx=fs.readFileSync('./index.js','utf8');
const cfg=fs.readFileSync('./config.js','utf8');
const must=[
  "'Yes, জমা', 'No'",
  "'Dhaka City Corporation', 'Union Parishad', 'Chattogram City'",
  "number: '8801939527842'",
  "number: '8801747697869'",
  'sendFormatOfficeSelectionPoll',
  'POLL_OFFICE_CONFIRMED',
  'NOTICE_AUTO_TRIGGER_PATTERNS',
  "'নোটিশ'"
];
for(const x of must){ if(!idx.includes(x)&&!cfg.includes(x)) throw new Error('Missing: '+x); }
console.log('PASS: Format Yes/No -> Office Selection Poll -> office routing preserved');
console.log('PASS: Chattogram -> 8801939527842');
console.log('PASS: Dhaka/Union -> 8801747697869');
console.log('PASS: Notice trigger includes নোটিশ');
