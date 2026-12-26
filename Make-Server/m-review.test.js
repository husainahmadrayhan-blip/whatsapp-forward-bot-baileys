'use strict';
const express=require('express');
const fs=require('fs');
const path=require('path');
const {chromium}=require('playwright-core');
const {registerMReviewRoutes}=require('./m-review');
(async()=>{
 const app=express();app.use(express.json({limit:'50mb'}));registerMReviewRoutes(app);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const origin='http://127.0.0.1:'+server.address().port;let browser;
 try{
  const created=await fetch(origin+'/api/m-review/create',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({brn:'20001234567890123',addressBn:'বাংলা ঠিকানা',addressEn:'English address',parsedData:{person:{firstNameBn:'রহিম'}},format:'make'})});
  const c=await created.json();if(!created.ok||!c.ok)throw Error('CREATE '+JSON.stringify(c));
  let got=await fetch(origin+'/api/m-review/'+c.token);if(!got.ok)throw Error('GET token failed '+got.status);
  const page=await got.json();if(page.review.parsedData.person.firstNameBn!=='রহিম')throw Error('prefill data lost');
  const updated=await fetch(origin+'/api/m-review/'+c.token+'/update',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({addressBn:'পরিবর্তিত ঠিকানা',addressEn:'Updated address'})});
  if(!updated.ok)throw Error('UPDATE '+await updated.text());
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--no-sandbox']});
  const tab=await browser.newPage();await tab.goto(origin+'/m/review/'+c.token,{waitUntil:'domcontentloaded'});
  await tab.waitForSelector('#in_brn');const prefill=await tab.locator('#in_addrBn').inputValue();if(prefill!=='পরিবর্তিত ঠিকানা')throw Error('UI prefill mismatch: '+prefill);const officePrompt=await tab.locator('#in_registrationOffice').getAttribute('placeholder');if(!String(officePrompt||'').includes('সঠিক অফিসের নাম লিখুন'))throw Error('missing registrar-office correction prompt');
  await tab.locator('#in_registrationOffice').fill('Salia Bakpur Union Parishad');
  await tab.locator('#in_upazilaPouroshavaUnion').fill('Banaripara, Barishal');
  await tab.locator('#mReviewSave').click();
  await tab.waitForFunction(()=>document.querySelector('#mReviewStatus')?.textContent.includes('সংরক্ষণ হয়েছে'));
  const saved=await fetch(origin+'/api/m-review/'+c.token).then(r=>r.json());
  if(saved.review.formData.in_registrationOffice!=='Salia Bakpur Union Parishad')throw Error('manual registrar office correction was not saved');
  if(saved.review.formData.in_upazilaPouroshavaUnion!=='Banaripara, Barishal')throw Error('manual Geo area correction was not saved');
  const storePath=path.join(__dirname,'.m-review-tokens.json');const store=JSON.parse(fs.readFileSync(storePath,'utf8'));const fullToken=Object.keys(store).find(k=>store[k].shortCode===c.token);if(!fullToken)throw Error('short code mapping missing');store[fullToken].expiresAt=Date.now()-1;fs.writeFileSync(storePath,JSON.stringify(store));
  const expired=await fetch(origin+'/api/m-review/'+c.token);if(expired.status!==410)throw Error('Expiry not enforced: '+expired.status);
  const expiredPage=await fetch(origin+'/m/review/'+c.token);if(expiredPage.status!==410)throw Error('Expired page status '+expiredPage.status);
  console.log(JSON.stringify({ok:true,create:true,get:true,update:true,playwrightPrefill:true,playwrightEditSave:true,expiryApi:true,expiryPage:true,ttlMs:c.ttlMs}));
 }finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
