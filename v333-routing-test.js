'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm'),assert=require('assert/strict');
const identity=require('./office_identity_policy'),matcher=require('./office_matcher');
const source=fs.readFileSync('index.js','utf8'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'v333-'));
const groups=['120363418189243977@g.us','120363408713882688@g.us'];
const config={OFFICES:{ZON_09:{id:'ZON_09',number:'01904325245',whatsappIds:['100640009228405@lid','123459999@g.us']}},AUTO_OFFICE_ROUTING_SOURCES:groups.map(sourceId=>({sourceId,defaultOfficeId:'ZON_09'}))};
const client={sock:{user:{id:'8801700000000:2@s.whatsapp.net',lid:'8888888@lid'}},phoneToLid:new Map()};
let checks=0;const ok=(value,msg)=>{assert(value,msg);checks++};
const ctx={fs,path,process,Date,console:{log(){},warn(){}},config,client,officeMatcher:matcher,officeIdentity:identity,officeMatchApplications:new Map(),officeMatchDbPath:()=>path.join(temp,'db.json'),OFFICE_LID_BINDINGS_FILE:path.join(temp,'bindings.json'),canonicalNumberForConfig:identity.phone,cleanNumber:x=>String(x||'').replace(/\D/g,''),getOffices:()=>Object.values(config.OFFICES)};vm.createContext(ctx);
function section(a,b){return source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)))}
vm.runInContext(section('function officeMatchRecordKey(', 'async function enrichApplicationFromDocument'),ctx);
vm.runInContext(section('function configuredOfficeLidBinding(', 'async function handleOfficeCancelResponse'),ctx);
vm.runInContext(section('async function resolveCustomerDeliveryTarget(', 'async function sendMatchedOfficeCertificate'),ctx);
(async()=>{try{
 // Same DOB at a different original Format owner must not suppress a real customer reaction.
 const now=Date.now();const existing={recordType:'format',formatSerial:'জাম-01',customerChatId:'11111@lid',birthDate:'2000-01-02',createdAt:now,expiresAt:now+86400000};ctx.officeMatchApplications.set(ctx.officeMatchRecordKey(existing),existing);ctx.saveOfficeMatchApplications();
 const payload={applicationNumber:'265123456',birthDate:'02/01/2000',customerJid:'22222@lid',nameBn:'পরীক্ষা',officeId:'ZON_09'};
 const record=ctx.registerV153ReactionOfficeMatch(payload);ok(record.customerChatId==='22222@lid','customer reaction saved despite another Format owner');
 for(const g of groups){ok(identity.mappingOwner(config,{from:g,author:client.sock.user.lid})===g,'self in configured group maps exact group');const r=ctx.registerV153ReactionOfficeMatch({...payload,customerJid:g});ok(r.groupId===g,'configured group reaction persisted');ok(await ctx.resolveCustomerDeliveryTarget(r)===g,'returns to exact group');}
 for(const self of ['8801700000000@c.us','8801700000000@s.whatsapp.net','8888888@lid']){const n=ctx.officeMatchApplications.size;ok(ctx.registerV153ReactionOfficeMatch({...payload,customerJid:self}).recordType.startsWith('skipped'),'self reaction blocked');ok(ctx.officeMatchApplications.size===n,'self adds no map');ok(await ctx.resolveCustomerDeliveryTarget({customerChatId:self})==='','self delivery blocked');}
 ok(await ctx.resolveCustomerDeliveryTarget({customerChatId:'22222@lid'})==='22222@lid','customer LID unchanged');
 ok(ctx.registerV153ReactionOfficeMatch({...payload,customerJid:'unconfigured@g.us'}).recordType.startsWith('skipped'),'unconfigured group rejected');
 ctx.officeMatchApplications.clear();ctx.loadOfficeMatchApplications();for(const g of groups)ok([...ctx.officeMatchApplications.values()].some(r=>r.customerChatId===g),'group maps survive cold load');
 ok(identity.officeFor(config,'8801904325245@s.whatsapp.net')?.id==='ZON_09','01/8801 phone canonicalization');ok(identity.officeFor(config,'100640009228405@lid')?.id==='ZON_09','explicit Office LID');ok(identity.officeFor(config,'123459999@g.us')?.id==='ZON_09','Office group');
 for(const g of groups)ok(!identity.officeFor(config,g),'auto group remains customer source');
 config.OFFICES.NEW={id:'NEW',number:'01812345678',whatsappIds:[]};ok((await ctx.resolveOfficeByIncomingChat('8801812345678@s.whatsapp.net'))?.id==='NEW','new Office live phone resolved');
 ok((await ctx.resolveOfficeByIncomingChat('999999999@lid',{raw:{key:{remoteJidAlt:'8801812345678@s.whatsapp.net'}},getContact:async()=>({})}))?.id==='NEW','new Office verified LID phone alias');
 ok((await ctx.resolveOfficeByIncomingChat('999999999@lid'))?.id==='NEW','Office learned LID persists');ok(!await ctx.resolveOfficeByIncomingChat('77777@lid',{getContact:async()=>({number:''})}),'unknown LID remains customer');
 Object.assign(ctx,{canonicalGroupId:m=>m.from.endsWith('@g.us')?m.from:'',canonicalCustomerId:m=>m.customerId||m.author||m.from,extractName:()=>'',isUsableName:v=>!!v});
 vm.runInContext(section('function rememberFormatForOfficeMatch(', 'function saveFormatSession('),ctx);
 vm.runInContext(section('function rememberApplicationForOfficeMatch(', 'async function resolveCustomerDeliveryTarget('),ctx);
 for(const [i,g] of groups.entries()){
  const message={from:g,fromMe:true,author:client.sock.user.lid,body:''};
  ctx.rememberFormatForOfficeMatch(message,{formatSerial:'জাম-02',birthDate:'03/02/2001',createdAt:Date.now()});
  ctx.rememberApplicationForOfficeMatch(message,{applicationNumber:'26512346'+i,birthDate:'04/02/2001'});
  ok([...ctx.officeMatchApplications.values()].some(r=>r.recordType==='format'&&r.customerChatId===g&&r.birthDate==='2001-02-03'),'native Format group owner');
  ok([...ctx.officeMatchApplications.values()].some(r=>r.recordType==='application'&&r.customerChatId===g&&r.birthDate==='2001-02-04'),'native Application group owner');
 }
 const beforeSelf=ctx.officeMatchApplications.size;ctx.rememberFormatForOfficeMatch({from:client.sock.user.lid,body:''},{birthDate:'03/02/2001'});ok(ctx.officeMatchApplications.size===beforeSelf,'native own Format blocked');
 ok(identity.phone('01812345678')==='8801812345678','local phone normalized');ok(identity.phone('8801812345678@lid')==='','opaque LID never phone-guessed');
 const dob=matcher.chooseMatchByDob({birthDate:'02/01/2000',names:[]},[{customerChatId:groups[0],birthDate:'2000-01-02'}],{});ok(dob.status==='matched','group DOB match');
 ok(matcher.chooseMatchByDob({birthDate:'02/01/2000',names:[]},[{customerChatId:groups[0],birthDate:'2000-01-02'},{customerChatId:'22222@lid',birthDate:'2000-01-02'}],{}).status==='ambiguous','duplicate DOB not broadcast');
 console.log('PASS:',checks,'routing / customer reaction / self exclusion / group / Office restart assertions');
}finally{fs.rmSync(temp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
