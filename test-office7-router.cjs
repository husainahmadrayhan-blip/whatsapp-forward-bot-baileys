const r=require('./V153-Engine/src/react-application');
const officeCmd='/\u0986\u09ac\u09c7\u09a6\u09a8 \u099c\u09cb\u09a8-07';
try{const p=r.parseCommand(officeCmd);console.log('PASS',officeCmd,'=>',p.office.name,p.mode);}catch(e){console.error('FAIL',e.message);process.exit(1);}
