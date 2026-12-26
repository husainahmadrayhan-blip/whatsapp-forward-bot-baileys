const assert=require('assert');
const bridge=require('./unified_platform_bridge');
(async()=>{
 const calls=[];
 const fetchImpl=async(url,options={})=>{
  calls.push({url,options});
  const body=JSON.parse(options.body||'{}');
  if(url.endsWith('/api/internal/bot/hold'))return {ok:true,status:200,json:async()=>({ok:true,holdId:'hold-123',status:'held'})};
  if(url.endsWith('/api/internal/bot/settle'))return {ok:true,status:200,json:async()=>({ok:true,status:body.success?'settled':'released'})};
  throw new Error('unexpected URL '+url);
 };
 const hold=await bridge.walletHold({phone:'01712345678',userId:1},400,'m_pdf','m_pdf:job-1',{baseUrl:'http://127.0.0.1:3401',key:'test-key',fetchImpl});
 assert.strictEqual(hold.reservationKey,'hold-123');
 assert.strictEqual(calls[0].options.headers['X-Platform-Key'],'test-key');
 assert.strictEqual(JSON.parse(calls[0].options.body).amountPaisa,400);
 const settled=await bridge.walletSettle(hold.reservationKey,true,'job-1',{baseUrl:'http://127.0.0.1:3401',key:'test-key',fetchImpl});
 assert.strictEqual(settled.status,'settled');
 const released=await bridge.walletSettle(hold.reservationKey,false,'job-1',{baseUrl:'http://127.0.0.1:3401',key:'test-key',fetchImpl});
 assert.strictEqual(released.status,'released');
 console.log('PASS bridge hold/settle/release API contract');
})().catch(e=>{console.error(e);process.exit(1)});
