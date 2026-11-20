'use strict';
const assert=require('assert/strict'),fs=require('fs'),vm=require('vm');
const {createGateway}=require('./ai_provider_gateway');const log={log(){},warn(){}};
const reply=(text)=>({ok:true,status:200,json:async()=>({choices:[{message:{content:text}}]})});
(async()=>{
 let calls=[],time=1000,keys={gemini:'gem-key',groq:'groq-key',openrouter:'or-key',mistral:'m-key',cloudflare:'cf-key'};
 const gate=createGateway({log,now:()=>time,settingsProvider:()=>({selected:'auto',keys,accountId:'a'.repeat(32)}),fetchImpl:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});if(url.includes('googleapis'))return {ok:false,status:503};return reply('{"name":"AMIN"}')}});
 const result=await gate.generateJson({task:'make-json',prompt:'Return JSON'});assert.equal(result.provider,'groq');assert.equal(result.value.name,'AMIN');assert.equal(calls.length,2);
 calls=[];assert.equal((await gate.generateJson({task:'make-json',prompt:'Return JSON again'})).provider,'groq');assert.equal(calls.length,1);
 calls=[];const image=await gate.generateJson({task:'parent-image',prompt:'Read image',parts:[{inlineData:{mimeType:'image/png',data:'AA=='}}]});assert.equal(image.provider,'openrouter');assert.equal(calls.length,1);assert(calls[0].body.messages[0].content[1].image_url.url.startsWith('data:image/png;'));
 let attempts=[];const denied=createGateway({log,now:()=>time,settingsProvider:()=>({selected:'auto',keys}),fetchImpl:async(url)=>{attempts.push(url);return {ok:false,status:403}}});
 await assert.rejects(()=>denied.generateJson({prompt:'Return JSON'}),/সব configured AI/);const count=attempts.length;await assert.rejects(()=>denied.generateJson({prompt:'Return JSON'}),/cooldown/);assert.equal(attempts.length,count);
 let key='old',badCalls=0;const changing=createGateway({log,now:()=>time,settingsProvider:()=>({selected:'auto',keys:{gemini:key}}),fetchImpl:async()=>{badCalls++;return key==='old'?{ok:false,status:401}:{ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"ok":true}'}]}}]})}}});
 await assert.rejects(()=>changing.generateJson({prompt:'Return JSON'}));key='new';assert((await changing.generateJson({prompt:'Return JSON'})).value.ok);assert.equal(badCalls,2);
 const noKeys=createGateway({log,settingsProvider:()=>({selected:'auto',keys:{}}),fetchImpl:async()=>{throw Error('must not call')}});await assert.rejects(()=>noKeys.generateJson({prompt:'Return JSON'}),/key নেই/);
 // Production Make helper routes through the gateway even with no Gemini key.
 const main=fs.readFileSync(__dirname+'/index.js','utf8'),a=main.indexOf('async function callMakeGemini('),b=main.indexOf('// One persistent Python worker',a);let task;
 const ctx={makeGeminiKey:()=>'',require:()=>({generateJson:async args=>{task=args.task;return {value:{ok:true}}}})};vm.createContext(ctx);vm.runInContext(main.slice(a,b)+'\nthis.run=callMakeGemini;',ctx);assert((await ctx.run([],'Return JSON')).ok);assert.equal(task,'make-json');
 // Parent-image helper routes through the same gateway and keeps BRN/date validation.
 const parent=fs.readFileSync(__dirname+'/V153-Engine/src/index.js','utf8'),pa=parent.indexOf('async function geminiParentImage('),pb=parent.indexOf('async function askMissingParentOrDocuments',pa);let parentTask;
 const imageCtx={localGeminiKey:()=>'',downloadMediaMessage:async()=>Buffer.from('mock'),P:()=>({}),socket:{},normalizeDigits:x=>x,Buffer,require:()=>({generateJson:async args=>{parentTask=args.task;return {value:{brn:'12345678901234567',birthDate:'01/02/2000'}}}})};vm.createContext(imageCtx);vm.runInContext(parent.slice(pa,pb)+'\nthis.run=geminiParentImage;',imageCtx);assert.equal((await imageCtx.run({message:{imageMessage:{mimetype:'image/png'}}},'father')).brn,'12345678901234567');assert.equal(parentTask,'parent-image');
 console.log('PASS: text/image capability routing, provider failure, cooldown, changed key, no keys, Make and parent-image production hooks');
})().catch(e=>{console.error(e);process.exit(1)});
