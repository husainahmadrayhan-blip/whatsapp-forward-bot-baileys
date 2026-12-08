'use strict';
const assert=require('assert');
const engine=require('./direct-apply-node.cjs');
const {sessions}=engine;
(async()=>{
 let dispatched=[],submitCalls=0;
 const id='mock-direct-apply-1';
 const geo=engine.liveGeoFromSnapshot({birthPlaceDiv:'1',birthPlaceDist:'2',birthPlaceCityCorpCantOrUpazila:'3',birthPlacePaurasavaOrUnion:'4',birthPlaceLocationId:'5',birthPlaceGeolocationId:'5',permAddrDiv:'1',permAddrDist:'2',permAddrCityCorpCantOrUpazila:'3',permAddrPaurasavaOrUnion:'4',permAddrLocationId:'5',permAddrGeolocationId:'5',prsntAddrDiv:'1',prsntAddrDist:'2',prsntAddrCityCorpCantOrUpazila:'3',prsntAddrPaurasavaOrUnion:'4',prsntAddrLocationId:'5',prsntAddrGeolocationId:'5'});
 assert.strictEqual(geo.birthPlace.apiResolved,true);
 assert.strictEqual(geo.permanentAddress.locationId,'5');
 const data={person:{firstNameBn:'পরীক্ষা',lastNameBn:'ব্যবহারকারী',firstNameEn:'Test',lastNameEn:'User',birthDate:'01/01/2000',gender:'MALE',childOrder:'1'},father:{nameBn:'পিতা',nameEn:'Father'},mother:{nameBn:'মাতা',nameEn:'Mother'},birthPlace:{country:'1',district:'District',upazila:'Upazila',geo:{apiResolved:true,divisionId:'1',districtId:'2',upazilaId:'3',unionId:'4',bdrisLocationId:'5',locationId:'5',geolocationId:'5'}},permanentAddress:{country:'1',district:'District',upazila:'Upazila',geo:{apiResolved:true,divisionId:'1',districtId:'2',upazilaId:'3',unionId:'4',bdrisLocationId:'5',locationId:'5',geolocationId:'5'}},presentAddress:{country:'1',district:'District',upazila:'Upazila',geo:{apiResolved:true,divisionId:'1',districtId:'2',upazilaId:'3',unionId:'4',bdrisLocationId:'5',locationId:'5',geolocationId:'5'}}};
 const oldRequire=engine.manager.require,oldDispatch=engine.manager.dispatch,oldClose=engine.manager.close;
 engine.manager.require=()=>({applicationId:id,page:{screenshot:async()=>Buffer.from([0xff,0xd8,0xff])}});
 engine.manager.dispatch=async(_id,msg)=>{
   dispatched.push(msg.action);
   if(msg.action==='SEND_OTP')return {ok:true,serverMessage:'OTP sent'};
   if(msg.action==='SUBMIT_OTP')return {ok:true,otpFilled:true};
   if(msg.action==='CLICK_OTP_SUBMIT'){submitCalls++;return {ok:true};}
   if(msg.action==='READ_SUBMIT_RESULT')return {ok:true,status:'success',applicationNumber:'123456789',serverMessage:'Submitted'};
   return {ok:true};
 };
 engine.manager.close=async()=>true;
 try{
   const rec={id,data,consent:true,state:'awaiting-phone',stage:'awaiting-phone',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),documentsUploaded:true,previewReady:true,otpSent:false,otpVerified:false,documentQueue:[{kind:'parent',filename:'p.jpg',status:'uploaded',attachmentId:'dom-1',typeId:'41'},{kind:'medical',filename:'m.jpg',status:'uploaded',attachmentId:'dom-2',typeId:'40'}],documents:{parent:{filename:'p.jpg',attachmentId:'dom-1',typeId:'41'},medical:{filename:'m.jpg',attachmentId:'dom-2',typeId:'40'}},applicationNumber:'',error:''};
   sessions.set(id,rec);
   assert.strictEqual(engine.normalizePhone('01712345678'),'8801712345678');
   assert.throws(()=>engine.normalizePhone('01999'),/Valid Bangladesh/);
   const otp=await engine.sendOtp(id,'01712345678');assert.strictEqual(otp.ok,true);assert.strictEqual(otp.state,'awaiting-otp');
   await assert.rejects(()=>engine.submitWithOtp(id,'123456',false),e=>e.statusCode===403);
   const result=await engine.submitWithOtp(id,'123456',true);assert.strictEqual(result.status,'success');assert.strictEqual(result.applicationNumber,'123456789');assert.strictEqual(submitCalls,1);
   await assert.rejects(()=>engine.submitWithOtp(id,'123456',true),e=>e.statusCode===409);
   const view=engine.safeView(rec);assert.strictEqual(view.applicationNumber,'123456789');assert.strictEqual(view.submitIntent,true);assert(!('phone' in view));assert(!('otp' in view));
   sessions.delete(id);
   const noConsent={...rec,id:'mock-no-consent',consent:false,otpSent:false,otpVerified:false,state:'awaiting-phone'};sessions.set(noConsent.id,noConsent);
   await assert.rejects(()=>engine.sendOtp(noConsent.id,'01712345678'),e=>e.statusCode===403);
   sessions.delete(noConsent.id);
   console.log('PASS: isolated mock engine v2 document-first flow, OTP, final-submit guard, duplicate-submit prevention, and safe status view.');
 }finally{
   engine.manager.require=oldRequire;engine.manager.dispatch=oldDispatch;engine.manager.close=oldClose;
 }
})().catch(e=>{console.error(e);process.exit(1);});
