'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {normalizeBirthDate}=require('./office_matcher');
const INTERVAL=60*60*1000,DESTINATION='8801747697869@c.us';
function names(person={}){return {nameBn:String(person.nameBn||[person.firstNameBn,person.lastNameBn].filter(Boolean).join(' ')).trim(),nameEn:String(person.nameEn||[person.firstNameEn,person.lastNameEn].filter(Boolean).join(' ')).trim(),birthDate:normalizeBirthDate(person.birthDate||'')};}
function fingerprint(person){const n=names(person);if(!n.birthDate||(!n.nameBn&&!n.nameEn))return '';return crypto.createHash('sha256').update(JSON.stringify([n.nameBn.normalize('NFKC').replace(/\s+/g,' '),n.nameEn.normalize('NFKC').replace(/\s+/g,' ').toLowerCase(),n.birthDate])).digest('hex');}
function createTracker({file=path.join(__dirname,'pending-format-reminders.json'),now=Date.now,log=console}={}){
 let rows=[],loaded=false,busy=false,timer=null;
 function load(){if(loaded)return;let failure=null;for(const p of [file,file+'.bak']){try{const db=JSON.parse(fs.readFileSync(p,'utf8'));if(db.version!==1||!Array.isArray(db.rows))throw Error('Invalid pending format database');rows=db.rows;for(const row of rows){if(row.status==='pending')row.nextDue=Number(row.lastRemindedAt||row.createdAt)+INTERVAL;}loaded=true;return;}catch(e){if(e.code!=='ENOENT')failure=e;}}if(failure)throw failure;loaded=true;}
 function save(){const temp=file+'.'+process.pid+'.tmp';if(fs.existsSync(file)){try{const previous=JSON.parse(fs.readFileSync(file,'utf8'));if(previous.version===1&&Array.isArray(previous.rows))fs.copyFileSync(file,file+'.bak');}catch{}}fs.writeFileSync(temp,JSON.stringify({version:1,rows},null,2),{mode:0o600});fs.renameSync(temp,file);}
 function track({owner,person,applicationNumber=''}){
  load();const fp=fingerprint(person);if(!owner||!fp)return null;
  const id=crypto.createHash('sha256').update(String(owner)+'|'+fp).digest('hex');let row=rows.find(x=>x.id===id);
  if(!row){row={id,owner:String(owner),...names(person),fingerprint:fp,status:'pending',createdAt:now(),nextDue:now()+INTERVAL};rows.push(row);try{save();}catch(e){rows=rows.filter(x=>x!==row);throw e;}log.log('[FORMAT REMINDER TRACKED]',id.slice(0,12));}
  if(/^\d{9}$/.test(applicationNumber))complete({id,applicationNumber});
  return id;
 }
 function complete({id,owner,person,applicationNumber}){
  if(!/^\d{9}$/.test(String(applicationNumber||'')))return false;
  load();let matches=id?rows.filter(x=>x.id===id):[];
  if(!matches.length){const fp=fingerprint(person);matches=rows.filter(x=>x.status==='pending'&&x.owner===owner&&x.fingerprint===fp);}
  if(matches.length!==1)return false;const row=matches[0];if(row.status==='completed')return true;
  const previous={...row};Object.assign(row,{status:'completed',applicationNumber:String(applicationNumber),completedAt:now()});
  try{save();}catch(e){Object.assign(row,previous);throw e;}
  log.log('[FORMAT REMINDER COMPLETED]',row.id.slice(0,12));return true;
 }
 async function tick({send,isConnected=()=>true,beforeTick}){
  if(busy||!isConnected())return;busy=true;
  try{if(beforeTick)await beforeTick();load();for(const row of rows){if(row.status!=='pending'||row.nextDue>now()||!isConnected())continue;
    // Recheck after earlier async sends: submission may complete during a batch.
    if(row.status!=='pending')continue;
    try{await send(DESTINATION,[row.nameBn,row.nameEn].filter(Boolean).join('\n'));row.lastRemindedAt=now();row.nextDue=now()+INTERVAL;save();log.log('[FORMAT REMINDER SENT]',row.id.slice(0,12));}
    catch(error){log.warn('[FORMAT REMINDER SEND FAILED]',error.message);break;}
  }}finally{busy=false;}
 }
 function start(options){if(timer)return;timer=setInterval(()=>tick(options).catch(e=>log.warn('[FORMAT REMINDER ERROR]',e.message)),60000);timer.unref?.();tick(options).catch(e=>log.warn('[FORMAT REMINDER ERROR]',e.message));}
 function stop(){if(timer)clearInterval(timer);timer=null;}
 return {track,complete,tick,start,stop};
}
module.exports={...createTracker(),createTracker,INTERVAL,DESTINATION};
