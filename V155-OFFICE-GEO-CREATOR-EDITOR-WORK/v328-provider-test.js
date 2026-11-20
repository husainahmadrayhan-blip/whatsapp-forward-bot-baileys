const assert=require('assert/strict');const {createGateway,IDS}=require('./ai_provider_gateway');
(async()=>{
 const keys=Object.fromEntries(IDS.map(p=>[p,'test-key']));
 for(const selected of IDS){
  const calls=[];const g=createGateway({log:{log(){},warn(){}},settingsProvider:()=>({selected,keys,accountId:'a'.repeat(32)})});
  await assert.rejects(()=>g.runTask({task:'format',operation:async p=>{calls.push(p);throw Error('selected failed')}}));assert.deepEqual(calls,[selected]);
 }
 const calls=[];const g=createGateway({log:{log(){},warn(){}},settingsProvider:()=>({selected:'auto',keys,accountId:'a'.repeat(32)})});
 const r=await g.runTask({task:'format',operation:async p=>{calls.push(p);if(p==='gemini')throw Error('503');return {ok:true}}});assert.equal(r.provider,'groq');assert.deepEqual(calls,['gemini','groq']);
 const rule=createGateway({settingsProvider:()=>({selected:'rules',keys})});await assert.rejects(()=>rule.runTask({task:'format',operation:()=>{throw Error('must not call')}}),/অনুপলব্ধ/);
 console.log('PASS: all 7 explicit providers call only themselves; Auto fails over; Rules calls no AI.');
})().catch(e=>{console.error(e);process.exitCode=1});
