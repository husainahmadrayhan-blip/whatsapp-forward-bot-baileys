'use strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const engine=require('./direct-apply-node.cjs');
const {BdrisSession,parseSubmitResult}=require('./direct-apply-api-client.cjs');
const {mapReactJsonToApiFields}=require('./direct-apply-json-mapper.cjs');
const {resolveDocumentTypeId,resolveUploadFieldName}=require('./direct-apply-document-mapping.cjs');

test('phone normalization and invalid numbers',()=>{
  assert.equal(engine.normalizePhone('01712345678'),'8801712345678');
  assert.equal(engine.normalizePhone('+8801712345678'),'8801712345678');
  assert.throws(()=>engine.normalizePhone('1234'),/Valid Bangladesh mobile/);
});
test('official response parser never accepts plain HTTP-success text as a result',()=>{
  assert.equal(parseSubmitResult('Application Number: 123456789','').success,true);
  assert.equal(parseSubmitResult('Application Number: 123456789','').applicationNumber,'123456789');
  assert.equal(parseSubmitResult('<html><body>Home page</body></html>','').success,false);
});
test('React JSON mapper and live-Geo ID gate',()=>{
  const geo=id=>({apiResolved:true,divisionId:'10',districtId:'20',upazilaId:'30',unionId:'40',locationId:id,bdrisLocationId:id,geolocationId:id});
  const data={person:{firstNameEn:'Test',lastNameEn:'Applicant',birthDate:'2020-01-01',gender:'MALE',childOrder:'2'},father:{nameBn:'পিতা',nameEn:'Father'},mother:{nameBn:'মাতা',nameEn:'Mother'},birthPlace:{country:'1',division:'10',district:'20',upazila:'30',union:'40',ward:'2',geo:geo('111')},permanentAddress:{country:'1',division:'10',district:'20',upazila:'30',union:'40',ward:'3',geo:geo('222')},presentAddress:{country:'1',division:'10',district:'20',upazila:'30',union:'40',ward:'4'}};
  const original=JSON.stringify(data);const fields=mapReactJsonToApiFields(data);
  assert.equal(fields.applicantName,'Test Applicant');
  assert.equal(fields.birthPlaceLocationId,'111');
  assert.equal(fields.permAddrLocationId,'222');
  assert.equal(fields['personInfoForBirth.gender'],'MALE');
  assert.equal(JSON.stringify(data),original);
  const noGeo=mapReactJsonToApiFields({...data,birthPlace:{district:'D'},permanentAddress:{district:'D'}});
  assert.equal(noGeo.birthPlaceLocationId,undefined);
  assert.equal(noGeo.permAddrLocationId,undefined);
});
test('document type selection matches DD/MM/YYYY and ISO birth-year rules',()=>{
  assert.equal(resolveDocumentTypeId(1,'01/01/2020',[]),'31');
  assert.equal(resolveDocumentTypeId(2,'2020-01-01',[]),'30');
  assert.equal(resolveDocumentTypeId(1,'31/12/2012',[]),'41');
  assert.equal(resolveDocumentTypeId(2,'2012-12-31',[]),'40');
  assert.equal(resolveUploadFieldName(),'files');
  assert.throws(()=>resolveDocumentTypeId(1,'',[]),/birth year/);
});
test('isolated Direct Apply v2 document-first workflow works end-to-end with mocked Playwright (no network)',async()=>{
  const manager=engine.manager;
  const old={create:manager.create,require:manager.require,view:manager.view,close:manager.close,dispatch:manager.dispatch};
  const proto={initialize:BdrisSession.prototype.initialize};
  let fakeRec,dispatched=[],submitCalls=0;
  const sessionId='test-direct-apply-'+Date.now();
  const geo=id=>({apiResolved:true,divisionId:'10',districtId:'20',upazilaId:'30',unionId:'40',locationId:id,bdrisLocationId:id,geolocationId:id});
  const data={person:{firstNameBn:'পরীক্ষা',lastNameBn:'ব্যবহারকারী',firstNameEn:'Test',lastNameEn:'Applicant',birthDate:'2020-01-01',gender:'MALE',childOrder:'1'},father:{nameBn:'পিতা',nameEn:'Father',nationality:'1'},mother:{nameBn:'মাতা',nameEn:'Mother',nationality:'1'},birthPlace:{district:'D',upazila:'U',geo:geo('111')},permanentAddress:{district:'D',upazila:'U',geo:geo('222')},presentAddress:{district:'D',upazila:'U'}};
  const mockJpegB64=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10]).toString('base64');
  manager.create=async({applicationId})=>{
    fakeRec={
      applicationId,
      status:'ready',
      lastError:'',
      documentReady:true,
      page:{
        url:()=>'https://mock.invalid/br/application',
        isClosed:()=>false,
        screenshot:async()=>Buffer.from([0xff,0xd8,0xff]),
        evaluate:async()=>({birthPlaceDiv:'10',birthPlaceDist:'20',birthPlaceCityCorpCantOrUpazila:'30',birthPlacePaurasavaOrUnion:'40',birthPlaceLocationId:'111',birthPlaceGeolocationId:'111',permAddrDiv:'10',permAddrDist:'20',permAddrCityCorpCantOrUpazila:'30',permAddrPaurasavaOrUnion:'40',permAddrLocationId:'222',permAddrGeolocationId:'222',prsntAddrDiv:'10',prsntAddrDist:'20',prsntAddrCityCorpCantOrUpazila:'30',prsntAddrPaurasavaOrUnion:'40',prsntAddrLocationId:'333',prsntAddrGeolocationId:'333'})
      },
      context:{cookies:async()=>[]}
    };
    manager.sessions.set(applicationId,fakeRec);
    return {applicationId,status:'ready'};
  };
  manager.require=id=>{assert.equal(String(id),sessionId);return fakeRec;};
  manager.view=rec=>({applicationId:rec.applicationId,status:rec.status,url:rec.page.url(),lastError:''});
  manager.close=async id=>{manager.sessions.delete(String(id));return true;};
  manager.dispatch=async(id,msg)=>{
    assert.equal(String(id),sessionId);
    dispatched.push(msg.action);
    if(msg.action==='UPLOAD_FILE')return {ok:true,uploadStarted:true};
    if(msg.action==='CHECK_UPLOAD_STATUS')return {ok:true,status:'success',committedCount:Number(msg.index)};
    if(msg.action==='FINALIZE_PREVIEW')return {ok:true,previewClickStarted:true};
    if(msg.action==='CONFIRM_PREVIEW_DOCUMENTS')return {ok:true,confirmed:true};
    if(msg.action==='WAIT_PREVIEW_READY')return {ok:true};
    if(msg.action==='SEND_OTP'){assert.equal(msg.value,'01712345678');return {ok:true,serverMessage:'OTP sent'};}
    if(msg.action==='SUBMIT_OTP'){assert.equal(msg.value,'123456');return {ok:true,otpFilled:true};}
    if(msg.action==='CLICK_OTP_SUBMIT'){submitCalls++;return {ok:true,submitStarted:true};}
    if(msg.action==='READ_SUBMIT_RESULT')return {ok:true,status:'success',applicationNumber:'000123456',serverMessage:'Submitted'};
    return {ok:true};
  };
  BdrisSession.prototype.initialize=async function(){this.csrf='mock-csrf';return {ok:true,hasCsrf:true,cookies:0,status:200};};
  try{
    await assert.rejects(engine.startSession({sessionId,data,consent:true,documents:[]}),/২টি ডকুমেন্ট/);
    const started=await engine.startSession({
      sessionId,
      data,
      consent:true,
      documents:[
        {kind:'parent',filename:'parent.jpg',contentType:'image/jpeg',dataBase64:mockJpegB64},
        {kind:'medical',filename:'medical.jpg',contentType:'image/jpeg',dataBase64:mockJpegB64}
      ]
    });
    assert.equal(started.state,'awaiting-phone');
    assert.equal(started.documentsUploaded,true);
    assert.equal(started.previewReady,true);
    assert.equal(started.geoResolved,3);
    assert.deepEqual(started.documentQueue.map(x=>x.typeId),['31','30']);
    const otpRes=await engine.sendOtp(sessionId,'01712345678');
    assert.equal(otpRes.ok,true);
    assert.equal(otpRes.state,'awaiting-otp');
    await assert.rejects(engine.submitWithOtp(sessionId,'123456',false),/Explicit submit confirmation required/);
    assert.equal(submitCalls,0);
    const result=await engine.submitWithOtp(sessionId,'123456',true);
    assert.equal(result.applicationNumber,'000123456');
    assert.equal(result.status,'success');
    assert.equal(submitCalls,1);
    const status=await engine.getStatus(sessionId);
    assert.equal(status.session.state,'completed');
    await engine.close(sessionId);
    assert.equal(manager.sessions.has(sessionId),false);
  }finally{
    manager.create=old.create;manager.require=old.require;manager.view=old.view;manager.close=old.close;manager.dispatch=old.dispatch;
    BdrisSession.prototype.initialize=proto.initialize;
    manager.sessions.delete(sessionId);
  }
});
test('Playwright manager creates isolated contexts on a local mock page (no BDRIS network)',async()=>{
  const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const {PlaywrightSessionManager}=require('./direct-apply-playwright-manager.cjs');
  const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html><body><h1>Local mock application page</h1></body></html>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/mock';
  const scriptPath=path.join(os.tmpdir(),'direct-apply-mock-content-'+process.pid+'.js');
  const testScript=['(function(){','if(window.__DA_MOCK_LISTENER)return;','window.__DA_MOCK_LISTENER=true;','chrome.runtime.onMessage.addListener(function(msg,sender,sendResponse){','if(msg&&msg.type==="BDRIS_FILL"){document.body.dataset.fillValue=String((msg.data&&msg.data.testValue)||"");sendResponse({ok:true});return true;}','});','})();'].join(String.fromCharCode(10));
  fs.writeFileSync(scriptPath,testScript);
  const manager=new PlaywrightSessionManager({url,headless:true,contentScript:scriptPath});
  try{
    const a=await manager.create({applicationId:'mock-a',profileId:'p-a',sessionId:'s-a',data:{testValue:'hello-local'}});
    const b=await manager.create({applicationId:'mock-b',profileId:'p-b',sessionId:'s-b',data:{testValue:'second-local'}});
    assert.equal(a.status,'ready');assert.equal(b.status,'ready');
    const ra=manager.require('mock-a'),rb=manager.require('mock-b');
    assert.equal(await ra.page.locator('body').getAttribute('data-fill-value'),'hello-local');
    assert.equal(await rb.page.locator('body').getAttribute('data-fill-value'),'second-local');
    assert.notEqual(ra.context,rb.context);
    assert.equal(manager.list().length,2);
    await manager.close('mock-a');assert.equal(manager.list().length,1);
  }finally{
    await manager.shutdown();
    await new Promise(resolve=>server.close(resolve));
    try{fs.unlinkSync(scriptPath);}catch{}
  }
});
