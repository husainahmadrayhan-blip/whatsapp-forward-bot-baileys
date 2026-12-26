'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const ocrUsage=require('./ocr_usage_tracker');
const ROOT=path.join(__dirname,'V153-Engine','react-parser');
const IDS=['gemini','groq'];
const MODELS={freellmapi:'auto:fast',gemini:'gemini-3.5-flash-lite',groq:'openai/gpt-oss-20b',openrouter:'openrouter/free',mistral:'mistral-small-latest',cloudflare:'@cf/meta/llama-3.1-8b-instruct',sambanova:'Meta-Llama-3.3-70B-Instruct'};
function read(name){try{return fs.readFileSync(path.join(ROOT,name),'utf8').trim()}catch(error){if(error.code!=='ENOENT')console.warn('[AI CONFIG READ FAILED]',name,error.code);return ''}}
function routerConfig(cfg={}){
 const u=new URL(cfg.baseUrl||'http://127.0.0.1:3001/v1');
 if(!['http:','https:'].includes(u.protocol)||!['localhost','127.0.0.1','[::1]'].includes(u.hostname)||u.username||u.password||u.search||u.hash)throw Error('FreeLLMAPI URL must be local loopback');
 if(!['','/','/v1','/v1/'].includes(u.pathname))throw Error('FreeLLMAPI URL must end in /v1');
 return {baseUrl:u.origin+'/v1',model:String(cfg.model||'auto:fast')};
}
function savedRouter(){let cfg={};try{cfg=JSON.parse(read('freellmapi-config.local')||'{}')}catch{}return {...cfg,...(process.env.FREELLMAPI_BASE_URL?{baseUrl:process.env.FREELLMAPI_BASE_URL}:{}),...(process.env.FREELLMAPI_MODEL?{model:process.env.FREELLMAPI_MODEL}:{})};}
function settings(){return {selected:read('ai-provider.local')||'auto',keys:Object.fromEntries(IDS.map(p=>[p,read(p+'-key.local')||String(process.env[p.toUpperCase()+'_API_KEY']||'').trim()])),freellmapi:savedRouter(),accountId:process.env.CLOUDFLARE_ACCOUNT_ID||read('cloudflare-account.local')}}
function parseJson(text){const clean=String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');let value;try{value=JSON.parse(clean)}catch{throw Error('AI JSON reply invalid')}if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Expected JSON object');return value;}
function imageParts(parts){return (parts||[]).filter(p=>p.inlineData||p.inline_data);}
function createGateway({fetchImpl=global.fetch,settingsProvider=settings,now=Date.now,log=console}={}){
 const states=new Map(),lastSuccess=new Map(),inflightByProvider=new Map();let reportedSignature='';
 async function runTask({task='format',hasImages=false,legacyGeminiKey='',operation}){
  const cfg=settingsProvider(),selected=cfg.selected;
  const baseOrder=hasImages?['gemini']:(selected==='rules'&&task==='format'?[]:IDS.includes(selected)?[selected]:IDS);
  const signature=crypto.createHash('sha256').update(JSON.stringify([selected,cfg.keys,cfg.accountId,cfg.freellmapi,legacyGeminiKey])).digest('hex');
  if(signature!==reportedSignature){reportedSignature=signature;log.log('[AI CONFIG] selected='+selected+' configured='+IDS.filter(p=>String(cfg.keys?.[p]||'').trim()).join(',')+' (live settings)');}
  const isAvailable=(prov)=>{
   if(hasImages&&!['gemini','openrouter','freellmapi'].includes(prov))return false;
   const k=String((prov==='gemini'&&legacyGeminiKey?legacyGeminiKey:cfg.keys?.[prov])||'').trim();
   if(!k)return false;
   const fp=crypto.createHash('sha256').update(k+(prov==='freellmapi'?JSON.stringify(cfg.freellmapi||{}):'')).digest('hex');
   const st=states.get(prov);
   if(st?.fingerprint===fp&&now()<st.until)return false;
   if(prov==='cloudflare'&&!/^[a-f0-9]{32}$/i.test(cfg.accountId||''))return false;
   return true;
  };
  const avail=baseOrder.filter(isAvailable);
  const idle=avail.filter(prov=>(inflightByProvider.get(prov)||0)===0);
  const busy=avail.filter(prov=>(inflightByProvider.get(prov)||0)>0);
  const order=idle.length?[...idle,...busy]:baseOrder;
  const healthy=lastSuccess.get(task);
  if(healthy&&healthy.signature===signature&&now()<healthy.until&&order.includes(healthy.provider)&&(inflightByProvider.get(healthy.provider)||0)===0){order.splice(order.indexOf(healthy.provider),1);order.unshift(healthy.provider);}
  const failures=[];
  for(const provider of order){
   if(hasImages&&!['gemini','openrouter','freellmapi'].includes(provider)){failures.push(provider+': configured model text-only; skipped image task');continue;}
   const key=String((provider==='gemini'&&legacyGeminiKey?legacyGeminiKey:cfg.keys?.[provider])||'').trim();
   if(!key){failures.push(provider+': key নেই');continue;}
   const fingerprint=crypto.createHash('sha256').update(key+(provider==='freellmapi'?JSON.stringify(cfg.freellmapi||{}):'')).digest('hex');let state=states.get(provider);
   if(state?.fingerprint!==fingerprint)state={fingerprint,until:0};
   states.set(provider,state);
   if(now()<state.until){failures.push(provider+': temporary cooldown');continue;}
   if(provider==='cloudflare'&&!/^[a-f0-9]{32}$/i.test(cfg.accountId||'')){failures.push('cloudflare: Account ID নেই/ভুল');continue;}
   const curInflight=inflightByProvider.get(provider)||0;
   if(curInflight>0&&idle.length>0){log.log('[AI GATEWAY] task='+task+' skip busy provider='+provider+' (inflight='+curInflight+') for idle provider');continue;}
   inflightByProvider.set(provider,curInflight+1);
   const started=now();log.log('[AI GATEWAY] task='+task+' provider='+provider+' START');
   try{
    const router=provider==='freellmapi'?routerConfig(cfg.freellmapi):{};
    const value=await operation(provider,key,{model:MODELS[provider],accountId:cfg.accountId,timeoutMs:provider==='gemini'?(task==='make-captcha'?20000:150000):provider==='freellmapi'?90000:60000,...router});
    if(!value||typeof value!=='object')throw Error('Empty/invalid AI result');
    state.until=0;lastSuccess.set(task,{provider,signature,until:now()+300000});log.log('[AI GATEWAY] task='+task+' provider='+provider+' OK ms='+(now()-started));
    return {value,provider,failures};
   }catch(error){
    state.until=now()+([401,403].includes(error.status)?600000:60000);
    const reason=error.status?('HTTP '+error.status+' '+String(error.message||'').replace(key,'[hidden]').slice(0,600)):(error.name==='TimeoutError'||error.name==='AbortError')?'network/response timeout':String(error.message||'AI failed').replace(/(?:AIza|gsk_|sk-or-v1-)[A-Za-z0-9_-]+/g,'[hidden]').slice(0,500);
    failures.push(provider+': '+reason);log.warn('[AI GATEWAY] task='+task+' provider='+provider+' FAIL ms='+(now()-started)+' '+reason);
   }finally{
    const rem=Math.max(0,(inflightByProvider.get(provider)||1)-1);
    if(rem===0)inflightByProvider.delete(provider);else inflightByProvider.set(provider,rem);
   }
  }
  const error=Error('সব configured AI ব্যর্থ/অনুপলব্ধ: '+failures.join(' | '));error.attempts=failures;throw error;
 }
 async function generateJson({task='json',prompt,parts=[],legacyGeminiKey=''}){
  const images=imageParts(parts);
  if(images.length) ocrUsage.recordImageJob(task,images.length);
  try {
  const result=await runTask({task,hasImages:images.length>0,legacyGeminiKey,operation:async(provider,key,cfg)=>{
   let url,body,headers={'Content-Type':'application/json'};
   if(provider==='gemini'){
    // Gemini 2.5 Flash was retired. Ignore stale GEMINI_OCR_MODEL overrides
    // that point to retired model IDs and use currently supported OCR-capable models.
    const configuredGeminiModel = String(process.env.GEMINI_OCR_MODEL || '').trim();
    const geminiModels = Array.from(new Set([
     configuredGeminiModel,
     cfg.model,
     'gemini-3.5-flash-lite',
     'gemini-3.1-flash-lite',
     'gemini-2.5-flash-lite'
    ].filter(Boolean))).filter(m => !/^gemini-2\.5-flash$/i.test(m));
    const gemTimeout = task === 'make-captcha' ? 20000 : Math.min(Number(cfg.timeoutMs || 150000), 45000);
    let lastGeminiErr = null;
    for (const mName of geminiModels) {
     url = 'https://generativelanguage.googleapis.com/v1beta/models/' + mName + ':generateContent';
     headers['x-goog-api-key'] = key;
     body = { contents: [{ parts: [{ text: String(prompt || '') }, ...parts] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } };
     let resp = null;
     for (let attempt = 0; attempt < 2; attempt++) {
      try {
       resp = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(gemTimeout), redirect: 'follow' });
       if (resp.status !== 503 || attempt === 1) break;
       log.warn('[AI GATEWAY] Gemini temporary 503 on ' + mName + '; retry ' + (attempt + 1) + '/1');
       await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
      } catch (fetchErr) {
       lastGeminiErr = fetchErr;
       resp = null;
       log.warn('[AI GATEWAY] Gemini attempt ' + (attempt + 1) + ' failed on ' + mName + ': ' + (fetchErr?.name || fetchErr?.message || fetchErr));
       if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 700));
      }
     }
     if (!resp) continue;
     if (!resp.ok) {
      if(images.length) ocrUsage.recordAiAttempt({task,model:mName,outcome:'failed'});
      let detail = '';
      try {
       const raw = String(await resp.text()).slice(0, 5000);
       let parsed;
       try { parsed = JSON.parse(raw); } catch {}
       detail = String(parsed?.error?.message || parsed?.error || raw).replaceAll(key, '[hidden]').replace(/(?:AIza|gsk_|sk-or-v1-)[A-Za-z0-9_-]+/g, '[hidden]').replace(/Bearer\s+[^\s<>]+/gi, 'Bearer [hidden]').replace(/<[^>]*>/g, ' ').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 350);
      } catch {}
      const e = Error((detail || 'Provider HTTP error') + ' [model=' + mName + ']');
      e.status = resp.status;
      lastGeminiErr = e;
      if ([404, 429, 500, 502, 503, 504].includes(resp.status) && mName !== geminiModels[geminiModels.length - 1]) {
       log.warn('[AI GATEWAY] Gemini model ' + mName + ' returned ' + resp.status + '; trying next model');
       continue;
      }
      throw e;
     }
     const json = await resp.json();
     const text = (json.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
     try { const parsed=parseJson(text); if(images.length) ocrUsage.recordAiAttempt({task,model:mName,outcome:'success'}); return parsed; }
     catch(parseErr) { if(images.length) ocrUsage.recordAiAttempt({task,model:mName,outcome:'failed'}); throw parseErr; }
    }
    throw (lastGeminiErr || Error('Gemini network/response timeout'));
   }else if(provider==='groq'){
    const groqModels = Array.from(new Set([
     String(process.env.GROQ_MODEL || '').trim(),
     cfg.model,
     'openai/gpt-oss-20b',
     'openai/gpt-oss-120b',
     'qwen/qwen3.8-27b'
    ].filter(Boolean)));
    url='https://api.groq.com/openai/v1/chat/completions';
    headers.Authorization='Bearer '+key;
    const text=String(prompt||'')+'\nReturn one JSON object only. Copy source information exactly; never invent values. Unclear fields must be empty.';
    const content=images.length?[{type:'text',text},...images.map(p=>{const i=p.inlineData||p.inline_data;return {type:'image_url',image_url:{url:'data:'+(i.mimeType||i.mime_type||'image/jpeg')+';base64,'+i.data}}})]:text;
    let lastGroqErr = null;
    for (const gm of groqModels) {
     body={model:gm,messages:[{role:'user',content}],temperature:0,response_format:{type:'json_object'}};
     let resp;
     try {
      resp=await fetchImpl(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(cfg.timeoutMs),redirect:'follow'});
     } catch (err) {
      lastGroqErr = err;
      log.warn('[AI GATEWAY] Groq attempt failed on ' + gm + ': ' + (err?.name || err?.message || err));
      continue;
     }
     if(!resp.ok){
      let detail='';
      try{const raw=String(await resp.text()).slice(0,8192);let parsed;try{parsed=JSON.parse(raw)}catch{}
       detail=String(parsed?.error?.message||parsed?.error||raw).replaceAll(key,'[hidden]').replace(/(?:gsk_|sk-or-v1-|AIza)[A-Za-z0-9_-]+/gi,'[hidden]').replace(/Bearer\s+[^\s<>]+/gi,'Bearer [hidden]').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/[\x00-\x1f\x7f<>]/g,' ').trim().slice(0,350);
      }catch{}
      const hint={401:'Key গ্রহণ হয়নি',403:'Access blocked: account/IP/VPN/proxy যাচাই করুন',404:'Endpoint/model পাওয়া যায়নি',429:'Rate/quota limit; পরে চেষ্টা করুন',503:'Provider সাময়িক ব্যস্ত'}[resp.status]||'Provider response সমস্যা';
      const requestId=String(resp.headers?.get?.('x-request-id')||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,100);
      detail=hint+(detail?' | '+detail:'')+(requestId?' | request ID: '+requestId:'')+' [model='+gm+']';
      const e=Error(detail||'Provider HTTP error');e.status=resp.status;lastGroqErr=e;
      if([404,429,500,502,503,504].includes(resp.status) && gm!==groqModels[groqModels.length-1]){
       log.warn('[AI GATEWAY] Groq model ' + gm + ' returned ' + resp.status + '; trying next model');
       continue;
      }
      throw e;
     }
     const json=await resp.json();
     const textOut=json.choices?.[0]?.message?.content;
     return parseJson(textOut);
    }
    throw (lastGroqErr || Error('Groq network/response timeout'));
   }else{
    url=provider==='freellmapi'?cfg.baseUrl+'/chat/completions':provider==='groq'?'https://api.groq.com/openai/v1/chat/completions':provider==='openrouter'?'https://openrouter.ai/api/v1/chat/completions':provider==='mistral'?'https://api.mistral.ai/v1/chat/completions':provider==='sambanova'?'https://api.sambanova.ai/v1/chat/completions':'https://api.cloudflare.com/client/v4/accounts/'+cfg.accountId+'/ai/v1/chat/completions';
    headers.Authorization='Bearer '+key;
    const text=String(prompt||'')+'\nReturn one JSON object only. Copy source information exactly; never invent values. Unclear fields must be empty.';
    const content=images.length?[{type:'text',text},...images.map(p=>{const i=p.inlineData||p.inline_data;return {type:'image_url',image_url:{url:'data:'+(i.mimeType||i.mime_type||'image/jpeg')+';base64,'+i.data}}})]:text;
    body={model:cfg.model,messages:[{role:'user',content}],temperature:0};
    if(!['cloudflare','sambanova'].includes(provider))body.response_format={type:'json_object'};
    const response=await fetchImpl(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(cfg.timeoutMs),redirect:provider==='freellmapi'?'error':'follow'});
    if(!response.ok){
     let detail='';
     if(provider==='groq'){
      try{const raw=String(await response.text()).slice(0,8192);let parsed;try{parsed=JSON.parse(raw)}catch{}
       detail=String(parsed?.error?.message||parsed?.error||raw).replaceAll(key,'[hidden]').replace(/(?:gsk_|sk-or-v1-|AIza)[A-Za-z0-9_-]+/gi,'[hidden]').replace(/Bearer\s+[^\s<>]+/gi,'Bearer [hidden]').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/[\x00-\x1f\x7f<>]/g,' ').trim().slice(0,350);
      }catch{}
      const hint={401:'Key গ্রহণ হয়নি',403:'Access blocked: account/IP/VPN/proxy যাচাই করুন',404:'Endpoint/model পাওয়া যায়নি',429:'Rate/quota limit; পরে চেষ্টা করুন',503:'Provider সাময়িক ব্যস্ত'}[response.status]||'Provider response সমস্যা';
      const requestId=String(response.headers?.get?.('x-request-id')||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,100);
      detail=hint+(detail?' | '+detail:'')+(requestId?' | request ID: '+requestId:'');
     }else{try{const raw=String(await response.text()).slice(0,5000);let parsed;try{parsed=JSON.parse(raw)}catch{};detail=String(parsed?.error?.message||parsed?.error||raw).replaceAll(key,'[hidden]').replace(/(?:AIza|gsk_|sk-or-v1-)[A-Za-z0-9_-]+/g,'[hidden]').replace(/Bearer\s+[^\s<>]+/gi,'Bearer [hidden]').replace(/<[^>]*>/g,' ').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,350);}catch{}}
     const e=Error(detail||'Provider HTTP error');e.status=response.status;throw e;
    }
    const json=await response.json();
    const textOut=json.choices?.[0]?.message?.content;
    return parseJson(textOut);
   }
  }});
  if(images.length) ocrUsage.recordAiJobResult(task,'success');
  return result;
  } catch(error) { if(images.length) ocrUsage.recordAiJobResult(task,'failed'); throw error; }
 }
 return {runTask,generateJson};
}
function configuredProviders(){const cfg=settings();return IDS.filter(p=>String(cfg.keys[p]||'').trim());}
module.exports={...createGateway(),createGateway,configuredProviders,IDS,MODELS,routerConfig};



