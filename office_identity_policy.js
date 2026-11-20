'use strict';
// Chat ownership and Office identity are separate. fromMe is NOT a customer ID.
function jid(value){return String(value||'').trim().replace(/:\d+@/,'@').replace(/@s\.whatsapp\.net$/,'@c.us');}
function phone(value){
 const raw=jid(value);if(/@(lid|g\.us)$/.test(raw))return '';
 let n=raw.split('@')[0].replace(/\D/g,'');if(/^01\d{9}$/.test(n))n='88'+n;
 return /^\d{7,15}$/.test(n)?n:'';
}
function mappedGroup(config,value){const id=jid(value);return id.endsWith('@g.us')&&(config.AUTO_OFFICE_ROUTING_SOURCES||[]).some(r=>jid(r.sourceId)===id&&String(r.defaultOfficeId||'').trim());}
function selfIds(client){
 const user=client?.sock?.user||{};const me=client?.authState?.creds?.me||client?.sock?.authState?.creds?.me||{};
 const ids=[user.id,user.lid,me.id,me.lid,client?.info?.wid?._serialized];
 for(const v of [...ids]){const n=phone(v);if(n&&client?.phoneToLid?.get)ids.push(client.phoneToLid.get(n+'@s.whatsapp.net'));}
 return ids.map(jid).filter(Boolean);
}
function isSelf(client,value){const id=jid(value);if(!id||id.endsWith('@g.us'))return false;return selfIds(client).some(s=>s===id||!!phone(s)&&phone(s)===phone(id));}
function customerGroup(config,value){return mappedGroup(config,value)||pairGroups.has(jid(value));}
function allowedOwner(config,client,value){const id=jid(value);return !!id&&!isSelf(client,id)&&(!id.endsWith('@g.us')||customerGroup(config,id));}
function mappingOwner(config,message){return customerGroup(config,message?.from)?jid(message.from):String(message?.customerId||message?.senderId||message?.author||message?.from||'').trim();}
function officeFor(config,value){
 const id=jid(value);if(!id||customerGroup(config,id))return null;
 const offices=Array.isArray(config.OFFICES)?[...config.OFFICES]:Object.values(config.OFFICES||{});
 if(config.NORTH_OFFICE)offices.push(config.NORTH_OFFICE);
 const pn=phone(id);
 return offices.find(o=>o&&((pn&&phone(o.number)===pn)||(o.whatsappIds||[]).some(x=>jid(x)===id)))||null;
}
// Persist only groups whose actual membership was verified: bot + one member.
const fs=require('fs'),path=require('path');
const pairFile=path.join(__dirname,'customer-pair-groups.json');
let pairGroups=new Set();
try{const saved=JSON.parse(fs.readFileSync(pairFile,'utf8'));pairGroups=new Set((saved.groups||[]).filter(x=>String(x).endsWith('@g.us')));}catch(e){if(e.code!=='ENOENT')console.warn('[PAIR GROUP LOAD]',e.message);}
const checked=new Map();
function savePairs(){const tmp=pairFile+'.tmp';fs.writeFileSync(tmp,JSON.stringify({version:1,groups:[...pairGroups]},null,2));fs.renameSync(tmp,pairFile);}
async function discoverCustomerGroup(config,client,message){
 const id=jid(message?.from);if(!id.endsWith('@g.us')||mappedGroup(config,id))return;
 if(Date.now()-(checked.get(id)||0)<30000)return;
 try{
  const metadata=await client.sock.groupMetadata(id);
  const members=metadata?.participants;
  if(!Array.isArray(members))return;
  const own=members.filter(p=>[p.id,p.lid,p.phoneNumber].some(x=>x&&isSelf(client,x)));
  const valid=members.length===2&&own.length===1;
  const previous=pairGroups.has(id);
  if(valid)pairGroups.add(id);else pairGroups.delete(id);
  if(previous!==valid)savePairs();
  checked.set(id,Date.now());
 }catch(e){console.warn('[PAIR GROUP CHECK]',id,e.message);}
}
module.exports={jid,phone,mappedGroup,customerGroup,discoverCustomerGroup,selfIds,isSelf,allowedOwner,mappingOwner,officeFor};
