const assert=require('assert/strict');const {createGateway}=require('./ai_provider_gateway');
(async()=>{
 for(const status of [401,403,404,429,503]){
 const logs=[];const key='gsk_PRIVATE_KEY';const gateway=createGateway({settingsProvider:()=>({selected:'groq',keys:{groq:key}}),log:{log(){},warn:x=>logs.push(x)},fetchImpl:async(url,request)=>{assert.equal(url,'https://api.groq.com/openai/v1/chat/completions');assert.equal(request.headers.Authorization,'Bearer '+key);return {ok:false,status,text:async()=>'<html><script>unsafe()</script><h1>Blocked '+key+'</h1></html>',headers:{get:()=> 'request-123'}}}});
 await assert.rejects(gateway.generateJson({prompt:'test'}),e=>e.message.includes('HTTP '+status)&&e.message.includes('Blocked')&&!e.message.includes(key)&&!e.message.includes('unsafe()')&&!e.message.includes('<html>'));
 assert(logs[0].includes('request-123'));
 }
 console.log('PASS: Groq gateway endpoint, HTTP status/reason, request ID, HTML and key redaction');
})().catch(e=>{console.error(e);process.exitCode=1});
