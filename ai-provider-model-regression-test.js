'use strict';
const assert=require('node:assert/strict');
const {createGateway,MODELS}=require('./ai_provider_gateway');
(async()=>{
  assert.equal(MODELS.gemini,'gemini-2.5-flash');
  assert.equal(MODELS.groq,'openai/gpt-oss-20b');
  for (const provider of ['gemini','groq']) {
    let called=false;
    const gateway=createGateway({settingsProvider:()=>({selected:provider,keys:{gemini:'test-gemini-key',groq:'test-groq-key'}}),log:{log(){},warn(){}},fetchImpl:async(url,req)=>{
      called=true; const body=JSON.parse(req.body);
      if(provider==='gemini') { assert.match(url,/models\/gemini-2\.5-flash:generateContent$/); return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"ok":true}'}]}}]})}; }
      assert.equal(url,'https://api.groq.com/openai/v1/chat/completions'); assert.equal(body.model,'openai/gpt-oss-20b');
      return {ok:true,json:async()=>({choices:[{message:{content:'{"ok":true}'}}]})};
    }});
    const result=await gateway.generateJson({prompt:'test'}); assert.equal(result.value.ok,true); assert.equal(result.provider,provider); assert(called);
  }
  console.log('PASS: Gemini and Groq gateways send the current supported model IDs');
})().catch(e=>{console.error(e);process.exitCode=1});
