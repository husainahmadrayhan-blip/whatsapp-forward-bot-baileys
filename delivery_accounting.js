const fs=require('fs');const path=require('path');
const FILE=path.join(__dirname,'office-delivery-accounting.json');
function load(){
 const fallback={events:[],officeRates:{},customerRates:{}};
 for(const f of [FILE,FILE+'.bak']){
  try {const d=JSON.parse(fs.readFileSync(f,'utf8'));if(d&&Array.isArray(d.events)){
    d.officeRates ||= {};d.customerRates ||= {};d.pairRates ||= {};d.customerServiceRates ||= {};
    return d;
  }}catch(e){if(fs.existsSync(f))console.error('[ACCOUNTING READ ERROR]',f,e.message)}
 }
 return fallback;
}
function save(d){
 const tmp=FILE+'.'+process.pid+'.'+Math.random().toString(36).slice(2)+'.tmp';
 const backup=FILE+'.bak';
 fs.writeFileSync(tmp,JSON.stringify(d,null,2),'utf8');
 try {
  // Never replace the last good backup with a malformed/empty primary file.
  if(fs.existsSync(FILE)){
   try {
    const previous=JSON.parse(fs.readFileSync(FILE,'utf8'));
    if(!previous||!Array.isArray(previous.events))throw new Error('Invalid accounting schema');
    const backupTmp=backup+'.'+process.pid+'.tmp';
    try { fs.copyFileSync(FILE,backupTmp); fs.renameSync(backupTmp,backup); }
    finally { try { if(fs.existsSync(backupTmp))fs.unlinkSync(backupTmp); } catch(_) {} }
   } catch(error) {
    console.error('[ACCOUNTING PRIMARY INVALID; BACKUP PRESERVED]',error.message);
   }
  }
  fs.renameSync(tmp,FILE);
 } finally { try { if(fs.existsSync(tmp))fs.unlinkSync(tmp); } catch(_) {} }
}
function windowStart(ts=Date.now()){
 // Accounting cycle: 11:30 Asia/Dhaka through the following day 11:30.
 // Dhaka is UTC+06:00, so 11:30 local is 05:30 UTC.
 const local=new Date(Number(ts)+6*3600000);
 const y=local.getUTCFullYear(),m=local.getUTCMonth(),day=local.getUTCDate();
 let start=Date.UTC(y,m,day,5,30);
 if(Number(ts)<start)start-=86400000;
 return start;
}
function add(e){const d=load();const id=e.id||`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;if(e.deliveryKey&&d.events.some(x=>x.type===e.type&&x.deliveryKey===e.deliveryKey))return d.events.find(x=>x.type===e.type&&x.deliveryKey===e.deliveryKey);const officeId=String(e.officeId||'');const customerJid=String(e.customerJid||'');const rates=d.pairRates||{};const rateKey=JSON.stringify([customerJid,officeId]);const selected=rates[rateKey]??d.customerRates?.[customerJid]??d.officeRates?.[officeId];const service=String(e.serviceType|| (e.applicationNumber?'application':(e.formatSerial||e.formatName?'format':'image'))).toLowerCase();
 const byService=d.customerServiceRates?.[customerJid]?.[service];
 const rate=e.type==='delivered'?Number(byService??selected??0):0;d.events.push({id,at:Date.now(),...e,...(e.type==='delivered'?{rate,amount:rate,priced:byService!==undefined||selected!==undefined}: {})});save(d);return d.events[d.events.length-1]}
function setRate(kind,id,rate){const d=load();const k=kind==='office'?'officeRates':'customerRates';d[k][id]=Math.max(0,Number(rate)||0);save(d)}
function setServiceRate(jid,service,rate){
 service=String(service||'').toLowerCase();if(!['application','format','image'].includes(service))throw new Error('Invalid service');
 const d=load();jid=String(jid);d.customerServiceRates ||= {};d.customerServiceRates[jid] ||= {};
 d.customerServiceRates[jid][service]=Math.max(0,Number(rate)||0);save(d);return d.customerServiceRates[jid];
}
function setCustomerName(jid,name){const d=load();d.customerNames=d.customerNames||{};d.customerNames[String(jid)]=String(name||'').trim().slice(0,150);save(d)}
function setPairRate(jid,officeId,rate){const d=load();d.pairRates=d.pairRates||{};d.pairRates[JSON.stringify([String(jid),String(officeId)])]=Math.max(0,Number(rate)||0);for(const e of d.events){if(e.type==='delivered'&&String(e.customerJid)===String(jid)&&String(e.officeId)===String(officeId)&&!e.priced){e.rate=d.pairRates[JSON.stringify([String(jid),String(officeId)])];e.amount=e.rate;e.priced=true;}}save(d)}
function rangeReport(period='day',at=Date.now()){
 const d=load(), now=new Date(at+21600000),year=now.getUTCFullYear(),month=now.getUTCMonth(),date=now.getUTCDate(),weekday=now.getUTCDay();
 let start,end;
 if(period==='all'){start=0;end=Infinity}
 else if(period==='month'){start=Date.UTC(year,month,1)-21600000;end=Date.UTC(year,month+1,1)-21600000}
 else if(period==='week'){start=Date.UTC(year,month,date-((weekday+6)%7))-21600000;end=start+7*86400000}
 else {start=windowStart(at);end=start+86400000}
 const rows=new Map(),offices=new Map(),customers=new Map();let total=0,count=0;
 for(const e of d.events){if(e.type!=='delivered'||Number(e.at)<start||Number(e.at)>=end)continue;
  const jid=String(e.customerJid||''),officeId=String(e.officeId||'');const key=JSON.stringify([jid,officeId]);const rate=Number(e.rate??e.amount??0);const row=rows.get(key)||{serviceRates:d.customerServiceRates?.[jid]||{},customerJid:jid,customerName:d.customerNames?.[jid]||'',customerPhone:e.customerPhone||'',officeId,officeName:e.officeName||officeId,count:0,amount:0,rate:Number(d.customerServiceRates?.[jid]?.image??d.pairRates?.[key]??d.customerRates?.[jid]??d.officeRates?.[officeId]??0),items:[]};
  row.count++;row.amount+=rate;row.items.push({id:e.id,at:e.at,applicationNumber:e.applicationNumber||'',formatName:e.formatName||'',applicantName:e.applicantName||e.name||'',formatSerial:e.formatSerial||'',officeId,officeName:e.officeName||officeId,dob:e.dob||'',serviceType:e.serviceType||'image',rate,amount:rate,manual:!!e.manual});rows.set(key,row);
  const o=offices.get(officeId)||{officeId,officeName:e.officeName||officeId,count:0,amount:0};o.count++;o.amount+=rate;offices.set(officeId,o);
  const c=customers.get(jid)||{customerJid:jid,name:d.customerNames?.[jid]||'',count:0,amount:0};c.count++;c.amount+=rate;customers.set(jid,c);count++;total+=rate;
 }
 return {period,start,end:Number.isFinite(end)?end:null,count,total,rows:[...rows.values()],offices:[...offices.values()],customers:[...customers.values()]};
}
function targetDeliveryReport(fromDate,toDate){
 const validDate=v=>{const s=String(v||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw new Error('তারিখ YYYY-MM-DD ফরম্যাটে দিন');const d=new Date(s+'T00:00:00+06:00'),check=new Date(s+'T00:00:00Z');if(!Number.isFinite(d.getTime())||!Number.isFinite(check.getTime())||check.toISOString().slice(0,10)!==s)throw new Error('সঠিক তারিখ দিন');return d.getTime();};
 const start=validDate(fromDate),end=validDate(toDate)+86400000;if(end<=start)throw new Error('শেষ তারিখ শুরুর তারিখের আগে হতে পারবে না');
 const d=load(),lidMap=new Map(),zoneMap=new Map();let total=0;
 const zoneOf=e=>{const text=String(e.officeName||'')+' '+String(e.officeId||'');const m=text.match(/(?:ZONE|ZON|ZONE_|জোন|অঞ্চল)[\s_-]*0*([০-৯0-9]{1,3})/i);const z=m?String(m[1]).replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c))):'';return m?'ZONE_'+String(Number(z)).padStart(2,'0'):(String(e.officeId||e.officeName||'ZONE_UNKNOWN').trim()||'ZONE_UNKNOWN');};
 for(const e of d.events){if(e.type!=='delivered'||Number(e.at)<start||Number(e.at)>=end)continue;const jid=String(e.customerJid||'').trim();if(!jid)continue;const zone=zoneOf(e),lid=lidMap.get(jid)||{customerJid:jid,total:0,zones:new Map()};lid.total++;lid.zones.set(zone,(lid.zones.get(zone)||0)+1);lidMap.set(jid,lid);zoneMap.set(zone,(zoneMap.get(zone)||0)+1);total++;}
 const lids=[...lidMap.values()].map(x=>({customerJid:x.customerJid,total:x.total,zones:[...x.zones].map(([zone,count])=>({zone,count})).sort((a,b)=>a.zone.localeCompare(b.zone))})).sort((a,b)=>a.customerJid.localeCompare(b.customerJid));
 const zones=[...zoneMap].map(([zone,count])=>({zone,count})).sort((a,b)=>a.zone.localeCompare(b.zone));return {fromDate,toDate,start,end,total,lidCount:lids.length,zones,lids};
}
function summary(at=Date.now(),period='day'){const d=load(),start=period==='all'?0:windowStart(at),end=period==='all'?Infinity:start+86400000,ev=d.events.filter(x=>x.at>=start&&x.at<end);const offices={},customers={};
 for(const e of ev){if(e.officeId){const o=offices[e.officeId]||(offices[e.officeId]={officeId:e.officeId,officeName:e.officeName||e.officeId,received:0,matched:0,delivered:0,failed:0,rate:Number(d.officeRates[e.officeId]||0),amount:0,items:[]});if(e.type==='received')o.received++;if(e.type==='matched')o.matched++;if(e.type==='delivered')o.delivered++;if(e.type==='failed')o.failed++;o.items.push({at:e.at,type:e.type,applicationNumber:e.applicationNumber||'',dob:e.dob||'',manual:!!e.manual});}
 if(e.type==='delivered'&&e.customerJid){const c=customers[e.customerJid]||(customers[e.customerJid]={jid:e.customerJid,phone:e.customerPhone||'',delivered:0,rate:Number(d.customerRates[e.customerJid]||0),serviceRates:d.customerServiceRates?.[e.customerJid]||{},amount:0,items:[]});if(!c.phone&&e.customerPhone)c.phone=e.customerPhone;c.delivered++;c.items.push({at:e.at,applicationNumber:e.applicationNumber||'',dob:e.dob||'',manual:!!e.manual});}}
 for(const o of Object.values(offices))o.amount=o.delivered*o.rate;for(const c of Object.values(customers))c.amount=c.delivered*c.rate;
 return {start,end:Number.isFinite(end)?end:null,offices:Object.values(offices),customers:Object.values(customers),unmatched:ev.filter(x=>x.type==='failed'&&x.pending===true),rates:{office:d.officeRates,customer:d.customerRates}}}
function saveClosedWindowSnapshot(at=Date.now()-60000){
 const d=load();const snap=summary(windowStart(at)-1);d.closedReports=d.closedReports||{};
 const key=String(snap.start);d.closedReports[key]={...snap,savedAt:Date.now()};
 save(d);return d.closedReports[key]
}
function getClosedWindowSnapshot(at=Date.now()-60000){const d=load();const start=windowStart(at)-86400000;return d.closedReports?.[String(start)]||null}
function closedReport(at=Date.now()-60000){return getClosedWindowSnapshot(at)||saveClosedWindowSnapshot(at)}
function pendingDir(){const d=path.join(__dirname,'office-unmatched-media');fs.mkdirSync(d,{recursive:true});return d}
function storePending(media,meta={}){const id=`p-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;const ext=String(media?.mimetype||'').includes('pdf')?'.pdf':'.jpg';const file=path.join(pendingDir(),id+ext);fs.writeFileSync(file,Buffer.from(String(media?.data||''),'base64'));add({id,type:'failed',pending:true,...meta,file,mimetype:media?.mimetype||'image/jpeg',filename:media?.filename||('office'+ext)});return id}
function listPending(){return load().events.filter(x=>x.type==='failed'&&x.pending===true).sort((a,b)=>Number(b.at)-Number(a.at))}
function clearPending(){const d=load();const removed=d.events.filter(x=>x.type==='failed'&&x.pending===true);d.events=d.events.filter(x=>!(x.type==='failed'&&x.pending===true));const dir=path.resolve(pendingDir());for(const row of removed){if(!row.file)continue;const file=path.resolve(String(row.file));if(path.dirname(file)===dir){try{if(fs.existsSync(file))fs.unlinkSync(file)}catch(e){console.warn('[ACCOUNTING PENDING CLEAR]',e.message)}}}save(d);return removed.length}
function getPending(id){const d=load();return d.events.find(x=>x.id===id&&x.pending===true)||null}
function updatePending(id,patch={}){const d=load();const e=d.events.find(x=>x.id===id&&x.pending===true);if(!e)return null;Object.assign(e,patch);save(d);return e}
function pendingMedia(id){const e=getPending(id);if(!e||!e.file||!fs.existsSync(e.file))return null;return {event:e,media:{data:fs.readFileSync(e.file).toString('base64'),mimetype:e.mimetype||'image/jpeg',filename:e.filename||'office.jpg'}}}
function resolvePending(id,extra={}){const d=load();const e=d.events.find(x=>x.id===id);if(!e)return false;e.pending=false;e.resolvedAt=Date.now();Object.assign(e,extra);save(d);return true}
function workSummary(at=Date.now()-60000){const d=load(),start=windowStart(at),end=start+86400000,rows={};for(const e of d.events.filter(x=>x.at>=start&&x.at<end&&x.type==='work')){const id=String(e.customerJid||'');if(!id)continue;const r=rows[id]||(rows[id]={jid:id,format:0,application:0,document:0});if(e.workType==='format')r.format++;else if(e.workType==='application')r.application++;else if(e.workType==='document')r.document++;}return {start,end,customers:Object.values(rows)}}
function recordOcrPlainText(entry={}){
 const d=load();
 d.ocrPlainTexts=Array.isArray(d.ocrPlainTexts)?d.ocrPlainTexts:[];
 const seq=d.ocrPlainTexts.length+1;
 const item={
  id:entry.id||`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
  serial:seq,
  at:Date.now(),
  officeId:String(entry.officeId||''),
  officeName:String(entry.officeName||''),
  sourceJid:String(entry.sourceJid||''),
  customerJid:String(entry.customerJid||''),
  applicationNumber:String(entry.applicationNumber||''),
  nameBn:String(entry.nameBn||''),
  nameEn:String(entry.nameEn||''),
  brn:String(entry.brn||''),
  dob:String(entry.dob||''),
  status:String(entry.status||'processed'),
  plainText:String(entry.plainText||'')
 };
 d.ocrPlainTexts.push(item);
 if(d.ocrPlainTexts.length>1000)d.ocrPlainTexts=d.ocrPlainTexts.slice(-1000);
 save(d);
 return item;
}
function listOcrPlainTexts(limit=200){
 const d=load();
 const list=Array.isArray(d.ocrPlainTexts)?d.ocrPlainTexts:[];
 return list.slice(-Math.max(1,Number(limit)||200)).reverse();
}
function searchOcrPlainTexts(opts = {}) {
 const q = String(opts.query ?? opts.q ?? '').trim().toLowerCase();
 const nameQ = String(opts.name || '').trim().toLowerCase();
 const dobQ = String(opts.dob || '').trim().toLowerCase();
 const limit = Math.max(1, Math.min(1000, Number(opts.limit || 200) || 200));
 const list = typeof listOcrPlainTexts === 'function' ? listOcrPlainTexts(1000) : [];
 const filtered = list.filter((item) => {
  if (!item || typeof item !== 'object') return false;
  if (nameQ) {
   const hayName = `${item.nameBn || ''} ${item.nameEn || ''} ${item.applicantName || ''} ${item.name || ''}`.toLowerCase();
   if (!hayName.includes(nameQ)) return false;
  }
  if (dobQ) {
   const hayDob = String(item.dob || item.birthDate || '').toLowerCase();
   if (!hayDob.includes(dobQ)) return false;
  }
  if (q) {
   const hay = [
    item.plainText,
    item.nameBn,
    item.nameEn,
    item.applicantName,
    item.name,
    item.dob,
    item.birthDate,
    item.brn,
    item.applicationNumber,
    item.officeName,
    item.officeId,
    item.customerJid,
    item.sourceJid
   ].map(v => String(v || '')).join(' ').toLowerCase();
   if (!hay.includes(q)) return false;
  }
  return true;
 });
 return filtered.slice(0, limit);
}
module.exports={listPending,add,setRate,setServiceRate,setCustomerName,setPairRate,rangeReport,targetDeliveryReport,summary,workSummary,windowStart,saveClosedWindowSnapshot,getClosedWindowSnapshot,closedReport,storePending,getPending,updatePending,pendingMedia,resolvePending,clearPending,recordOcrPlainText,listOcrPlainTexts,searchOcrPlainTexts};
