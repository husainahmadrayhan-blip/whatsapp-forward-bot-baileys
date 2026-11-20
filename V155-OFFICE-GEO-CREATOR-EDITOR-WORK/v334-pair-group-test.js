'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v334-pair-'));
function load(){const c={require,__dirname:dir,module:{exports:{}},console};vm.createContext(c);vm.runInContext(fs.readFileSync('office_identity_policy.js','utf8'),c);return c.module.exports;}
(async()=>{try{
 const p=load(),config={OFFICES:[{id:'ZON_09',number:'01904325245',whatsappIds:['pair@g.us']}],AUTO_OFFICE_ROUTING_SOURCES:[]};
 const client={sock:{user:{id:'8801700000000@s.whatsapp.net',lid:'self@lid'},groupMetadata:async id=>({participants:id==='large@g.us'?[{id:'self@lid'},{id:'one@lid'},{id:'two@lid'}]:[{id:'self@lid'},{id:'8801904325245@s.whatsapp.net'}]})}};
 assert(!p.allowedOwner(config,client,'pair@g.us'));
 await p.discoverCustomerGroup(config,client,{from:'pair@g.us'});
 assert(p.allowedOwner(config,client,'pair@g.us'));
 assert.equal(p.mappingOwner(config,{from:'pair@g.us',author:'office@lid',customerId:'office@lid'}),'pair@g.us');
 assert.equal(p.officeFor(config,'pair@g.us'),null);
 assert.equal(p.officeFor(config,'8801904325245@s.whatsapp.net').id,'ZON_09');
 assert(!p.allowedOwner(config,client,'self@lid'));
 assert(load().allowedOwner(config,client,'pair@g.us'),'pair membership persists across restart');
 await p.discoverCustomerGroup(config,client,{from:'large@g.us'});assert(!p.allowedOwner(config,client,'large@g.us'));
 client.sock.groupMetadata=async()=>({participants:[{id:'one@lid'},{id:'two@lid'}]});await p.discoverCustomerGroup(config,client,{from:'foreign@g.us'});assert(!p.allowedOwner(config,client,'foreign@g.us'));
 const root=fs.readFileSync('index.js','utf8');
 const c={fs,path,process,Date,console,config,client,officeIdentity:p,officeMatcher:require('./office_matcher'),officeMatchApplications:new Map(),officeMatchDbPath:()=>path.join(dir,'db.json')};vm.createContext(c);
 vm.runInContext(root.slice(root.indexOf('function officeMatchRecordKey('),root.indexOf('async function enrichApplicationFromDocument')),c);
 c.registerV153ReactionOfficeMatch({applicationNumber:'265123456',birthDate:'02/01/2000',customerJid:'pair@g.us'});
 c.officeMatchApplications.clear();c.loadOfficeMatchApplications();assert([...c.officeMatchApplications.values()].some(r=>r.customerChatId==='pair@g.us'&&r.birthDate==='2000-01-02'),'new group application DOB saved and reloaded');
assert(root.includes('configuredGroupIds().has(from) || officeIdentity.customerGroup(config,from)'));assert(root.includes('if(officeIdentity.customerGroup(config,from))return null;'));
 console.log('PASS: new bot+one-member group, exact group ownership, Office personal/group separation, restart persistence, larger/foreign groups excluded.');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1});
