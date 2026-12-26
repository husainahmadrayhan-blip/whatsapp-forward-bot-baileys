'use strict';
const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const STORE=path.join(__dirname,'.m-review-tokens.json');
const TTL=24*60*60*1000;
function readStore(){try{return JSON.parse(fs.readFileSync(STORE,'utf8'))||{};}catch{return {};}}
function writeStore(data){const tmp=STORE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(data,null,2),'utf8');fs.renameSync(tmp,STORE);}
function cleanExpired(store){const now=Date.now();for(const [k,v] of Object.entries(store))if(!v||v.expiresAt<=now||v.consumed)delete store[k];}
function resolveKey(token,s){if(s[token])return token;return Object.keys(s).find(k=>s[k]&&s[k].shortCode===token)||'';}
function getActive(token){const s=readStore();const key=resolveKey(String(token||''),s);const v=key?s[key]:null;if(!v||v.expiresAt<=Date.now()||v.consumed){if(v){delete s[key];writeStore(s);}return null;}return v;}
function registerMReviewRoutes(app){
 app.post('/api/m-review/create',(req,res)=>{
  try{
   const body=req.body||{};const brn=String(body.brn||'').replace(/\D/g,'');
   if(brn.length!==17)return res.status(400).json({ok:false,error:'১৭ ডিজিটের BRN প্রয়োজন'});
   const token=crypto.randomBytes(24).toString('base64url');const now=Date.now();
   const store=readStore();cleanExpired(store);
   store[token]={shortCode:crypto.randomBytes(5).toString('base64url').slice(0,7),createdAt:now,expiresAt:now+TTL,brn,addressBn:String(body.addressBn||''),addressEn:String(body.addressEn||''),format:String(body.format||'make'),sourceFormatText:String(body.sourceFormatText||''),dob:String(body.dob||''),sentKeys:Array.isArray(body.sentKeys)?body.sentKeys:[],parsedData:body.parsedData&&typeof body.parsedData==='object'?body.parsedData:{},formData:body.formData&&typeof body.formData==='object'?body.formData:{},sessionId:String(body.sessionId||'')};
   writeStore(store);return res.json({ok:true,token:store[token].shortCode,expiresAt:now+TTL,ttlMs:TTL});
  }catch(e){return res.status(500).json({ok:false,error:e.message});}
 });
 app.get('/api/m-review/:token',(req,res)=>{
  const item=getActive(req.params.token);if(!item)return res.status(410).json({ok:false,error:'Review link-এর ২৪ ঘণ্টার মেয়াদ শেষ বা লিংকটি আর সক্রিয় নেই।'});
  res.set('Cache-Control','no-store');return res.json({ok:true,review:item,expiresAt:item.expiresAt,serverNow:Date.now()});
 });
 app.post('/api/m-review/:token/update',(req,res)=>{
  const item=getActive(req.params.token);if(!item)return res.status(410).json({ok:false,error:'Review link-এর ২৪ ঘণ্টার মেয়াদ শেষ।'});
  const body=req.body||{};if(body.brn!==undefined){const brn=String(body.brn).replace(/\D/g,'');if(brn.length!==17)return res.status(400).json({ok:false,error:'BRN অবশ্যই ১৭ ডিজিট হতে হবে'});item.brn=brn;}
  for(const k of ['addressBn','addressEn','format','sourceFormatText'])if(body[k]!==undefined)item[k]=String(body[k]);
  if(body.parsedData&&typeof body.parsedData==='object')item.parsedData=body.parsedData;
  if(body.formData&&typeof body.formData==='object')item.formData=body.formData;
  const store=readStore();const key=resolveKey(req.params.token,store);if(!key)return res.status(410).json({ok:false,error:'Review link expired'});store[key]=item;writeStore(store);return res.json({ok:true,expiresAt:item.expiresAt});
 });
 app.post('/api/m-review/:token/submit',async(req,res)=>{
  const item=getActive(req.params.token);if(!item)return res.status(410).json({ok:false,error:'Review link-এর ২৪ ঘণ্টার মেয়াদ শেষ।'});
  try{
   const base='http://127.0.0.1:'+String(process.env.PORT||3000);
   const build=await fetch(base+'/api/m/build-real-html',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:item.sessionId,brn:item.brn,dob:item.dob||'',addressBn:item.addressBn,addressEn:item.addressEn,manualAddress:{bn:item.addressBn,en:item.addressEn},format:item.format,sourceFormatText:item.sourceFormatText,parsedData:item.parsedData,formData:item.formData,sentKeys:item.sentKeys||Object.keys(item.formData||{})}),signal:AbortSignal.timeout(60000)});
   const built=await build.json().catch(()=>({}));if(!build.ok||built.ok!==true||!built.html||built.manualAddressApplied!==true)throw new Error(built.error||'Certificate preview যাচাই ব্যর্থ');
   const pdfRes=await fetch(base+'/api/m/generate-pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({brn:item.brn,format:item.format,html:built.html}),signal:AbortSignal.timeout(90000)});
   if(!pdfRes.ok)throw new Error((await pdfRes.text()).slice(0,400)||'PDF তৈরি ব্যর্থ');
   const pdf=Buffer.from(await pdfRes.arrayBuffer());if(pdf.subarray(0,5).toString()!=='%PDF-')throw new Error('PDF output invalid');
   res.set({'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="BRN_'+item.brn+'_'+item.format+'.pdf"','Cache-Control':'no-store'});return res.send(pdf);
  }catch(e){return res.status(422).json({ok:false,error:e.message});}
 });
 // Render the exact production Make UI. No standalone/demo Review HTML and no screenshot.
 app.get('/m/review/:token',(req,res)=>{
  if(!getActive(req.params.token))return res.status(410).type('html').send('<meta charset="utf-8"><h2>Review link expired</h2><p>এই লিংকের ২৪ ঘণ্টার মেয়াদ শেষ হয়েছে। নতুন লিংক নিন।</p>');
  res.set('Cache-Control','no-store');return res.sendFile(path.join(__dirname,'index.html'));
 });
}
module.exports={registerMReviewRoutes,TTL};
