'use strict';
// Dedicated persistent Chromium profile. Never log cookies or XSRF tokens.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const PROFILE = path.join(__dirname, '.private', 'nextsoft-chrome');
const BASE = 'https://nextsoft27.top';
let browserPromise = null;
// Reader/writer scheduler: at most 3 independent verification tabs; login has exclusive access.
const MAX_VERIFY_PAGES = 6;
const MAX_PENDING = 120;
const workerPages = Array(MAX_VERIFY_PAGES).fill(null);
const idleWorkers = Array.from({length:MAX_VERIFY_PAGES},(_,i)=>i);
let workerReady = false;
let warmupError = null;
const pendingJobs = [];
let activeVerifies = 0;
let loginRunning = false;
function drainJobs(){
 if(loginRunning || !pendingJobs.length)return;
 if(pendingJobs[0].exclusive){
  if(activeVerifies)return;
  const job=pendingJobs.shift();loginRunning=true;
  Promise.resolve().then(job.fn).then(job.resolve,job.reject).finally(()=>{loginRunning=false;drainJobs();});
  return;
 }
 while(idleWorkers.length && pendingJobs.length && !pendingJobs[0].exclusive){
  const job=pendingJobs.shift(), id=idleWorkers.shift();activeVerifies++;
  Promise.resolve().then(()=>job.fn(id)).then(job.resolve,job.reject).finally(()=>{activeVerifies--;idleWorkers.push(id);drainJobs();});
 }
}
function schedule(fn,exclusive=false){
 if(pendingJobs.length>=MAX_PENDING)return Promise.reject(Error('NEXTSOFT_QUEUE_FULL'));
 return new Promise((resolve,reject)=>{pendingJobs.push({fn,exclusive,resolve,reject});drainJobs();});
}
const SETTINGS_DIR = path.join(os.homedir(), '.bdris-nextsoft');
const SECRET_PATH = path.join(SETTINGS_DIR, 'credentials.enc');
const KEY_PATH = path.join(SETTINGS_DIR, 'local.key');
const REFRESH_MS = 105 * 60 * 1000;
let refreshTimer = null;
let lastLoginAt = 0;
let lastLoginError = null;
let loginInProgress = false;
let lastAttemptAt = 0;
let lastVerifiedAt = 0;
function localKey(){
 fs.mkdirSync(SETTINGS_DIR,{recursive:true,mode:0o700});
 if(!fs.existsSync(KEY_PATH))fs.writeFileSync(KEY_PATH,crypto.randomBytes(32),{mode:0o600,flag:'wx'});
 return fs.readFileSync(KEY_PATH);
}
function saveCredentials(username,password){
 if(!username || !password)throw Error('Username and password required');
 const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',localKey(),iv);
 const encrypted=Buffer.concat([cipher.update(JSON.stringify({username,password}),'utf8'),cipher.final()]);
 fs.writeFileSync(SECRET_PATH,JSON.stringify({iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}),{mode:0o600});
 return {saved:true};
}
function loadCredentials(){
 if(!fs.existsSync(SECRET_PATH))return null;
 const obj=JSON.parse(fs.readFileSync(SECRET_PATH,'utf8'));
 const decipher=crypto.createDecipheriv('aes-256-gcm',localKey(),Buffer.from(obj.iv,'base64'));
 decipher.setAuthTag(Buffer.from(obj.tag,'base64'));
 return JSON.parse(Buffer.concat([decipher.update(Buffer.from(obj.data,'base64')),decipher.final()]).toString('utf8'));
}
function status(){return {configured:fs.existsSync(SECRET_PATH),lastLoginAt:lastLoginAt||null,lastAttemptAt:lastAttemptAt||null,lastVerifiedAt:lastVerifiedAt||null,loginInProgress,lastLoginError,refreshMinutes:105,activeVerifies,queuedRequests:pendingJobs.length,maxConcurrentVerifies:MAX_VERIFY_PAGES,readyTabs:workerPages.filter(p=>p&&!p.isClosed()).length,workerReady,warmupError};}
async function autoLogin(){
 return exclusive(async()=>{
  lastAttemptAt=Date.now();loginInProgress=true;
  const creds=loadCredentials(); if(!creds){loginInProgress=false;lastLoginError='NOT_CONFIGURED';return {ok:false,reason:'NOT_CONFIGURED'};}
  let page;
  try{
   const b=await browser(false);page=await b.newPage();
   await page.goto(BASE+'/login',{waitUntil:'domcontentloaded',timeout:30000});
   // An existing authenticated session may redirect /login to the account area.
   if(!/\/login(?:[/?#]|$)/i.test(page.url())){
    await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000});
    if(!/\/login(?:[/?#]|$)/i.test(page.url())){
     lastLoginAt=Date.now();lastVerifiedAt=lastLoginAt;lastLoginError=null;
     await warmWorkers();
     return {ok:true,reusedSession:true,readyTabs:workerPages.filter(p=>p&&!p.isClosed()).length};
    }
   }
   // Do not bypass additional authentication. Require a confirmed form.
   const fields=await page.evaluate(()=>{
    const forms=[...document.querySelectorAll('form')];
    return forms.map(f=>({action:f.getAttribute('action')||'',fields:[...f.querySelectorAll('input')].map(i=>({name:i.name,type:i.type,id:i.id}))}));
   });
   const form=fields.find(f=>f.fields.some(i=>i.type==='password'));
   if(!form)throw Error('LOGIN_FORM_NOT_CONFIRMED');
   const userField=form.fields.find(i=>['email','username','login','user','phone','mobile'].includes((i.name||'').toLowerCase()) || i.type==='email');
   const passField=form.fields.find(i=>i.type==='password');
   if(!userField?.name || !passField?.name)throw Error('LOGIN_FIELDS_UNRECOGNIZED');
   const result=await page.evaluate(async ({username,password,userName,passName})=>{
    const f=[...document.querySelectorAll('form')].find(x=>[...x.querySelectorAll('input')].some(i=>i.name===passName));
    if(!f)return false;
    const u=[...f.querySelectorAll('input')].find(i=>i.name===userName);
    const p=[...f.querySelectorAll('input')].find(i=>i.name===passName);
    if(!u||!p)return false;
    const set=(el,v)=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
    set(u,username);set(p,password);f.requestSubmit();return true;
   },{username:creds.username,password:creds.password,userName:userField.name,passName:passField.name});
   if(!result)throw Error('LOGIN_SUBMIT_FAILED');
   await new Promise(r=>setTimeout(r,2500));
   const stillLogin=/\/login(?:[/?#]|$)/i.test(page.url());
   if(stillLogin)throw Error('LOGIN_NOT_CONFIRMED_OR_ADDITIONAL_AUTH_REQUIRED');
   await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000});
   if(/\/login(?:[/?#]|$)/i.test(page.url()))throw Error('SESSION_NOT_AUTHENTICATED');
   lastLoginAt=Date.now();lastVerifiedAt=lastLoginAt;lastLoginError=null;
   await warmWorkers();
   return {ok:true,readyTabs:workerPages.filter(p=>p&&!p.isClosed()).length};
  }catch(e){lastLoginError=String(e.message).slice(0,100);return {ok:false,reason:lastLoginError};}
  finally{loginInProgress=false;if(page)await page.close().catch(()=>{});}
 });
}
function startRefresh(){
 if(refreshTimer)return;
 refreshTimer=setInterval(()=>{autoLogin().catch(e=>{lastLoginError=String(e.message).slice(0,100);});},REFRESH_MS);
 refreshTimer.unref?.();
 if(fs.existsSync(SECRET_PATH))setImmediate(()=>autoLogin().catch(e=>{lastLoginError=String(e.message).slice(0,100);}));
}

async function warmWorkers(){
 const b=await browser(false);
 workerReady=false;
 for(let i=0;i<MAX_VERIFY_PAGES;i++){
  try{
   let page=workerPages[i];
   if(!page||page.isClosed()){page=await b.newPage();workerPages[i]=page;}
   await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000});
   if(/\/login(?:[/?#]|$)/i.test(page.url()))throw Error('SESSION_NOT_AUTHENTICATED');
  }catch(e){warmupError='TAB_'+(i+1)+': '+String(e.message).slice(0,100);throw e;}
 }
 workerReady=true;warmupError=null;
 console.log('[NEXTSOFT POOL READY] tabs='+MAX_VERIFY_PAGES);
}
function exclusive(fn) { return schedule(fn,true); }
function concurrentVerify(fn) { return schedule(fn,false); }
// Use the user's installed Chrome first; Puppeteer's bundled browser is only a fallback.
// Never use an existing personal Chrome profile; keep Nextsoft isolated.
function chromeExecutable(){
 const pf=process.env.PROGRAMFILES || 'C:\\Program Files';
 const pf86=process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
 const local=process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local');
 const candidates=[
  process.env.NEXTSOFT_CHROME_PATH,process.env.CHROME_PATH,process.env.PUPPETEER_EXECUTABLE_PATH,
  path.join(pf,'Google','Chrome','Application','chrome.exe'),
  path.join(pf86,'Google','Chrome','Application','chrome.exe'),
  path.join(local,'Google','Chrome','Application','chrome.exe'),
  path.join(pf,'Microsoft','Edge','Application','msedge.exe'),
  path.join(pf86,'Microsoft','Edge','Application','msedge.exe'),
  path.join(local,'Microsoft','Edge','Application','msedge.exe')
 ];
 if(process.platform==='win32'){
  for(const exe of ['chrome.exe','msedge.exe']){
   try {candidates.push(...execFileSync('where.exe',[exe],{encoding:'utf8',timeout:2500,windowsHide:true}).split(/\r?\n/));}catch{}
  }
 }
 try { const bundled=puppeteer.executablePath();if(bundled)candidates.push(bundled); }catch{}
 return candidates.find(p=>p&&fs.existsSync(p.trim()))?.trim()||null;
}
async function browser(headless=true) {
  if (!browserPromise) {
    fs.mkdirSync(PROFILE,{recursive:true});
    const executablePath=chromeExecutable();
    if(!executablePath)throw Error('CHROME_NOT_FOUND: Install Google Chrome or set NEXTSOFT_CHROME_PATH to chrome.exe');
    browserPromise=puppeteer.launch({headless:false,executablePath,userDataDir:PROFILE,args:['--no-first-run','--no-default-browser-check','--disable-dev-shm-usage']});
  }
  try { const b=await browserPromise; if(!b.connected) throw Error('browser disconnected'); return b; }
  catch(e) { browserPromise=null; throw e; }
}
function normDate(v){
 const s=String(v||'').trim(); const iso=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
 if(iso)return `${iso[3].padStart(2,'0')}/${iso[2].padStart(2,'0')}/${iso[1]}`;
 const d=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
 return d?`${d[1].padStart(2,'0')}/${d[2].padStart(2,'0')}/${d[3]}`:null;
}
async function verify(birthId,birthDate){
 if(!/^\d{17}$/.test(String(birthId||'')))throw Error('BRN must be 17 digits');
 const dob=normDate(birthDate);if(!dob)throw Error('Invalid date');
 return concurrentVerify(async(workerId)=>{
  if(!workerReady)return {ok:false,reason:'POOL_NOT_READY'};
  let page=workerPages[workerId];
  try {
   if(!page||page.isClosed()){
    page=await (await browser()).newPage();workerPages[workerId]=page;
    await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000});
   }
   if(/\/login(?:[/?#]|$)/i.test(page.url()))return {ok:false,reason:'SESSION_EXPIRED'};
   // Each worker owns one persistent tab; no per-request navigation/login.
   // Requests run sequentially on that tab, concurrently across six tabs.
   /* await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000}); */
   let result;
   for(let attempt=1;attempt<=3;attempt++){
    try {
     result=await page.evaluate(({birthId,dob})=>new Promise(resolve=>{
      const cookie=name=>{const item=document.cookie.split('; ').find(v=>v.startsWith(name+'='));return item?item.slice(name.length+1):'';};
      let xsrf=cookie('XSRF-TOKEN');try{xsrf=decodeURIComponent(xsrf);}catch{}
      if(!xsrf)xsrf=document.querySelector('meta[name="csrf-token"]')?.content||document.querySelector('meta[name="_csrf"]')?.content||'';
      let socketId='';try{socketId=window.Echo?.socketId?.()||window.pusher?.connection?.socket_id||window.Pusher?.instances?.[0]?.connection?.socket_id||'';}catch{}
      const xhr=new XMLHttpRequest();
      const finish=(error='')=>{let json=null;try{json=JSON.parse(xhr.responseText||'');}catch{}
       resolve({ok:xhr.status>=200&&xhr.status<300,status:xhr.status,json,reason:error||(!json?'NON_JSON_RESPONSE':null),contentType:xhr.getResponseHeader('content-type')||'',responseUrl:xhr.responseURL||'',tokenPresent:!!xsrf,socketPresent:!!socketId});};
      xhr.open('POST','/user/account/birth-get',true);xhr.withCredentials=true;xhr.timeout=15000;
      xhr.setRequestHeader('Accept','application/json, text/plain, */*');xhr.setRequestHeader('X-Requested-With','XMLHttpRequest');
      xhr.setRequestHeader('Cache-Control','no-cache');xhr.setRequestHeader('Pragma','no-cache');
      if(xsrf)xhr.setRequestHeader('X-XSRF-TOKEN',xsrf);if(socketId)xhr.setRequestHeader('X-Socket-Id',String(socketId));
      xhr.onload=()=>finish();xhr.onerror=()=>finish('NETWORK_ERROR');xhr.ontimeout=()=>finish('TIMEOUT');
      const form=new FormData();form.append('birthId',birthId);form.append('birthDate',dob);xhr.send(form);
     }),{birthId:String(birthId),dob});
     break;
    }catch(e){
     if(!/detached frame|execution context was destroyed|target closed|frame.*detached/i.test(String(e.message))||attempt===3)throw e;
     if(page&&!page.isClosed())await page.close().catch(()=>{});
     page=await (await browser()).newPage();workerPages[workerId]=page;
     await page.goto(BASE+'/user/account/birth-reg',{waitUntil:'domcontentloaded',timeout:30000});
    }
   }
   if(!result.ok){
    const reason=result.reason||('HTTP_'+result.status);
    console.warn('[NEXTSOFT VERIFY FAILED]',JSON.stringify({worker:workerId+1,status:result.status,reason,contentType:result.contentType,tokenPresent:result.tokenPresent,socketPresent:result.socketPresent}));
    return {ok:false,reason,status:result.status};
   }
   if(!result.json||typeof result.json!=='object')return {ok:false,reason:'INVALID_JSON'};
   // Identity and required-field validation happen after flexible mapping in index.js.
   return {ok:true,data:result.json};
  } catch(e){
   // An unhealthy worker is replaced on its next assigned request.
   if(page){await page.close().catch(()=>{});workerPages[workerId]=null;}
   return {ok:false,reason:'WORKER_ERROR',detail:String(e.message).slice(0,100)};
  }
 });
}
async function openLogin(){
 const b=await browser(false);
 const page=await b.newPage();
 await page.goto(BASE+'/login',{waitUntil:'domcontentloaded',timeout:30000});
 return {url:page.url(),profile:PROFILE};
}
module.exports={verify,openLogin,PROFILE,saveCredentials,status,autoLogin,startRefresh};
