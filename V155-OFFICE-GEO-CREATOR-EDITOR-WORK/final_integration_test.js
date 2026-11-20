const EventEmitter = require('events');
const Module = require('module');
const path = require('path');
const fs = require('fs');

const sent = [];
const replies = [];
let msgCounter = 0;
let activeClient = null;

class FakeClient extends EventEmitter {
  constructor() { super(); this.info = { wid: { _serialized: '99999@lid' } }; activeClient = this; }
  initialize() { setImmediate(() => { this.emit('authenticated'); this.emit('ready'); }); return Promise.resolve(); }
  async getState() { return 'CONNECTED'; }
  async getNumberId(n) { return { _serialized: String(n).replace(/\D/g,'') + '@c.us' }; }
  async sendMessage(target, payload, opts={}) {
    sent.push({target, payload, opts, __applicationNumber: global.__testCurrentApplication || null});
    return { id: {_serialized:`out_${++msgCounter}`}, fromMe:true };
  }
  async getChatById() { return null; }
  async getChats() { return []; }
}
class FakeMessage {
  constructor(client, data) { this._patch(data); }
  _patch(data) { this._data=data; this.id=data.id; this.from=data.from; this.author=data.author; this.body=data.body||''; this.hasMedia=Boolean(data.directPath||data.hasMedia); this.type=data.type; this.mimetype=data.mimetype; return this; }
}
const fakeWweb = { Client: FakeClient, LocalAuth: class LocalAuth { constructor(){} }, Message: FakeMessage,
  MessageMedia: class MessageMedia { constructor(mimetype,data,filename,filesize){this.mimetype=mimetype;this.data=data;this.filename=filename;this.filesize=filesize;} } };
const fakeQr = { generate(){} };
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'whatsapp-web.js') return fakeWweb;
  if (request === 'qrcode-terminal') return fakeQr;
  return originalLoad.apply(this, arguments);
};

require('./index.js');

// Verify the runtime Message boundary patch directly.
{
  const rawId = {fromMe:false, remote:'26114021924982@lid', id:'LID-TEST', $1:'false_26114021924982@lid_LID-TEST'};
  const wrapped = new fakeWweb.Message(null, {id:rawId, from:rawId.remote, author:rawId.remote, body:'', type:'chat', directPath:undefined});
  if (wrapped.id._serialized !== rawId.$1) throw new Error('Runtime LID MessageId normalization failed');
}

function makeMsg({text='', media=false, from='8801000000000@lid', author='8801000000000@lid', type='chat', mimetype='', id, group=false, groupName='Test Group', mediaData}) {
  const sid = id || `m_${++msgCounter}`;
  return {
    id: {fromMe:false, remote:from, id:sid, $1:`false_${from}_${sid}`},
    from, author, senderId:author, fromMe:false, body:text,
    hasMedia:media, type, mimetype, timestamp:Date.now(), directPath:media?'/mock/media':undefined,
    async getChat(){ return {isGroup:group || String(from).endsWith('@g.us'), name:groupName}; },
    async reply(t){ replies.push({to:from,text:String(t)}); return {id:{_serialized:`reply_${++msgCounter}`}}; },
    async downloadMedia(){ return {data:mediaData || Buffer.from(String(sid)).toString('base64'), mimetype:mimetype||'image/jpeg', filename:'doc.jpg'}; },
    async getQuotedMessage(){ return null; }
  };
}
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
async function send(m){
  const apps = String(m.body || '').match(/\d{6,}/g) || [];
  if (apps.length === 1) global.__testCurrentApplication = apps[0];
  activeClient.emit('message_create',m);
  await sleep(80);
}
function officeMediaFor(app) {
  const target = '8801747697869@c.us';
  return sent.filter(x => {
    if (!String(x.target).includes(target)) return false;
    const cap = String(x.opts?.caption || '');
    return cap.trim() === `${app} Documents`;
  });
}

(async()=>{
  await sleep(100);
  const customer='8801000000000@lid';
  const app='264052673';
  const appText=`আবেদন নম্বর: ${app}\nনাম: মোঃ জিহাদ মিয়া\nজন্ম তারিখ: 25/03/2008\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur`;

  // 1. A document received before an Application Number has no safe owner and
  // must never be attached to the next application.
  const pre='8801000000099@lid';
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:pre,author:pre,id:'PRE-1'}));
  await send(makeMsg({text:`আবেদন নম্বর: 264052699\nনাম: মোঃ প্রি অ্যাপ\nজন্ম তারিখ: 01/01/2000\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur`,from:pre,author:pre}));
  if (officeMediaFor('264052699').length !== 0) throw new Error('Pre-application document was incorrectly attached');

  // 1b. Application number arrives first, then Name/Zone/DOB arrive in separate
  // follow-up text messages. A document sent before all four fields must not be
  // released later; the customer sends a new document after completion.
  const split='8801000000011@lid';
  await send(makeMsg({text:'264177190',from:split,author:split,id:'SPLIT-APP'}));
  await send(makeMsg({text:'MST NASIMA',from:split,author:split,id:'SPLIT-NAME'}));
  await send(makeMsg({text:'zon-03',from:split,author:split,id:'SPLIT-ZONE'}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:split,author:split,id:'SPLIT-DOC'}));
  if (officeMediaFor('264177190').length !== 0) throw new Error('Incomplete split Application submitted document too early');
  await send(makeMsg({text:'01/01/2000',from:split,author:split,id:'SPLIT-DOB'}));
  if (officeMediaFor('264177190').length !== 0) throw new Error('Old document was attached after split Application completion');
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:split,author:split,id:'SPLIT-DOC-NEW'}));
  if (officeMediaFor('264177190').length !== 1) throw new Error('New document was not submitted after split Application completion');

  // 1B. Incomplete Application Number must NOT release a document to Office.
  const incomplete='8801000000077@lid';
  const officeBeforeIncomplete=sent.filter(x=>String(x.target).includes('8801747697869@c.us')).length;
  await send(makeMsg({text:'আবেদন নম্বর: 264052700\nনাম: অসম্পূর্ণ আবেদন',from:incomplete,author:incomplete}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:incomplete,author:incomplete,id:'INCOMPLETE-D1'}));
  const officeAfterIncomplete=sent.filter(x=>String(x.target).includes('8801747697869@c.us')).length;
  if (officeAfterIncomplete !== officeBeforeIncomplete) throw new Error('Document was sent before Application was accepted/completed');

  // 2. Single Application + one document: immediate, no wait for six.
  await send(makeMsg({text:appText,from:customer,author:customer}));
  if (!replies.some(x=>x.text.includes(`আবেদন নম্বর ${app} সফলভাবে গ্রহণ করা হয়েছে`))) throw new Error('Application receive acknowledgement missing');
  const beforeAppDocOffice = sent.filter(x=>String(x.target).includes('8801747697869@c.us') && typeof x.payload === 'string' && x.payload.includes(`আবেদন নম্বর: ${app}`));
  if (beforeAppDocOffice.length !== 0) throw new Error('Office received Application header before first Document');
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP1-D1'}));
  if (officeMediaFor(app).length !== 1) throw new Error('Document 1 was not immediately sent');

  // 3. Document 2 and 3 are also immediate and retain the same Office Serial.
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP1-D2'}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP1-D3'}));
  if (officeMediaFor(app).length !== 3) throw new Error('Documents 2/3 were not immediately sent');
  // A re-upload of identical bytes has a different WhatsApp message ID but
  // must not reach the office a second time.
  const duplicateBytes = Buffer.from('same-document-content').toString('base64');
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP1-D4',mediaData:duplicateBytes}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP1-D4-COPY',mediaData:duplicateBytes}));
  if (officeMediaFor(app).length !== 4) throw new Error('Duplicate document content was forwarded');
  const caps=officeMediaFor(app).map(x=>String(x.opts.caption));
  const appHeader=sent.find(x=>String(x.target).includes('8801747697869@c.us') && String(x.payload||'').includes(`আবেদন নম্বর: ${app}`));
  const serials=(appHeader ? [String(appHeader.payload).match(/জমা -([০-৯0-9]+)/)?.[1] || null] : []);
  if (!serials.length || !serials[0]) throw new Error('Office application serial missing');
  if (caps.some(c=>c.includes('25/03/2008') || c.includes('আবেদন নম্বর:') || c.includes('জমা'))) throw new Error('Application/DOB/serial leaked into Office document caption');
  if (!replies.some(x=>x.text.includes('ডকুমেন্টস ৩ জমা হয়েছে'))) throw new Error('3-document progress message missing');
  if (!caps.every(c=>c === '264052673 Documents')) throw new Error('Office document caption is not exact application Documents format');

  // 4. Ordinary age/text never goes to Office and session remains active.
  const officeCountBeforeText=officeMediaFor(app).length;
  await send(makeMsg({text:'বয়স ১৮ বছর',from:customer,author:customer}));
  if (officeMediaFor(app).length !== officeCountBeforeText) throw new Error('Age text was forwarded to Office');

  // 5. New Application creates new session and new serial.
  const app2='264052674';
  await send(makeMsg({text:`আবেদন নম্বর: ${app2}\nনাম: নতুন আবেদন\nজন্ম তারিখ: 25/03/2008\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur`,from:customer,author:customer}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP2-D1'}));
  if (officeMediaFor(app2).length !== 1) throw new Error('New application document not routed');  const app2Header=sent.find(x=>String(x.target).includes('8801747697869@c.us') && String(x.payload||'').includes(`আবেদন নম্বর: ${app2}`));
  const serial2=(String(app2Header?.payload||'').match(/জমা -([০-৯0-9]+)/)||[])[1];
  if (serial2===serials[0]) throw new Error('New Application reused previous Office Serial');

  // 6. Duplicate document/re-emitted event must not submit twice.
  const dup=makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'DUP-1'});
  await send(dup); const beforeDup=officeMediaFor(app2).length; activeClient.emit('message',dup); await sleep(100); const afterDup=officeMediaFor(app2).length;
  if (afterDup !== beforeDup) throw new Error('Duplicate document was submitted twice');

  // 7. Six maximum, no seven.
  for (let i=officeMediaFor(app2).length;i<6;i++) await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:`APP2-D${i+1}`}));
  if (officeMediaFor(app2).length !== 6) throw new Error('Six-document maximum failed');
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:customer,author:customer,id:'APP2-D7'}));
  if (officeMediaFor(app2).length !== 6) throw new Error('7th document was accepted');

  // 8. Two Application Numbers in one message with documents: accept both numbers,
  // but DO NOT guess which document belongs to which application.
  const multi='8801000000022@lid';
  await send(makeMsg({text:'আবেদন নম্বর: 264052681 এবং আবেদন নম্বর: 264052682\nনাম: দুই আবেদন\nজন্ম তারিখ: 01/01/2000\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur',from:multi,author:multi,media:true,type:'image',mimetype:'image/jpeg',id:'MULTI-UNASSIGNED'}));
  if (officeMediaFor('264052681').length || officeMediaFor('264052682').length) throw new Error('Ambiguous multi-application document was auto-routed');
  if (!replies.some(x=>x.to===multi && x.text.includes('একসাথে একাধিক আবেদন নম্বর'))) throw new Error('Multi-application clarification missing');

  // 9. Explicit Application Number on a later document selects the right application.
  await send(makeMsg({text:'আবেদন নম্বর: 264052682',from:multi,author:multi,media:true,type:'image',mimetype:'image/jpeg',id:'MULTI-682-1'}));
  if (officeMediaFor('264052682').length !== 1) throw new Error('Mentioned Application document was not routed');
  if (officeMediaFor('264052681').length !== 0) throw new Error('Document leaked to other Application');

  // 9b. An explicit Zone token in the Application has priority over the source
  // default; a Zon-03 Application must not silently go to default Zon-09.
  const autoSource='120363429304136711@g.us';
  const autoApp='264199999';
  const autoText=`আবেদনপত্র নম্বর : ${autoApp}\nমোঃ টেস্ট রাউটিং\n25/03/2008\nZon-03`;
  await send(makeMsg({text:autoText,from:autoSource,author:'26114021924982@lid',group:true,id:'AUTO-APP'}));
  const zon09Before=sent.filter(x=>String(x.target).includes('8801904325245@c.us') && typeof x.payload === 'string' && x.payload.includes(`আবেদন নম্বর: ${autoApp}`)).length;
  if (zon09Before !== 0) throw new Error('AUTO-OFFICE sent Application header before document');
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:autoSource,author:'26114021924982@lid',group:true,id:'AUTO-D1'}));
  const zon09After=sent.filter(x=>String(x.target).includes('8801904325245@c.us') && typeof x.payload === 'string' && x.payload.includes(`আবেদন নম্বর: ${autoApp}`)).length;
  if (zon09After !== 0) throw new Error('Explicit Zon-03 was incorrectly routed to default Zon-09');
  if (sent.filter(x=>String(x.target).includes('8801747697869@c.us') && typeof x.payload === 'string' && x.payload.includes(`আবেদন নম্বর: ${autoApp}`)).length !== 1) throw new Error('Explicit Zon-03 did not override the source default');

  // 10. Format takes priority and ends Application session for that customer.
  const fmt='8801000000001@lid';
  const formatText=`নামঃ এনামুল ইসলাম\nEnglish Name : Anamul Islam\nDate of Birth :10-05-2005\nকত তম সন্তান :3\nপিতার তথ্য\nমোঃ হারুন ভূইয়া\nমাতার তথ্য\nমোসাঃ সেলিনা বেগম\nগ্রাম : মনিপুর\nPostoffice : MONIPUR\nPost code: 3540\nউপজেলাঃ হোমনা\nজেলা: কুমিল্লা`;
  await send(makeMsg({text:`আবেদন নম্বর: 264052683\nনাম: ফরম্যাট টেকওভার\nজন্ম তারিখ: 02/02/2002\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur`,from:fmt,author:fmt}));
  const officeBeforeFormat=sent.filter(x=>String(x.target).includes('8801747697869@c.us')).length;
  await send(makeMsg({text:formatText,from:fmt,author:fmt}));
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:fmt,author:fmt,id:'FORMAT-D1'}));
  const officeAfterFormat=sent.filter(x=>String(x.target).includes('8801747697869@c.us')).length;
  if (officeAfterFormat !== officeBeforeFormat) throw new Error('Format document leaked to normal Office');
  if (sent.some(x=>String(x.target).includes('8801747697869@c.us') && typeof x.payload === 'string' && x.payload.includes('এনামুল ইসলাম'))) {
    throw new Error('Format text leaked to Office');
  }
  const formatGroupTextSends = sent.filter(x => String(x.target) === '120363429732077636@g.us' && typeof x.payload === 'string');
  if (!formatGroupTextSends.some(x => /^জাম-\d{2}$/.test(String(x.payload).trim()))) {
    throw new Error('Format Group did not receive only the submission marker');
  }
  if (formatGroupTextSends.some(x => String(x.payload).includes('এনামুল ইসলাম') || String(x.payload).includes('Date of Birth'))) {
    throw new Error('Raw Format content was forwarded');
  }
  if (!sent.some(x=>String(x.target)==='120363429732077636@g.us' && x.payload && typeof x.payload==='object' && x.payload.data)) throw new Error('Format document did not reach Format Group');

  // 11. Failed Office send => no false customer success.
  const failed='8801000000088@lid';
  await send(makeMsg({text:'আবেদন নম্বর: 264052688\nনাম: ব্যর্থ সাবমিশন\nজন্ম তারিখ: 03/03/2003\nঅফিস: অঞ্চল-০৩ / Zon-03 Azimpur',from:failed,author:failed}));
  const replyBefore=replies.length;
  const originalSend=activeClient.sendMessage.bind(activeClient);
  activeClient.sendMessage=async function(target,payload,opts={}) { if (String(target).includes('8801747697869')) throw new Error('MOCK OFFICE FAILURE'); return originalSend(target,payload,opts); };
  await send(makeMsg({media:true,type:'image',mimetype:'image/jpeg',from:failed,author:failed,id:'FAIL-D1'}));
  activeClient.sendMessage=originalSend;
  if (replies.length !== replyBefore) throw new Error('False customer success after Office failure');

  // Static requirements/dependency checks.
  const src=fs.readFileSync(path.join(__dirname,'index.js'),'utf8');
  for (const fn of ['getOffices','cleanText','loadOfficeMatchApplications','expireFormatSessionForApplication','expireApplicationSessionForNewStart','sendDocumentProgress']) {
    if (!new RegExp(`(?:async\\s+)?function\\s+${fn}\\s*\\(`).test(src)) throw new Error(`Missing function: ${fn}`);
  }
  const cfg=fs.readFileSync(path.join(__dirname,'config.js'),'utf8');
  if (!cfg.includes("DOCUMENT_BATCH_WAIT_MODE: 'IMMEDIATE'")) throw new Error('Config is not IMMEDIATE');
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'package.json'),'utf8'));
  if (pkg.dependencies['whatsapp-web.js']!=='1.34.6' || pkg.dependencies.puppeteer!=='24.38.0' || pkg.dependencies['puppeteer-core']!=='24.38.0') throw new Error('Pinned dependencies changed');
  if (pkg.scripts.postinstall) throw new Error('postinstall source patch must not exist');
  if (src.includes('window.require(\'WAWebDownloadManager\')')) throw new Error('Old direct-media workaround should not be used in complete base');

  console.log('PASS: runtime WA Web LID MessageId normalization');
  console.log('PASS: Application before Document');
  console.log('PASS: Document before Application');
  console.log('PASS: incomplete/unaccepted Application blocks Office document submission');
  console.log('PASS: 1 document immediate submission');
  console.log('PASS: 2/3 documents immediate submission');
  console.log('PASS: same Application keeps same Office Serial');
  console.log('PASS: new Application creates new session + new Serial');
  console.log('PASS: age/ordinary text never forwarded to Office');
  console.log('PASS: Application/DOB text never sent to Office as document');
  console.log('PASS: multi-Application message accepted without ambiguous document routing');
  console.log('PASS: explicit Application Number mention routes the document correctly');
  console.log('PASS: Format priority + Format Group document');
  console.log('PASS: duplicate document/re-emission protection');
  console.log('PASS: hard 6-document limit and 7th rejection');
  console.log('PASS: failed Office submission has no false customer confirmation');
  console.log('ALL COMPLETE BASE INTEGRATION TESTS PASS');
  process.exit(0);
})().catch(e=>{ console.error('COMPLETE BASE INTEGRATION TEST FAILED:',e.stack||e); process.exit(1); });
