'use strict';

const DEFAULT_GEMINI_MODEL = process.env.OFFICE_AI_GEMINI_MODEL || 'gemini-3.5-flash-lite';
const DEFAULT_XAI_MODEL = process.env.OFFICE_AI_XAI_MODEL || 'grok-4.3';

function cfg(config, key, fallback='') {
  const v = config && config[key] !== undefined ? config[key] : undefined;
  return String(v ?? process.env[key] ?? fallback).trim();
}
function provider(config){ return (cfg(config,'OFFICE_AI_PROVIDER','xai')||'xai').toLowerCase(); }
function asciiKey(raw,label){
  const key=String(raw||'').trim();
  if(!key) return '';
  if(!/^[!-~]+$/.test(key) || key.length>300) throw new Error(`${label} API key invalid; শুধু API key paste করুন।`);
  return key;
}
function activeKey(config){
  return provider(config)==='xai'
    ? asciiKey(cfg(config,'OFFICE_AI_XAI_API_KEY'),'xAI')
    : asciiKey(cfg(config,'OFFICE_AI_GEMINI_API_KEY'),'Gemini');
}
function enabled(config){if(config?.OFFICE_AI_ENABLED===false)return false;try{return !!activeKey(config)||!!cfg(config,'OFFICE_AI_GEMINI_API_KEY')||require('./ai_provider_gateway').configuredProviders().length>0}catch(_){return true}}
function activeModel(config){
  if(provider(config)==='xai') return cfg(config,'OFFICE_AI_XAI_MODEL',DEFAULT_XAI_MODEL)||DEFAULT_XAI_MODEL;
  const m=cfg(config,'OFFICE_AI_GEMINI_MODEL',DEFAULT_GEMINI_MODEL)||DEFAULT_GEMINI_MODEL;
  return /^gemini-2\.5-flash$/i.test(m)?DEFAULT_GEMINI_MODEL:m;
}
function stripFence(s){ return String(s||'').replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim(); }
function parseJsonText(text,label){
  try{return JSON.parse(stripFence(text));}
  catch(_){throw new Error(`${label} JSON parse failed: ${String(text||'').slice(0,300)}`);}
}
async function aiRequest(config,prompt,inlineData=null){
  if(!enabled(config)) return null;
  // Image/PDF OCR always uses the Gemini model chain first; CPU PaddleOCR is the caller's fallback.
  if(inlineData?.data){
    const mime=String(inlineData.mimetype||'image/jpeg').trim()||'image/jpeg';
    const isPdf=/pdf/i.test(mime);
    const result=await require('./ai_provider_gateway').generateJson({
      task:isPdf?'office-pdf-ocr':'office-image-ocr',
      prompt:String(prompt||''),
      parts:[{inlineData:{mimeType:mime,data:String(inlineData.data)}}],
      legacyGeminiKey:asciiKey(cfg(config,'OFFICE_AI_GEMINI_API_KEY'),'Gemini')
    });
    return result.value;
  }
  if(provider(config)!=='xai'||!activeKey(config)){
    const mime=String(inlineData?.mimetype||'image/jpeg').trim()||'image/jpeg';
    const result=await require('./ai_provider_gateway').generateJson({
      task:'office-ai',
      prompt:String(prompt||''),
      parts:inlineData?.data?[{inlineData:{mimeType:mime,data:String(inlineData.data)}}]:[],
      legacyGeminiKey:asciiKey(cfg(config,'OFFICE_AI_GEMINI_API_KEY'),'Gemini')
    });
    return result.value;
  }
  const p=provider(config), model=activeModel(config), timeoutMs=Number(config?.OFFICE_AI_TIMEOUT_MS||25000);
  const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    let url,headers,body,label;
    if(p==='xai'){
      label='Grok'; url='https://api.x.ai/v1/chat/completions';
      headers={'content-type':'application/json','authorization':`Bearer ${activeKey(config)}`};
      let content=String(prompt||'');
      if(inlineData?.data) content=[{type:'text',text:String(prompt||'')},{type:'image_url',image_url:{url:`data:${inlineData.mimetype||'image/jpeg'};base64,${String(inlineData.data)}`}}];
      body={model,messages:[{role:'user',content}],temperature:0};
    }else{
      label='Gemini'; url='https://generativelanguage.googleapis.com/v1beta/interactions';
      headers={'content-type':'application/json','x-goog-api-key':activeKey(config)};
      let input=String(prompt||'');
      if(inlineData?.data) input=[{type:'text',text:String(prompt||'')},{type:'image',data:String(inlineData.data),mime_type:inlineData.mimetype||'image/jpeg'}];
      body={model,input,store:false};
    }
    let res;
    try{res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:controller.signal});}
    catch(err){const c=err?.cause; const d=[err?.name,err?.message,c?.code,c?.message].filter(Boolean).join(' | '); if(err?.name==='AbortError')throw new Error(`${label} network timeout after ${timeoutMs}ms`); throw new Error(`${label} network fetch failed${d?`: ${d}`:''}`);}
    const raw=await res.text(); if(!res.ok) throw new Error(`${label} HTTP ${res.status}: ${raw.slice(0,500)}`);
    let data; try{data=raw?JSON.parse(raw):{}}catch(_){throw new Error(`${label} invalid JSON response: ${raw.slice(0,300)}`)}
    let text='';
    if(p==='xai') text=data?.choices?.[0]?.message?.content||'';
    else { if(typeof data?.output_text==='string')text=data.output_text; if(!text&&Array.isArray(data?.steps))for(const st of data.steps||[])for(const part of st?.content||[])if(part?.type==='text')text+=part.text||''; }
    if(!text) throw new Error(`${label} response-এ text output পাওয়া যায়নি`);
    return parseJsonText(text,label);
  } finally {clearTimeout(timer);}
}
function officeCatalog(offices){
  return (offices||[]).map(o=>({
    id:String(o.id||''), name:String(o.name||''), number:String(o.number||''),
    aliases:[...(o.aliases||[]),...(o.names||[])].filter(Boolean)
  })).filter(o=>o.id);
}

async function resolveOffice(config, text, offices){
  if(!enabled(config)) return null;
  const catalog=officeCatalog(offices);
  if(!catalog.length) return null;
  const out=await aiRequest(config, `You are an office-name classifier.
Choose ONLY one id from CONFIGURED_OFFICES. Never invent an office.
Customer spelling may be wrong, abbreviated, Bangla/English mixed, or omit punctuation.
North/উত্তর and South/দক্ষিণ are different offices: never merge them.
If the text is ambiguous, return officeId=null.
Return JSON only: {"officeId":string|null,"confidence":number,"reason":string}

CONFIGURED_OFFICES:
${JSON.stringify(catalog)}

CUSTOMER_TEXT:
${String(text||'')}`);
  const id=String(out?.officeId||'');
  if(!id || !catalog.some(o=>o.id===id)) return null;
  return {officeId:id,confidence:Number(out?.confidence||0),reason:String(out?.reason||'')};
}

async function classifyFormat(config, text){
  if(!enabled(config)) return {isFormat:false,reason:'office-ai-disabled'};
  const out=await aiRequest(config, `Classify whether the message is a complete birth-registration customer FORMAT.
A FORMAT MUST contain ALL of these supplied values:
1) applicant/person Bangla name
2) applicant/person English name
3) applicant date of birth
4) father Bangla name
5) father English name
6) mother Bangla name
7) mother English name
Address is NOT required for Format classification.
If any required value is absent, it is NOT a format. Never invent or guess characters.
Return JSON only:
{"isFormat":boolean,"dobRaw":string|null,"reason":string}

MESSAGE:
${String(text||'')}`);
  return {
    isFormat: out?.isFormat===true,
    dobRaw: typeof out?.dobRaw==='string'?out.dobRaw:null,
    reason:String(out?.reason||'')
  };
}

async function normalizeDob(config, text){
  if(!enabled(config)) return null;
  const out=await aiRequest(config, `Extract the person's date of birth from the supplied text and normalize it to DD/MM/YYYY.
Support Bengali digits, English/Bengali month names, YYYY-MM-DD, DD-MM-YYYY, DD.MM.YYYY and DD/MM/YYYY.
Never swap day/month by guessing. If ambiguous or no DOB, return null.
Return JSON only: {"dob":string|null}
TEXT:
${String(text||'')}`);
  const dob=String(out?.dob||'').trim();
  return /^\d{2}\/\d{2}\/\d{4}$/.test(dob)?dob:null;
}

async function extractOfficeImageIdentity(config, media){
  if(!enabled(config) || !media?.data) return null;
  const out=await aiRequest(config, `Read the registered person's identity from this Bangladesh birth-registration certificate image. Return JSON only: {"brn":"","dob":"DD/MM/YYYY","nameBn":"","nameEn":"","confidence":0}.\nDOB must be Date of Birth, never issue/registration/print date. Return the same registered person's Bangla and English names only, not father/mother names. Never invent or transliterate a missing script; unreadable fields stay empty. DOB is mandatory for ownership matching; BRN and names are optional supporting fields.`, media);
  const brn=String(out?.brn||'').replace(/[^0-9]/g,'');
  const dob=String(out?.dob||'').trim();
  const nameBn=String(out?.nameBn||'').trim();
  const nameEn=String(out?.nameEn||'').trim();
  const validDob=new RegExp('^(?:[0-9]{2}/[0-9]{2}/[0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})$').test(dob);
  if(!validDob) throw new Error('AI Date of Birth unreadable or invalid');
  const parts=dob.includes('/')?dob.split('/'):dob.split('-').reverse();
  const day=Number(parts[0]),month=Number(parts[1]),year=Number(parts[2]);
  const date=new Date(Date.UTC(year,month-1,day));
  if(!day||!month||!year||date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day) throw new Error('AI Date of Birth is not a real calendar date');
  if(brn.length===17 && dob.slice(-4)!==brn.slice(0,4)) throw new Error('AI BRN/DOB birth-year mismatch');
  return {brn:brn.length===17?brn:'',dob,nameBn,nameEn,confidence:Number(out?.confidence||0)};
}

async function extractOfficeImageDob(config, media){
  const identity=await extractOfficeImageIdentity(config,media);
  return identity?{dob:identity.dob,confidence:identity.confidence}:null;
}

module.exports={enabled,resolveOffice,classifyFormat,normalizeDob,extractOfficeImageDob,extractOfficeImageIdentity};
