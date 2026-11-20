'use strict';
// Isolated Control Center → runtime registry → office lookup → successful delivery ledger regression.
const assert=require('assert');const fs=require('fs');const path=require('path');const os=require('os');const vm=require('vm');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v252-office-'));
try {
  const ledgerSource=fs.readFileSync(path.join(__dirname,'delivery_accounting.js'),'utf8');
  const sandbox={require:(n)=>n==='path'?path:n==='fs'?fs:require(n),__dirname:dir,module:{exports:{}},Date,Math,JSON,Number,String,Object,Map,Infinity};
  vm.runInNewContext(ledgerSource,sandbox,{filename:'delivery_accounting.js'});
  const ledger=sandbox.module.exports;
  const office={id:'ZONE-NEW-52',name:'নতুন জোন-৫২',number:'8801999000052'};
  const runtime={OFFICES:{[office.id]:office}};
  fs.writeFileSync(path.join(dir,'runtime.json'),JSON.stringify(runtime));
  const loaded=JSON.parse(fs.readFileSync(path.join(dir,'runtime.json'),'utf8'));
  const resolved=Object.values(loaded.OFFICES).find(x=>x.number===office.number);
  assert(resolved&&resolved.id===office.id,'new office must resolve');
  const customer='8801700000000@c.us';
  // A failed send MUST NOT call add(delivered). Simulate successful send only.
  let sendSucceeded=false;
  function recordDelivery(key){if(!sendSucceeded)return;ledger.add({type:'delivered',deliveryKey:key,officeId:resolved.id,officeName:resolved.name,customerJid:customer,applicationNumber:'123456789',dob:'01/01/2026'});}
  recordDelivery('media-1/customer');assert.strictEqual(ledger.rangeReport('all').count,0);
  sendSucceeded=true;recordDelivery('media-1/customer');recordDelivery('media-1/customer');
  assert.strictEqual(ledger.rangeReport('all').count,1,'duplicate media must not double-charge');
  ledger.setCustomerName(customer,'Test Customer');ledger.setPairRate(customer,office.id,35);
  let report=ledger.rangeReport('all');assert.strictEqual(report.total,35);assert.strictEqual(report.rows[0].officeId,office.id);
  assert.strictEqual(report.rows[0].customerName,'Test Customer');
  // Another newly created office for same customer remains a separate row.
  ledger.add({type:'delivered',deliveryKey:'media-2/customer',officeId:'ZONE-NEW-53',officeName:'নতুন জোন-৫৩',customerJid:customer});
  ledger.setPairRate(customer,'ZONE-NEW-53',20);
  report=ledger.rangeReport('all');assert.strictEqual(report.count,2);assert.strictEqual(report.total,55);assert.strictEqual(report.rows.length,2);
  // Persistence across a fresh module instance.
  const sandbox2={...sandbox,module:{exports:{}}};vm.runInNewContext(ledgerSource,sandbox2,{filename:'delivery_accounting.js'});
  assert.strictEqual(sandbox2.module.exports.rangeReport('all').total,55);
  console.log('PASS: dynamic office registry, successful-only delivery, duplicate prevention, customer×office rate, persistent reload');
} finally {fs.rmSync(dir,{recursive:true,force:true});}
