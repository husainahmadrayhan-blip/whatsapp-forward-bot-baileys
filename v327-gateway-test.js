const assert=require('assert/strict'),http=require('http');
const {createGateway,routerConfig}=require('./ai_provider_gateway');
(async()=>{
 const calls=[];let fail=false;
 const server=http.createServer((req,res)=>{let body='';req.on('data',b=>body+=b);req.on('end',()=>{calls.push({path:req.url,key:req.headers.authorization,body:JSON.parse(body)});res.writeHead(fail?503:200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}));});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
  const cfg={selected:'auto',keys:{gemini:'test-gem',freellmapi:'freellmapi-test'},freellmapi:{baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'auto:fast'}};
  const gate=createGateway({settingsProvider:()=>cfg,log:{log(){},warn(){}},fetchImpl:(url,opts)=>url.includes('googleapis')?Promise.resolve({ok:false,status:503}):fetch(url,opts)});
  const r=await gate.generateJson({task:'text',prompt:'Return JSON'});assert.equal(r.provider,'freellmapi');assert(r.failures.some(f=>f.includes('HTTP 503')));
  assert.equal(calls[0].path,'/v1/chat/completions');assert.equal(calls[0].key,'Bearer freellmapi-test');assert.equal(calls[0].body.model,'auto:fast');
  const image=await gate.generateJson({task:'parent-image',prompt:'Read',parts:[{inlineData:{mimeType:'image/png',data:'AA=='}}]});assert.equal(image.provider,'freellmapi');assert.equal(calls[1].body.messages[0].content[1].image_url.url,'data:image/png;base64,AA==');
  fail=true;await assert.rejects(()=>gate.generateJson({task:'failure',prompt:'JSON'}),/HTTP 503/);const count=calls.length;await assert.rejects(()=>gate.generateJson({task:'failure',prompt:'JSON'}),/cooldown/);assert.equal(calls.length,count);
  fail=false;cfg.freellmapi.model='auto:reliable';assert((await gate.generateJson({task:'failure',prompt:'JSON'})).value.ok);
  assert.throws(()=>routerConfig({baseUrl:'https://example.com/v1'}),/loopback/);
  const noKeys=createGateway({settingsProvider:()=>({keys:{},selected:'auto'}),log:{log(){},warn(){}}});await assert.rejects(()=>noKeys.generateJson({prompt:'JSON'}),/key নেই/);
  console.log('PASS: real local HTTP router, Gemini 503 fallback, text/image content, model settings, cooldown, config-change recovery, no-key skip.');
 }finally{await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
