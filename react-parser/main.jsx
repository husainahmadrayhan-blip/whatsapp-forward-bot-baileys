import React,{useEffect,useMemo,useRef,useState} from 'react';
import{createRoot}from'react-dom/client';
import './style.css';
import StandaloneWebApply from './DirectApply.jsx';
import officePresets from './office-presets.json';
import {assignOffice,normalizeOfficeRecord} from './office-logic.js';

const VERSION='v153-office-three-address-json-fix-20261104';
const GROUPS=[
 ['person','আবেদনকারী',[['firstNameBn','বাংলা প্রথম নাম'],['lastNameBn','বাংলা শেষ নাম'],['firstNameEn','English first name'],['lastNameEn','English last name'],['birthDate','জন্মতারিখ'],['childOrder','সন্তান ক্রম'],['gender','লিঙ্গ']]],
 ['father','পিতা',[['nameBn','বাংলা নাম'],['nameEn','English name'],['birthDate','জন্মতারিখ'],['nid','NID'],['brn','BRN'],['nationality','জাতীয়তা']]],
 ['mother','মাতা',[['nameBn','বাংলা নাম'],['nameEn','English name'],['birthDate','জন্মতারিখ'],['nid','NID'],['brn','BRN'],['nationality','জাতীয়তা']]],
];
const ADDRESSES=[['birthPlace','জন্মস্থান'],['permanentAddress','স্থায়ী ঠিকানা'],['presentAddress','বর্তমান ঠিকানা']];
const ADDRESS_FIELDS=[['country','দেশ'],['division','বিভাগ'],['district','জেলা'],['upazila','উপজেলা'],['union','ইউনিয়ন/এলাকা'],['area','অঞ্চল'],['ward','ওয়ার্ড'],['postOfficeBn','ডাকঘর বাংলা'],['postOfficeEn','Post office English'],['postCode','পোস্ট কোড'],['villageBn','গ্রাম বাংলা'],['villageEn','Village English'],['houseRoadBn','বাসা/বাড়ি বাংলা'],['houseRoadEn','House/Holding English']];
const get=(obj,path)=>path.split('.').reduce((v,k)=>v?.[k],obj)??'';
const EMPTY='মূল লেখায় নেই';
const AI_PROVIDER_NAMES={gemini:'Gemini',groq:'Groq',openrouter:'OpenRouter',mistral:'Mistral',cloudflare:'Cloudflare',sambanova:'SambaNova',freellmapi:'FreeLLMAPI','playwright-gemini':'Playwright → Gemini Web'};
const ALL_AI_PROVIDERS=Object.keys(AI_PROVIDER_NAMES);
const normalizeBnName=value=>String(value??'').replace(/([\u0980-\u09ff])[ \t]*[:：]/g,'$1ঃ');
const cleanEnglish=value=>String(value??'').normalize('NFKD').replace(/[’‘]/g,"'").replace(/[–—−]/g,'-').replace(/[^\x20-\x7E]/g,'').trim();
const ADDRESS_EN_CLEAN_FIELDS=new Set(['postOfficeEn','villageEn','houseRoadEn']);
function cleanEnglishFields(value){
 // Only Holding/House-Road, Post Office and Village English address fields are script-cleaned.
 // Name fields are deliberately untouched so Gemini/source text and intentional Unicode
 // suffixes such as U+00AD survive React edit/approve/JSON serialization.
 if(Array.isArray(value))return value.map(cleanEnglishFields);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,ADDRESS_EN_CLEAN_FIELDS.has(key)&&typeof item==='string'?cleanEnglish(item):cleanEnglishFields(item)]));
 return value;
}
function normalizeNameFields(value){
 const next=cleanEnglishFields(structuredClone(value));
 for(const key of ['firstNameBn','lastNameBn'])if(typeof next.person?.[key]==='string')next.person[key]=normalizeBnName(next.person[key]);
 for(const role of ['father','mother'])if(typeof next[role]?.nameBn==='string')next[role].nameBn=normalizeBnName(next[role].nameBn);
 return next;
}
const OFFICE_STORE='bdris-react-office-addresses-v1';
const OFFICE_KEYS=['country','division','district','upazila','union','ward','area','postOfficeBn','postOfficeEn','postCode','villageBn','villageEn','houseRoadBn','houseRoadEn'];
function storedOffices(){try{const value=JSON.parse(localStorage.getItem(OFFICE_STORE)||'[]');return Array.isArray(value)?value.filter(x=>x&&typeof x.id==='string'&&typeof x.name==='string'&&(x.address||x.permanentAddress||x.birthPlace)).map(normalizeOfficeRecord):[]}catch{return []}}

function App(){
 const reviewToken=new URLSearchParams(location.search).get('review');const[reviewStatus,setReviewStatus]=useState('');const[reviewProviders,setReviewProviders]=useState([]);
 const[freellmapiKey,setFreellmapiKey]=useState(()=>localStorage.getItem('bdris-freellmapi-key')||'');const[freellmapiUrl,setFreellmapiUrl]=useState('http://127.0.0.1:3001/v1');const[freellmapiModel,setFreellmapiModel]=useState('auto:fast');
 const[sambanovaKey,setSambanovaKey]=useState(()=>localStorage.getItem('bdris-sambanova-key')||'');const[mistralKey,setMistralKey]=useState(()=>localStorage.getItem('bdris-mistral-key')||'');const[cloudflareKey,setCloudflareKey]=useState(()=>localStorage.getItem('bdris-cloudflare-key')||'');const[cloudflareAccount,setCloudflareAccount]=useState(()=>localStorage.getItem('bdris-cloudflare-account')||'');const[openrouterKey,setOpenrouterKey]=useState(()=>localStorage.getItem('bdris-openrouter-key')||'');const[raw,setRaw]=useState('');const[aiProvider,setAiProvider]=useState(()=>localStorage.getItem('bdris-ai-provider')||'auto');const[groqKey,setGroqKey]=useState(()=>localStorage.getItem('bdris-groq-key')||'');const[geminiKey,setGeminiKey]=useState(()=>localStorage.getItem('bdris-gemini-key')||'');
 const[enabledProviders,setEnabledProviders]=useState(ALL_AI_PROVIDERS);const[enabledLoaded,setEnabledLoaded]=useState(false);const[tree,setTree]=useState(null);const[districts,setDistricts]=useState([]);const[selectedCandidate,setSelectedCandidate]=useState(null);const[server,setServer]=useState('সার্ভার পরীক্ষা হচ্ছে…');const[loading,setLoading]=useState(false);const[status,setStatus]=useState('');const[aiUsage,setAiUsage]=useState(null);const[aiUsageError,setAiUsageError]=useState('');
 const[result,setResult]=useState(null);const[data,setData]=useState(null);const[edited,setEdited]=useState([]);const[approved,setApproved]=useState(false);const[error,setError]=useState('');
 const[customOffices,setCustomOffices]=useState(storedOffices);const[officeNameOverrides,setOfficeNameOverrides]=useState({});const[officeSources,setOfficeSources]=useState({});const[activeOffice,setActiveOffice]=useState('');const birthBeforeOffice=useRef(null);
 const[officeForm,setOfficeForm]=useState(false);const[officeName,setOfficeName]=useState('');const[officeJSON,setOfficeJSON]=useState('');const[officeError,setOfficeError]=useState('');const[editingOfficeId,setEditingOfficeId]=useState('');const[geoCatalog,setGeoCatalog]=useState([]);
 const offices=[...officePresets.map(item=>({...item,name:officeNameOverrides[item.id]||item.name})),...customOffices.map(item=>({...item,name:officeNameOverrides[item.id]||item.name}))];
 function applyOffices(chosen,mode){
  if(!data)return setOfficeError('আগে লেখা Parse করুন');
  const office=offices.find(item=>item.id===chosen.permanentAddress);
  if(!office)return setOfficeError('নির্বাচিত অফিস পাওয়া যায়নি');
  try{
   if(mode==='all'&&!selectedCandidate?.startsWith('office:'))birthBeforeOffice.current={address:structuredClone(data.birthPlace||{}),selected:selectedCandidate,tree};
   const restore=mode==='permanentPresent'&&selectedCandidate?.startsWith('office:')?birthBeforeOffice.current:null;
   const next=assignOffice(data,office,mode,restore?.address);
   const origin=role=>Object.fromEntries(Object.keys(next[role]||{}).map(key=>[key,{source:'office'}]));
   setData(next);
   setEdited(prev=>prev.filter(path=>!['permanentAddress','presentAddress',...(mode==='all'?['birthPlace']:[])].some(role=>path.startsWith(role+'.'))));
   setOfficeSources(prev=>({...prev,permanentAddress:origin('permanentAddress'),presentAddress:origin('presentAddress'),...(mode==='all'?{birthPlace:origin('birthPlace')}:restore?{birthPlace:null}:{})}));
   if(mode==='all'){setSelectedCandidate('office:'+office.id);setTree(null)}
   else if(restore){setSelectedCandidate(restore.selected||null);setTree(restore.tree||null)}
   setActiveOffice(office.id+':'+mode);setApproved(false);setOfficeError('');
   setStatus(mode==='all'?'অফিস ঠিকানা ৩টি ঘরেই বসেছে':'অফিস ঠিকানা স্থায়ী ও বর্তমান ঘরে বসেছে; জন্মস্থান অপরিবর্তিত');
  }catch(e){setOfficeError(e.message)}
 }
 async function saveOffice(){
  try{
   const name=officeName.trim();if(!name)throw Error('অফিসের নাম লিখুন');
   const parsed=JSON.parse(officeJSON);
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('ঠিকানা JSON object হতে হবে');
   const toAddress=(value,label)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error(label+'-এর address object পাওয়া যায়নি');
    const address=Object.fromEntries(OFFICE_KEYS.filter(key=>typeof value[key]==='string'||typeof value[key]==='number').map(key=>[key,String(value[key])]));
    if(!address.district?.trim())throw Error(label+' ঠিকানায় district দিতে হবে');
    return address;
   };
   // A single flat address remains supported and is copied to all roles.
   // If the JSON supplies three role objects, preserve each one independently.
   const flat=parsed.address||(!parsed.birthPlace&&!parsed.permanentAddress&&!parsed.presentAddress?parsed:null);
   const fallback=flat||parsed.permanentAddress||parsed.birthPlace||parsed.presentAddress;
   const birthPlace=toAddress(parsed.birthPlace||fallback,'জন্মস্থান');
   const permanentAddress=toAddress(parsed.permanentAddress||fallback,'স্থায়ী');
   const presentAddress=toAddress(parsed.presentAddress||fallback,'বর্তমান');
   const id=editingOfficeId||('custom-'+Date.now()+'-'+Math.random().toString(36).slice(2));
   const office={id,name,address:permanentAddress,birthPlace,permanentAddress,presentAddress};
   // Bot registry sync must succeed before showing the office as saved. Otherwise
   // the UI would list it while WhatsApp /আবেদন <office name> could not resolve it.
   const response=await fetch('/api/offices/custom',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({office})});
   const saved=await response.json().catch(()=>({}));
   if(!response.ok||!saved.ok)throw Error(saved.error||'Bot office registry-তে সংরক্ষণ হয়নি');
   const next=[...customOffices.filter(x=>x.id!==id&&x.name.trim().toLocaleLowerCase()!==name.toLocaleLowerCase()),office];
   localStorage.setItem(OFFICE_STORE,JSON.stringify(next));setCustomOffices(next);
   setOfficeName('');setOfficeJSON('');setOfficeForm(false);setOfficeError('');setEditingOfficeId('');
   setStatus(name+' অফিসের জন্মস্থান, স্থায়ী ও বর্তমান ঠিকানা আলাদাভাবে Bot Registry ও React-এ স্থায়ীভাবে সংরক্ষিত হয়েছে');
  }catch(e){setOfficeError(e instanceof SyntaxError?'সঠিক JSON লিখুন':e.message)}
 }
 async function renameOffice(office){const nextName=window.prompt('নতুন অফিসের নাম লিখুন',office.name);if(nextName===null)return;const name=nextName.trim();if(!name||name.length>100){setOfficeError('অফিসের নাম ১-১০০ অক্ষরের হতে হবে');return}try{const r=await fetch('/api/offices/names',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({officeId:office.id,name})});const j=await r.json();if(!r.ok)throw Error(j.error||'নাম সংরক্ষণ হয়নি');setOfficeNameOverrides(j.names||{});setStatus('অফিসের নাম পরিবর্তন হয়েছে; মূল ঠিকানা অপরিবর্তিত আছে')}catch(e){setOfficeError('অফিসের নাম Bot-এ সংরক্ষণ হয়নি: '+e.message)}}
 function startOfficeFromBirthplace(){const address=data?.birthPlace;if(!address?.district){setOfficeError('আগে জন্মস্থানের জেলা নির্বাচন/Parse করুন');return}setEditingOfficeId('');setOfficeJSON(JSON.stringify({birthPlace:address},null,2));setOfficeName('');setOfficeForm(true);setOfficeError('');setStatus('জন্মস্থানের Parsed ঠিকানা অফিস ফর্মে বসানো হয়েছে; নাম লিখে সংরক্ষণ করুন')}
 function startEditOffice(office){setEditingOfficeId(office.id);setOfficeName(office.name);setOfficeJSON(JSON.stringify({birthPlace:office.birthPlace||office.address,permanentAddress:office.permanentAddress||office.address,presentAddress:office.presentAddress||office.address},null,2));setOfficeForm(true);setOfficeError('');setStatus(office.name+' অফিসের তিন ঠিকানা সম্পাদনার জন্য লোড হয়েছে')}
 function updateAddressGeo(role,field,value){const district=geoCatalog.find(x=>String(x.id)===String(value));const current=get(data,role)||{};let patch={};if(field==='district'){if(!district)return;const up=district.upazilas[0];const un=up?.unions?.[0];patch={division:district.division,district:district.name,upazila:up?.name||'',union:un?.name||'',ward:un?.wards?.[0]?.number||''};}else{const d=geoCatalog.find(x=>x.name===current.district);const up=(d?.upazilas||[]).find(x=>x.name===(field==='upazila'?value:current.upazila));if(field==='upazila'){const un=up?.unions?.[0];patch={upazila:value,union:un?.name||'',ward:un?.wards?.[0]?.number||''};}else if(field==='union'){const un=(up?.unions||[]).find(x=>x.name===value);patch={union:value,ward:un?.wards?.[0]?.number||''};}else if(field==='ward')patch={ward:value};}
 setData(prev=>{const next=structuredClone(prev);next[role]={...(next[role]||{}),...patch};return next});setEdited(prev=>[...new Set([...prev,...Object.keys(patch).map(k=>role+'.'+k)])]);setApproved(false);setOfficeSources(prev=>({...prev,[role]:null}));}
 function geoOptions(role){const address=data?.[role]||{};const district=geoCatalog.find(x=>x.name===address.district);const up=(district?.upazilas||[]).find(x=>x.name===address.upazila);const un=(up?.unions||[]).find(x=>x.name===address.union);return {district,upazilas:district?.upazilas||[],unions:up?.unions||[],wards:un?.wards||[]};}
 async function deleteOffice(id){const office=customOffices.find(item=>item.id===id);try{const r=await fetch('/api/offices/custom/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({officeId:id})});const j=await r.json().catch(()=>({}));if(!r.ok||!j.ok)throw Error(j.error||'Bot office registry থেকে মুছতে পারেনি');const next=customOffices.filter(item=>item.id!==id);localStorage.setItem(OFFICE_STORE,JSON.stringify(next));setCustomOffices(next);if(activeOffice.startsWith(id+':'))setActiveOffice('');setStatus((office?.name||'অফিস')+' React ও Bot দুই জায়গা থেকেই মুছে গেছে')}catch(e){setOfficeError('অফিস মুছতে ব্যর্থ: '+e.message)}}
 async function check(){try{const r=await fetch('/api/version',{cache:'no-store'});const j=await r.json();if(j.version!==VERSION)throw Error(`অন্য সার্ভার চলছে (${j.version||'version নেই'})`);setServer('✅ '+VERSION+' চালু');return true}catch(e){setServer('⚠️ '+e.message);return false}}
 useEffect(()=>{if(reviewToken){setEnabledLoaded(true);return}fetch('/api/local-ai-config',{cache:'no-store'}).then(r=>r.json()).then(j=>{if(Array.isArray(j.enabledProviders))setEnabledProviders(j.enabledProviders);setEnabledLoaded(true)}).catch(()=>setEnabledLoaded(true))},[reviewToken]);
  useEffect(()=>{if(!enabledLoaded||reviewToken)return;localStorage.setItem('bdris-ai-enabled-providers',JSON.stringify(enabledProviders));fetch('/api/local-ai-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabledProviders})}).catch(()=>{})},[enabledProviders,enabledLoaded,reviewToken]);
  function toggleProvider(provider,enabled){setEnabledProviders(prev=>enabled?[...new Set([...prev,provider])]:prev.filter(x=>x!==provider))}
  useEffect(()=>{check();const loadUsage=()=>fetch('/api/ai-usage',{cache:'no-store'}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error||'usage unavailable');setAiUsage(j);setAiUsageError('')}).catch(e=>setAiUsageError(e.message));loadUsage();const usageTimer=setInterval(loadUsage,10000);fetch('/api/geo/catalog',{cache:'no-store'}).then(async r=>{const j=await r.json();if(r.ok){setGeoCatalog(j.districts||[]);setDistricts((j.districts||[]).map(({id,name,division})=>({id,name,division})))}}).catch(e=>setError('Geo Catalog লোড হয়নি: '+e.message));fetch('/api/offices/names',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(j=>{if(j?.names)setOfficeNameOverrides(j.names)}).catch(()=>{});fetch('/api/offices/custom',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(j=>{if(!j?.offices?.length)return;setCustomOffices(prev=>{const byName=new Map(prev.map(x=>[x.name.trim().toLocaleLowerCase(),x]));for(const x of j.offices)byName.set(x.name.trim().toLocaleLowerCase(),x);const next=[...byName.values()];localStorage.setItem(OFFICE_STORE,JSON.stringify(next));return next;});}).catch(()=>{});return()=>clearInterval(usageTimer)},[]);
 useEffect(()=>{if(!reviewToken)return;let cancelled=false;(async()=>{try{const r=await fetch('/api/reviews/'+encodeURIComponent(reviewToken),{cache:'no-store'});const j=await r.json();if(!r.ok)throw Error(j.error||'Review খোলা যায়নি');if(cancelled)return;setRaw(j.raw);setResult(j.result);setData(()=>{const n=structuredClone(j.data);const w=extractInputWard(j.raw);if(w&&!String(n?.birthPlace?.ward||'').trim())n.birthPlace={...(n.birthPlace||{}),ward:w};traceWard('REVIEW_LOAD',{inputWard:w,jsonWard:n?.birthPlace?.ward||''});return n});setActiveOffice('');const matched=j.result.addressCandidates?.find(c=>c.address?.district===j.data.birthPlace?.district);setSelectedCandidate(matched?.id||null);if(matched?.districtId)await loadTree(matched.districtId);setReviewStatus(j.status==='approved'?'এই যাচাই ইতিমধ্যে অনুমোদিত হয়েছে।':'Bot থেকে পাওয়া তথ্য দেখুন ও প্রয়োজনীয় ঘর সম্পাদনা করুন। '+(j.office||''))}catch(e){if(!cancelled)setReviewStatus('⚠️ '+e.message)}})();return()=>{cancelled=true}},[reviewToken]);
 function extractInputWard(text){
  const m=String(text||'').match(/(?:ওয়ার্ড(?:\s*নং)?|ward(?:\s*(?:no|number))?)\s*[:ঃ.\-]*\s*([০-৯0-9]{1,3})/i);
  if(!m)return '';return m[1].replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d));
 }
 function traceWard(stage,extra={}){try{console.log('WARD_TRACE='+stage+' '+Object.entries(extra).map(([k,v])=>k+'='+String(v??'')).join(' '))}catch{}}
 function syncWardBeforeOutput(source){
  if(!source)return source;const next=structuredClone(source);const addr=next.birthPlace||{};
  const selectedDistrict=geoCatalog.find(x=>x.name===addr.district);const up=(selectedDistrict?.upazilas||[]).find(x=>x.name===addr.upazila);const unions=validUnions(up);
  const un=unions.find(x=>x.name===addr.union)||unions[0];
  if(un){addr.union=un.name;const selected=un.wards.find(w=>String(w.number)===String(addr.ward));addr.ward=String((selected||un.wards[0])?.number||'');}
  next.birthPlace=addr;traceWard('APPROVE_JSON',{union:addr.union||'',ward:addr.ward||''});return next;
 }
 async function approveBotReview(){if(!reviewToken)return;setReviewStatus('সংশোধিত JSON Bot-এ পাঠানো হচ্ছে…');try{const synced=syncWardBeforeOutput(data);setData(synced);if(!String(synced?.birthPlace?.ward||'').trim())throw Error('জন্মস্থান Ward খালি আছে; বৈধ Ward নির্বাচন করুন');const r=await fetch('/api/reviews/'+encodeURIComponent(reviewToken)+'/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:synced,raw})});const j=await r.json();if(!r.ok)throw Error(j.error||'Bot-এ পাঠানো যায়নি');setApproved(true);setReviewStatus('✅ সংশোধিত JSON অনুমোদিত। Bot পরবর্তী Poll-এ Document ধাপ শুরু করবে।')}catch(e){setApproved(false);setReviewStatus('⚠️ অনুমোদন ব্যর্থ: '+e.message)}}
 async function parseReview(){
   if(!reviewToken)return;
   if(!raw.trim()){setError('আগে তথ্য পেস্ট করুন');return}
   setLoading(true);setError('');setApproved(false);setData(null);setResult(null);
   const attempts=aiProvider==='auto'?reviewProviders.filter(x=>x!=='rules'):[aiProvider].filter(x=>reviewProviders.includes(x));
   const failures=[];let parsed=null;let chosen='rules';
   try{
    for(const provider of attempts){
     setStatus(provider+' দিয়ে সরাসরি AI Request চলছে… (১৩ সেকেন্ড সীমা)');
     try{
      const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);let r;
      try{r=await fetch('/api/reviews/'+encodeURIComponent(reviewToken)+'/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw,provider}),signal:controller.signal})}finally{clearTimeout(timer)}
      const j=await r.json();if(!r.ok)throw Error(j.error||'HTTP '+r.status);
      if(!j.data)throw Error('AI থেকে JSON পাওয়া যায়নি');
      const d=j.data;const hasPersonal=d&&[d.person?.firstNameBn,d.person?.firstNameEn,d.person?.birthDate,d.father?.nameBn,d.father?.nameEn,d.mother?.nameBn,d.mother?.nameEn].some(v=>String(v||'').trim());
      if(!hasPersonal)throw Error('AI কোনো personal field ফেরত দেয়নি');
      parsed=j;chosen=provider;break;
     }catch(e){failures.push(provider+': '+(e.name==='AbortError'?'১৩ সেকেন্ড Timeout':e.message))}
    }
    if(!parsed){
     setStatus('সব চালু AI Provider ব্যর্থ/বন্ধ। এখন Local Rules JSON তৈরি হচ্ছে…');
     const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);let r;
     try{r=await fetch('/api/reviews/'+encodeURIComponent(reviewToken)+'/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw,provider:'rules'}),signal:controller.signal})}finally{clearTimeout(timer)}
     const j=await r.json();if(!r.ok)throw Error(j.error||'Local Rules fallback ব্যর্থ');
     if(!j.data)throw Error('Local Rules JSON পাওয়া যায়নি');
     parsed=j;chosen='rules';
    }
    const j=parsed;
    if(j.version&&j.version!==VERSION)throw Error('সার্ভার সংস্করণ মিলছে না');
    setEdited([]);setOfficeSources({});setActiveOffice('');birthBeforeOffice.current=null;setResult(j);
    setData(()=>{const n=structuredClone(j.data);const w=extractInputWard(raw);if(w&&!String(n?.birthPlace?.ward||'').trim())n.birthPlace={...(n.birthPlace||{}),ward:w};traceWard('REVIEW_PARSE',{inputWard:w,jsonWard:n?.birthPlace?.ward||'',provider:chosen});return n});
    setSelectedCandidate(j.addressCandidates?.length===1?j.addressCandidates[0].id:null);
    if(j.addressCandidates?.length===1)await loadTree(j.addressCandidates[0].districtId);else setTree(null);
    if(failures.length)j.warnings=[...(j.warnings||[]),...failures.map(x=>'AI বিকল্প: '+x)];
    setReviewStatus(chosen==='rules'?'⚠️ সব AI ব্যর্থ। Local Rules থেকে fallback JSON তৈরি হয়েছে। যাচাই করে প্রয়োজনীয় ঘর সংশোধন করুন।':'নির্বাচিত লোকাল AI থেকে সরাসরি JSON তৈরি হয়েছে। তথ্য যাচাই করে প্রয়োজনীয় ঘর সংশোধন করুন।');
    setStatus((j.providerStatus||chosen+' দিয়ে Parse সফল')+(chosen==='rules'?' · Local Rules fallback':' · Bot PC-তে সেভ করা API Key ব্যবহার হয়েছে.'));
   }catch(e){setError(e.name==='AbortError'?'Local Rules request Timeout হয়েছে।':e.message)}
   finally{setLoading(false)}
  }
  async function parse(){if(reviewToken)return parseReview();if(!raw.trim()){setError('আগে তথ্য পেস্ট করুন');return}setLoading(true);setError('');setApproved(false);setData(null);setResult(null);try{
   if(!await check())throw Error('এই ট্যাবটি নতুন React সার্ভারের নয়। npm start-এর উইন্ডোয় দেখানো সঠিক URL খুলুন।');
   const ids=ALL_AI_PROVIDERS.filter(id=>enabledProviders.includes(id));const attempts=aiProvider==='rules'?[]:ids.includes(aiProvider)?[aiProvider]:aiProvider==='auto'?ids:[];
   let j=null;const failures=[];
   for(const provider of attempts){
     const key=({gemini:geminiKey,groq:groqKey,openrouter:openrouterKey,mistral:mistralKey,cloudflare:cloudflareKey,sambanova:sambanovaKey,freellmapi:freellmapiKey}[provider]||'').trim();
     
     const body={raw,model:'',provider,useLocalSavedKey:true,...(provider==='freellmapi'?{baseUrl:freellmapiUrl.trim(),routerModel:freellmapiModel.trim()}: {})};if(key)body.apiKey=key;
     setStatus(provider+' দিয়ে Parse চলছে…');
     try{
       const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),provider==='playwright-gemini'?180000:15000);
       let r;
       try{r=await fetch('/api/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal})}finally{clearTimeout(timer)}
       const response=await r.json();
       const d=response.data;const hasPersonal=d&&[d.person?.firstNameBn,d.person?.firstNameEn,d.person?.birthDate,d.father?.nameBn,d.father?.nameEn,d.mother?.nameBn,d.mother?.nameEn].some(v=>String(v||'').trim());
       if(r.ok&&hasPersonal){j=response;break}
       if(r.ok&&d){failures.push(provider+': AI কোনো personal field ফেরত দেয়নি');continue}
       failures.push(provider+': '+(response.error||'HTTP '+r.status));
     }catch(e){failures.push(provider+': '+(e.name==='AbortError'?'১৩ সেকেন্ড Timeout':e.message))}
   }
   if(!j){
     setStatus('AI ব্যর্থ/বন্ধ — দ্রুত Rule-based Parser চলছে…');
     const r=await fetch('/api/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw,model:'',provider:''})});
     j=await r.json();if(!r.ok)throw Error('Rules parser ব্যর্থ: '+(j.error||'HTTP '+r.status));
   }
   if(failures.length)j.warnings=[...(j.warnings||[]),...failures.map(x=>'AI বিকল্প: '+x)];
   if(j.version!==VERSION)throw Error('সার্ভার সংস্করণ মিলছে না');
   setEdited([]);setOfficeSources({});setActiveOffice('');birthBeforeOffice.current=null;setResult(j);setData(()=>{const n=structuredClone(j.data);const w=extractInputWard(raw);if(w&&!String(n?.birthPlace?.ward||'').trim())n.birthPlace={...(n.birthPlace||{}),ward:w};traceWard('PARSE_LOAD',{inputWard:w,jsonWard:n?.birthPlace?.ward||''});return n});setSelectedCandidate(j.addressCandidates?.length===1?j.addressCandidates[0].id:null);if(j.addressCandidates?.length===1)await loadTree(j.addressCandidates[0].districtId);else setTree(null);setStatus(j.method==='rules'?'Local rules দিয়ে ফল তৈরি হয়েছে। '+(failures.length?failures.join(' | '):'AI বন্ধ রাখা হয়েছে।'):(j.providerStatus||j.method+' দিয়ে Parse সফল'));
  }catch(e){setError(e.message)}finally{setLoading(false)}}
 async function loadTree(id){try{const r=await fetch('/api/geo/tree?district='+encodeURIComponent(id),{cache:'no-store'});const j=await r.json();if(!r.ok)throw Error(j.error||'Geo Data পাওয়া যায়নি');setTree(j)}catch(e){setTree(null);setError(e.message)}}
 async function changeDistrict(id){const d=districts.find(x=>String(x.id)===String(id));if(!d)return;setApproved(false);setSelectedCandidate(null);await loadTree(id);setData(prev=>{const next=structuredClone(prev);next.birthPlace={...(next.birthPlace||{}),country:'1',division:d.division,district:d.name,upazila:'',union:'',ward:''};return next});setEdited(prev=>[...new Set([...prev,'birthPlace.district'])]);}
 async function selectCandidate(candidate){setSelectedCandidate(candidate.id);birthBeforeOffice.current=null;setActiveOffice('');setApproved(false);setEdited([]);setOfficeSources(prev=>({...prev,birthPlace:undefined}));setData(prev=>({...prev,birthPlace:cleanEnglishFields(structuredClone(candidate.address))}));await loadTree(candidate.districtId)}
 function validWardNumber(w){
  const direct=String(w?.number??'').trim();if(direct)return direct;
  const m=String(w?.name??'').match(/[০-৯0-9]+/);if(!m)return '';
  return m[0].replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d));
 }
 function validUnions(up){return (up?.unions||[]).map(un=>({...un,wards:(un.wards||[]).map(w=>({...w,number:validWardNumber(w)})).filter(w=>w.number)})).filter(un=>un.wards.length)}
 // V162: Ward is mandatory. Whenever GEO tree/data changes, never keep a Ward-less Union
 // and never leave Ward blank when this Upazila has any valid Union+Ward combination.
 useEffect(()=>{
  if(!geoCatalog.length)return;
  setData(prev=>{
   if(!prev?.birthPlace)return prev;
   const next=structuredClone(prev);const addr=next.birthPlace;
   const selectedDistrict=geoCatalog.find(x=>x.name===addr.district);
   const upazilas=selectedDistrict?.upazilas||[];
   let up=upazilas.find(x=>x.name===addr.upazila);
   if(!up)up=upazilas[0];
   if(!up)return prev;
   const unions=validUnions(up);
   if(!unions.length)return prev;
   let un=unions.find(x=>x.name===addr.union);
   if(!un)un=unions[0];
   const validWard=un.wards.some(w=>String(w.number)===String(addr.ward));
   const ward=validWard?String(addr.ward):String(un.wards[0].number);
   if(addr.upazila===up.name&&addr.union===un.name&&String(addr.ward||'')===ward)return prev;
   addr.upazila=up.name;addr.union=un.name;addr.ward=ward;traceWard('AUTO_SYNC',{upazila:addr.upazila,union:addr.union,ward:addr.ward});
   return next;
  });
 },[geoCatalog,data?.birthPlace?.district,data?.birthPlace?.upazila,data?.birthPlace?.union,data?.birthPlace?.ward]);
 function changeGeo(field,value){
  const up=field==='upazila'?tree?.upazilas?.find(x=>x.name===value):tree?.upazilas?.find(x=>x.name===get(data,'birthPlace.upazila'));
  const unions=validUnions(up);
  const un=field==='union'?unions.find(x=>x.name===value):unions.find(x=>x.name===get(data,'birthPlace.union'));
  const chosenUnion=field==='upazila'?unions[0]:un;
  const firstWard=chosenUnion?.wards?.[0]?.number||'';
  setData(prev=>{const next=structuredClone(prev);const addr=next.birthPlace;
   if(field==='upazila'){addr.upazila=value;addr.union=chosenUnion?.name||'';addr.ward=firstWard}
   if(field==='union'){addr.union=chosenUnion?.name||'';addr.ward=firstWard}
   if(field==='ward')addr.ward=value;traceWard('USER_CHANGE',{field,value,union:addr.union,ward:addr.ward});
   return next});setApproved(false);setEdited(prev=>[...new Set([...prev,'birthPlace.'+field])]);
 }
 useEffect(()=>{const endpoint=reviewToken?('/api/reviews/'+encodeURIComponent(reviewToken)+'/providers'):'/api/local-ai-config';fetch(endpoint,{cache:'no-store'}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error||'Provider তালিকা পাওয়া যায়নি');const ready=reviewToken?(j.providers||[]):Object.entries(j.providers||{}).filter(([,v])=>v.configured).map(([name])=>name);if(reviewToken){setReviewProviders(ready);const preferred=j.selected&&ready.includes(j.selected)?j.selected:(ready[0]||'');if(preferred)setAiProvider(preferred);setReviewStatus(v=>v||('Bot PC-তে সেভ করা API: '+(ready.join(', ')||'কোনো API Key পাওয়া যায়নি')))}else if(['gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','auto','rules'].includes(j.provider)){setAiProvider(j.provider);localStorage.setItem('bdris-ai-provider',j.provider);setStatus('Bot Provider: '+j.provider+'; সেভ/উপলব্ধ key: '+(ready.join(', ')||'নেই'))}}).catch(e=>{if(reviewToken)setReviewStatus('Bot PC-এর API তালিকা লোড হয়নি: '+e.message)})},[]);
 async function chooseProvider(provider){try{const r=await fetch('/api/local-ai-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider})});const j=await r.json();if(!r.ok)throw Error(j.error);setAiProvider(provider);localStorage.setItem('bdris-ai-provider',provider);setStatus(provider+' সেভ হয়েছে; Bot-ও এই নির্বাচন ব্যবহার করবে')}catch(e){setStatus('Provider সেভ হয়নি: '+e.message)}}
 useEffect(()=>{if(reviewToken)return;fetch('/api/local-freellmapi-config').then(r=>r.json()).then(j=>{if(j.baseUrl)setFreellmapiUrl(j.baseUrl);if(j.model)setFreellmapiModel(j.model)}).catch(()=>{})},[]);
 async function saveProviderKey(provider){if(reviewToken){setStatus('API key শুধু Local React Parser-এ সেট করুন।');return}const key=({gemini:geminiKey,groq:groqKey,openrouter:openrouterKey,mistral:mistralKey,cloudflare:cloudflareKey,sambanova:sambanovaKey,freellmapi:freellmapiKey}[provider]||'').trim();if(!key){setStatus('আগে API key লিখুন');return}try{const r=await fetch('/api/local-'+provider+'-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apiKey:key,...(provider==='cloudflare'?{accountId:cloudflareAccount.trim()}: {}),...(provider==='freellmapi'?{baseUrl:freellmapiUrl.trim(),routerModel:freellmapiModel.trim()}: {})})});const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'Key সেভ হয়নি');if(j.configured!==true||j.source!=='saved')throw Error('পুরোনো React server; Bot থেকে খোলা নতুন Local React লিংক ব্যবহার করুন');localStorage.setItem('bdris-'+provider+'-key',key);if(provider==='cloudflare')localStorage.setItem('bdris-cloudflare-account',cloudflareAccount.trim());setStatus(provider+' key সেভ ও পুনরায় পড়ে যাচাই হয়েছে; নির্বাচিত provider-এর পরের Bot অনুরোধে ব্যবহার হবে।')}catch(e){setStatus('Key সেভ হয়নি: '+e.message)}}
 async function removeProviderKey(provider){try{const r=await fetch('/api/local-'+provider+'-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({delete:true})});if(!r.ok)throw Error('Key মুছে যায়নি');localStorage.removeItem('bdris-'+provider+'-key');({gemini:setGeminiKey,groq:setGroqKey,openrouter:setOpenrouterKey,mistral:setMistralKey,cloudflare:setCloudflareKey,sambanova:setSambanovaKey,freellmapi:setFreellmapiKey}[provider])('');setStatus(provider+' key মুছে গেছে')}catch(e){setStatus(e.message)}}
 async function testProviderKey(provider){if(reviewToken){setStatus('Public Review link থেকে API key পরীক্ষা করা যাবে না। Bot PC-এর Local React Parser খুলুন।');return}const key=({gemini:geminiKey,groq:groqKey,openrouter:openrouterKey,mistral:mistralKey,cloudflare:cloudflareKey,sambanova:sambanovaKey,freellmapi:freellmapiKey}[provider]||'').trim();if(!key){setStatus('আগে API key লিখুন');return}setStatus('API key যাচাই চলছে…');try{const r=await fetch('/api/provider/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider,apiKey:key,...(provider==='cloudflare'?{accountId:cloudflareAccount.trim()}: {}),...(provider==='freellmapi'?{baseUrl:freellmapiUrl.trim(),routerModel:freellmapiModel.trim()}: {})})});const contentType=r.headers.get('content-type')||'';const responseText=await r.text();let j;try{j=JSON.parse(responseText)}catch{throw Error(!contentType.includes('json')&&r.status===403?'এই URL শুধু Review-এর জন্য। API Key Test করতে Local React Parser খুলুন।':'API সার্ভার JSON দেয়নি (HTTP '+r.status+'). '+responseText.slice(0,140))}if(!r.ok||j.error)throw Error(j.error||'API যাচাই ব্যর্থ (HTTP '+r.status+')');setStatus(provider+' key সংযোগ সফল। '+(j.generationTested===false?'Key যাচাই হয়েছে; generation পরীক্ষা করা হয়নি। ':j.warning||'')+(j.modelAvailable?'ব্যবহৃত মডেল পাওয়া গেছে।':'ব্যবহৃত মডেল তালিকায় পাওয়া যায়নি; অন্য মডেল প্রয়োজন হতে পারে।'))}catch(e){setStatus('API key যাচাই ব্যর্থ: '+e.message)}}
 function clearData(){setRaw('');setData(null);setResult(null);setEdited([]);setApproved(false);setTree(null);setSelectedCandidate(null);setOfficeSources({});setActiveOffice('');setError('');setStatus('')}
 function edit(path,value){/* Manual name edits are authoritative: do not normalize/sanitize person/father/mother names while typing. */if(!/^(?:person\.(?:firstNameBn|lastNameBn|firstNameEn|lastNameEn)|father\.(?:nameBn|nameEn)|mother\.(?:nameBn|nameEn))$/.test(path)&&/(?:firstNameBn|lastNameBn|nameBn)$/.test(path))value=normalizeBnName(value);if(/(?:postOfficeEn|villageEn|houseRoadEn)$/.test(path))value=cleanEnglish(value);setEdited(prev=>prev.includes(path)?prev:[...prev,path]);setData(prev=>{const next=structuredClone(prev);const parts=path.split('.');const field=parts.pop();let current=next;for(const part of parts)current=current[part]??=( {} );current[field]=value;return next});setApproved(false)}
 function toggleNameQuote(path){const value=get(data,path);if(value)edit(path,value.endsWith("'")?value.slice(0,-1):value+"'")}
 const json=useMemo(()=>data?JSON.stringify(syncWardBeforeOutput(data),null,2):'', [data,tree]);
 const sourceLineGroups=useMemo(()=>{
  const lines=String(raw||'').split('\n');
  const marks=lines.map(()=>new Set());
  if(!result?.evidence)return marks;
  const norm=v=>String(v??'').replace(/[ \t\r]+/g,' ').trim().toLowerCase();
  Object.entries(result.evidence).forEach(([path,info])=>{
   if(!info||info.status==='empty')return;
   const source=norm(info.source);
   const value=norm(get(data,path));
   if(!source&&!value)return;
   lines.forEach((line,i)=>{
    const n=norm(line);
    if((source&&source.length>1&&n.includes(source))||(value&&value.length>1&&n.includes(value))){
      marks[i].add(path.split('.')[0]);
    }
   });
  });
  return marks;
 },[raw,result,data]);
 function sourceClass(set){
  if(set?.has('person'))return 'source-line person-line';
  if(set?.has('father'))return 'source-line father-line';
  if(set?.has('mother'))return 'source-line mother-line';
  return 'source-line';
 }
 async function copy(){if(!approved)return;try{await navigator.clipboard.writeText(json);setStatus('JSON কপি হয়েছে')}catch{setStatus('কপি ব্যর্থ; নিচের JSON থেকে হাতে কপি করুন')}}
 function download(){if(!approved)return;const url=URL.createObjectURL(new Blob([json],{type:'application/json;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='verified-birth-data.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 return <main className="wrap"><header className="hero"><div><div className="eyebrow">অফলাইনে চলে · React UI · Python rules</div><h1>জন্মতথ্য থেকে JSON</h1><p>লেখা থেকে পাওয়া তথ্য দেখুন, Geo Data-র প্রস্তাব যাচাই করুন, তারপর JSON নিন।</p></div><div className="server">{server}<small>ঠিকানা: {location.host}</small></div></header>
 {reviewToken&&<div className="notice" role="status">{reviewStatus||'Bot-এর তথ্য লোড হচ্ছে…'}</div>}
 <div className="notice">ঠিকানার Geo প্রস্তাব <b>বাসস্থানের প্রমাণ নয়</b>। ভুল বা অনুপস্থিত তথ্য যাচাই ছাড়া ব্যবহার করবেন না।</div>
 <section className="grid review-grid"><div className="panel input source-panel"><div className="panel-head"><h2>মূল তথ্য</h2><span>আপনার দেওয়া ফরম্যাট — একবারই</span></div><div className="source-and-raw"><textarea className="source-textarea" rows={Math.max(12,String(raw||'').split('\n').length+1)} value={raw} onChange={e=>{setRaw(e.target.value);setApproved(false);setData(null);setResult(null);setEdited([]);setTree(null);setSelectedCandidate(null)}} placeholder={"নাম: ...\nজন্ম তারিখ: ...\nপিতার নাম: ...\nজেলা: ..."} spellCheck={false}/></div><div className="actions"><button type="button" className="clear-button" onClick={clearData}>ডাটা ক্লিয়ার</button><button onClick={parse} disabled={loading}>JSON তৈরি করুন</button></div>{reviewToken?<div className="groq-settings review-provider-settings"><label>AI Provider নির্বাচন (Bot PC-তে সেভ করা Key)<select value={aiProvider} onChange={e=>setAiProvider(e.target.value)}><option value="auto">Auto: সব চালু Saved API → Local Rules</option><option value="rules">শুধু Local Rules</option>{reviewProviders.map(provider=><option key={provider} value={provider}>{({gemini:'Gemini',groq:'Groq',openrouter:'OpenRouter',mistral:'Mistral',cloudflare:'Cloudflare',sambanova:'SambaNova',freellmapi:'FreeLLMAPI',rules:'Local Rules'})[provider]||provider} · Local Saved</option>)}</select></label><small>এই তালিকায় শুধু Bot PC-তে আগে থেকে সেভ করা Provider দেখাবে। API Key এই Public Review পেজে দেখানো বা পাঠানো হবে না।</small></div>:<div className="groq-settings"><label>AI Provider নির্বাচন<select value={aiProvider} onChange={e=>chooseProvider(e.target.value)}><option value="auto">Auto: Gemini → Groq → OpenRouter → Mistral → Cloudflare → SambaNova → FreeLLMAPI → Rules</option><option value="gemini">Gemini → Rules</option><option value="openrouter">OpenRouter Free</option><option value="sambanova">SambaNova → Rules</option><option value="mistral">Mistral → Rules</option><option value="cloudflare">Cloudflare → Rules</option><option value="groq">Groq → Rules</option><option value="freellmapi">FreeLLMAPI → Rules</option><option value="playwright-gemini">Playwright → Gemini Web (Browser)</option><option value="rules">Offline Rules (কোনো API নয়)</option></select></label><div className="provider-switches"><strong>API চালু / বন্ধ</strong><div className="provider-switch-grid">{ALL_AI_PROVIDERS.map(id=><label key={id} className="provider-switch"><input type="checkbox" checked={enabledProviders.includes(id)} onChange={e=>toggleProvider(id,e.target.checked)}/><span>{AI_PROVIDER_NAMES[id]}</span><small>{enabledProviders.includes(id)?'চালু':'বন্ধ'}</small></label>)}</div><small>Playwright Gemini Web-এ Browser Session ব্যবহার করবে, API Key লাগবে না। Gemini-তে মূল লেখা ও কঠোর JSON Prompt পাঠাবে। অজানা তথ্য খালি থাকবে। Auto Mode শুধু চালু Provider-গুলো চেষ্টা করবে। সব AI ব্যর্থ হলে Local Rules JSON তৈরি হবে।</small></div><label>FreeLLMAPI Local Base URL<input value={freellmapiUrl} onChange={e=>setFreellmapiUrl(e.target.value)} placeholder="http://127.0.0.1:3001/v1"/></label><label>FreeLLMAPI Model<input value={freellmapiModel} onChange={e=>setFreellmapiModel(e.target.value)} placeholder="auto:fast"/></label><label>FreeLLMAPI Unified key<input type="password" autoComplete="off" value={freellmapiKey} onChange={e=>setFreellmapiKey(e.target.value)} placeholder="freellmapi-..."/></label><div className="key-actions"><button onClick={()=>saveProviderKey('freellmapi')}>FreeLLMAPI সেভ</button><button onClick={()=>testProviderKey('freellmapi')}>সংযোগ ও JSON পরীক্ষা</button><button onClick={()=>removeProviderKey('freellmapi')}>key মুছুন</button></div><small>আগে এই PC-তে FreeLLMAPI চালু করে তার Dashboard-এ provider key যোগ করুন। এখানকার key হবে Unified key। ছবি পড়তে Router-এ vision model লাগবে। Test একটি ছোট AI request করবে।</small><a href="https://github.com/tashfeenahmed/freellmapi/releases" target="_blank" rel="noopener noreferrer">FreeLLMAPI Windows download</a><label>SambaNova API key<input type="password" autoComplete="off" value={sambanovaKey} onChange={e=>setSambanovaKey(e.target.value)}/></label><a href="https://cloud.sambanova.ai/" target="_blank" rel="noopener noreferrer">SambaNova key তৈরি করুন</a><div className="key-actions"><button onClick={()=>saveProviderKey('sambanova')}>SambaNova key সেভ</button><button onClick={()=>testProviderKey('sambanova')}>SambaNova key পরীক্ষা</button><button onClick={()=>removeProviderKey('sambanova')}>key মুছুন</button></div><small>SambaNova Free Tier: নির্বাচিত model-এ ছোট দৈনিক quota; বড় কাজের প্রধান provider হিসেবে নয়।</small><label>Mistral API key<input type="password" autoComplete="off" value={mistralKey} onChange={e=>setMistralKey(e.target.value)}/></label><a href="https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key" target="_blank" rel="noopener noreferrer">Mistral Free mode key তৈরি করুন</a><div className="key-actions"><button onClick={()=>saveProviderKey('mistral')}>Mistral key সেভ</button><button onClick={()=>testProviderKey('mistral')}>Mistral key পরীক্ষা</button><button onClick={()=>removeProviderKey('mistral')}>key মুছুন</button></div><label>Cloudflare Account ID<input autoComplete="off" value={cloudflareAccount} onChange={e=>setCloudflareAccount(e.target.value)} placeholder="32 অক্ষরের Account ID"/></label><label>Cloudflare Workers AI token<input type="password" autoComplete="off" value={cloudflareKey} onChange={e=>setCloudflareKey(e.target.value)}/></label><a href="https://developers.cloudflare.com/workers-ai/get-started/rest-api/" target="_blank" rel="noopener noreferrer">Cloudflare token ও Account ID তৈরি করুন</a><div className="key-actions"><button onClick={()=>saveProviderKey('cloudflare')}>Cloudflare key সেভ</button><button onClick={()=>testProviderKey('cloudflare')}>Cloudflare key পরীক্ষা</button><button onClick={()=>removeProviderKey('cloudflare')}>key মুছুন</button></div><small>Text backup: Mistral, Cloudflare। ছবি পড়ার backup Gemini/OpenRouter/FreeLLMAPI vision route; text-only model-এ ছবি পাঠানো হবে না।</small><label>OpenRouter API key<input type="password" autoComplete="off" value={openrouterKey} onChange={e=>setOpenrouterKey(e.target.value)} placeholder="sk-or-v1-..."/></label><a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">OpenRouter API Key তৈরি করুন</a><div className="key-actions"><button type="button" onClick={()=>saveProviderKey('openrouter')}>OpenRouter key সেভ</button><button type="button" className="secondary" onClick={()=>testProviderKey('openrouter')}>OpenRouter key পরীক্ষা</button><button type="button" className="text-button" onClick={()=>removeProviderKey('openrouter')}>key মুছুন</button></div><small>Free model: openrouter/free। Text → JSON; source-checked personal fields এবং local Geo validation। সাধারণ ফ্রি সীমা দিনে ৫০ request।</small><label>Groq API key<input type="password" autoComplete="off" value={groqKey} onChange={e=>setGroqKey(e.target.value)} placeholder="gsk_... (অথবা GROQ_API_KEY পরিবেশ ভ্যারিয়েবল)"/></label><div className="key-actions"><button type="button" onClick={()=>saveProviderKey("groq")}>Groq key সেভ</button><button type="button" className="secondary" onClick={()=>testProviderKey("groq")}>Groq key পরীক্ষা</button><button type="button" className="text-button" onClick={()=>removeProviderKey("groq")}>key মুছুন</button></div><small>Groq আবেদনকারীর বাংলা–ইংরেজি নাম, জন্মতারিখ ও লিঙ্গ এবং পিতা-মাতার বাংলা–ইংরেজি নাম মূল লেখা থেকে বের করার চেষ্টা করে। আবেদনকারীর জন্ম ২০১৩ বা পরে হলে উৎসে থাকা পিতা-মাতার ১৭ অঙ্কের BRN ও জন্মতারিখও চেষ্টা করে। সন্তানক্রম, জাতীয়তা ও ঠিকানা Groq পূরণ করে না। নির্বাচিত provider মূল লেখা পাবে। key browser ও Local Bot-এ সেভ হবে।</small><label>Gemini API key (আলাদা Google AI Studio key)<input type="password" autoComplete="off" value={geminiKey} onChange={e=>setGeminiKey(e.target.value)} placeholder="Gemini key অথবা GEMINI_API_KEY পরিবেশ ভ্যারিয়েবল"/></label><small>Gemini 3.5 Flash-Lite: AI দিয়ে সরাসরি তথ্য বের করে মূল লেখার সঙ্গে যাচাই করে। Groq key এখানে চলবে না; Google AI Studio থেকে আলাদা key লাগবে।</small><div className="key-actions"><button type="button" onClick={()=>saveProviderKey("gemini")}>Gemini key সেভ</button><button type="button" className="secondary" onClick={()=>testProviderKey("gemini")}>Gemini key পরীক্ষা</button><button type="button" className="text-button" onClick={()=>removeProviderKey("gemini")}>key মুছুন</button></div><small>key browser ও Local Bot-এ সেভ হবে; অন্যদের ব্যবহৃত PC-তে সেভ করবেন না। AI বোতাম চাপলে AI কল হবে; নিয়মের ফল ব্যবহার হবে না। উৎসে না থাকা তথ্য খালি থাকবে।</small></div>}<section className="panel section ai-usage-panel"><div className="panel-head"><h2>AI API অনুরোধ ও ঠিকানা পাঠানো</h2><button type="button" className="secondary" onClick={()=>fetch('/api/ai-usage',{cache:'no-store'}).then(r=>r.json()).then(setAiUsage).catch(e=>setAiUsageError(e.message))}>Refresh</button></div>{aiUsageError&&<p className="warning">API usage: {aiUsageError}</p>}<p className="muted">তারিখ: {aiUsage?.today||'লোড হচ্ছে'} · নিচে প্রতিদিনের API request, সফল ও ব্যর্থ সংখ্যা দেখা যাবে।</p>{aiUsage?.daily&&<div className="usage-grid">{Object.entries(aiUsage.daily).map(([provider,v])=><div className="usage-card" key={provider}><strong>{provider}</strong><span>Request: {v.requests||0}</span><span>সফল: {v.success||0}</span><span>ব্যর্থ: {v.failed||0}</span></div>)}</div>}<h3>API-তে পাঠানো সর্বশেষ ইনপুট</h3>{aiUsage?.recent?.[0]?<><p className="muted">{aiUsage.recent[0].time} · Provider: {aiUsage.recent[0].provider} · {aiUsage.recent[0].chars} অক্ষর · {aiUsage.recent[0].status}</p><pre className="api-preview">{aiUsage.recent[0].preview}</pre><small>এটি API-তে পাঠানোর আগে নেওয়া মূল লেখার স্থানীয় diagnostic preview। API key কখনো এখানে দেখানো হয় না।</small></>:<p className="muted">এখনও কোনো API request রেকর্ড হয়নি।</p>}</section><p className="muted">{loading?'পার্সিং চলছে…':status}</p>{error&&<p className="error" role="alert">{error}</p>}</div>
 {result?.aiOutput&&<section className="panel section ai-output-panel"><div className="panel-head"><h2>AI-এর সরাসরি Output</h2><span>{AI_PROVIDER_NAMES[result.aiOutput.provider]||result.aiOutput.provider} · {result.aiOutput.elapsedMs||0} ms</span></div><p className="muted">Provider থেকে পাওয়া Field ও Value। নিচের Form-এ রূপান্তরিত তথ্য যাচাই ও সংশোধন করুন।</p><pre>{JSON.stringify(result.aiOutput.fields||{},null,2)}</pre>{result.aiOutput.rejectedFields?.length>0&&<small>যাচাইয়ে বাদ: {result.aiOutput.rejectedFields.join(', ')}</small>}</section>}<div className="panel required-panel"><div className="panel-head"><h2>প্রয়োজনীয় তথ্য</h2><span>BDRIS-এ Fill হবে</span></div>{data?<div className="field-groups">{GROUPS.map(([role,title,fields])=><section className={'field-group group-'+role} key={role}><h3>{title}</h3><div className="fields">{fields.map(([field,label])=><label key={field}><span>{label}</span>{field==='gender'&&role==='person'?<select value={get(data,role+'.'+field)} disabled={Boolean(result?.evidence?.['person.gender']?.status==='source-match'&&get(data,'person.gender'))} onChange={e=>edit(role+'.'+field,e.target.value)}><option value="">নেই / হাতে নির্বাচন</option><option value="MALE">পুরুষ</option><option value="FEMALE">মহিলা</option></select>:/^(?:firstName|lastName|name)(?:Bn|En)$/.test(field)?<div className="name-control"><input value={get(data,role+'.'+field)} placeholder={EMPTY} onChange={e=>edit(role+'.'+field,e.target.value)}/><button type="button" className="quote-button" disabled={!get(data,role+'.'+field)} aria-label={label+" নামের শেষে ' যোগ বা সরান"} title="নামের শেষে ' যোগ বা সরান" onClick={()=>toggleNameQuote(role+'.'+field)}>✔️</button></div>:<input value={get(data,role+'.'+field)} placeholder={EMPTY} onChange={e=>edit(role+'.'+field,e.target.value)}/>}</label>)}</div></section>)}</div>:<div className="empty">লেখা পেস্ট করে “Gemini দিয়ে JSON” চাপুন।</div>}</div></section>
 {data&&<><section className="panel section"><div className="panel-head"><h2>জন্মস্থানের ঠিকানা বাছাই</h2><span>আগে জেলা, পরে একই জেলার Geo hierarchy</span></div>
{(result.addressCandidates||[]).length?<><div className="candidate-list">{result.addressCandidates.map(c=><button key={c.id} className={selectedCandidate===c.id?'candidate selected':'candidate'} onClick={()=>selectCandidate(c)}><strong>{c.label}</strong><small>জেলা: {c.address.district} · ইউনিয়ন: {c.address.union||'Geo-তে নেই'} · ওয়ার্ড: {c.address.ward||'Geo-তে নেই'}</small></button>)}</div>{!selectedCandidate&&<p className="error">একাধিক জেলা পাওয়া গেছে। জন্মস্থানের জেলা বাছলে JSON-এর birthPlace পূরণ হবে।</p>}
{false&&tree&&<><p className="muted">নিচের তালিকা থেকে জেলা, উপজেলা, ইউনিয়ন ও ওয়ার্ড বদলাতে পারেন। লিখিত ডাকঘর/গ্রাম থাকলে সেটি সংরক্ষিত থাকবে।</p><div className="address-fields">
<label>জেলা<select value={String(tree.districtId||'')} onChange={e=>changeDistrict(e.target.value)}>{districts.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
{(()=>{const up=tree.upazilas.find(x=>x.name===get(data,'birthPlace.upazila'));const unions=validUnions(up);const un=unions.find(x=>x.name===get(data,'birthPlace.union'));const wards=(un?.wards||[]).filter(x=>validWardNumber(x));return <>
<label>উপজেলা<select value={get(data,'birthPlace.upazila')} onChange={e=>changeGeo('upazila',e.target.value)}>{tree.upazilas.filter(x=>validUnions(x).length).map(x=><option key={x.id} value={x.name}>{x.name}</option>)}</select></label>
<label>ইউনিয়ন/এলাকা<select value={get(data,'birthPlace.union')} onChange={e=>changeGeo('union',e.target.value)}>{unions.map(x=><option key={x.id} value={x.name}>{x.name}</option>)}</select></label>
<label>ওয়ার্ড<select value={get(data,'birthPlace.ward')} onChange={e=>changeGeo('ward',e.target.value)}>{wards.map(x=><option key={x.id} value={validWardNumber(x)}>{x.name} ({validWardNumber(x)})</option>)}</select></label>
</>})()}</div></>}
{result.addressCandidates.find(x=>x.id===selectedCandidate)?.warnings?.map((w,i)=><p key={i} className="warning">⚠️ {w}</p>)}</>:<p className="muted">জেলা পাওয়া যায়নি। মূল লেখায় জেলার নাম দিন অথবা নিচের অফিস ঠিকানা বেছে নিন।</p>}{selectedCandidate?.startsWith('office:')&&<p className="muted">অফিস ঠিকানা জন্মস্থানে বসেছে; নিচের ঠিকানার ফিল্ডে প্রয়োজনে বদলাতে পারেন।</p>}</section>
 <section className="panel section"><div className="panel-head"><h2>অফিস ঠিকানা বাছাই</h2><span>{officePresets.length}টি প্রস্তুত · {customOffices.length}টি নিজের যোগ করা</span></div>
 <p className="muted">লেখা Parse করার পরে অফিসের একটি বোতাম চাপুন। “৩ ঠিকানায়” জন্মস্থান, স্থায়ী ও বর্তমান ঠিকানায় বসাবে; “স্থায়ী + বর্তমান” জন্মস্থানকে আগের মতো রাখবে।</p>
 <div className="office-cards">{offices.map(office=><div className="office-card" key={office.id}><strong>📍 {office.name}</strong><small>{office.address.district} · {office.address.ward?'ওয়ার্ড '+office.address.ward:office.address.area||'অঞ্চল নেই'}</small><div className="office-card-actions"><button className="secondary" onClick={()=>renameOffice(office)}>নাম সম্পাদনা</button>{customOffices.some(x=>x.id===office.id)&&<button className="secondary" onClick={()=>startEditOffice(office)}>ঠিকানা সম্পাদনা</button>}<button className={activeOffice===office.id+':all'?'office-active':''} onClick={()=>applyOffices({birthPlace:office.id,permanentAddress:office.id,presentAddress:office.id},'all')}>৩ ঠিকানায় অফিস</button><button className={activeOffice===office.id+':permanentPresent'?'office-active secondary':'secondary'} onClick={()=>applyOffices({permanentAddress:office.id,presentAddress:office.id},'permanentPresent')}>স্থায়ী + বর্তমান অফিস</button></div></div>)}</div>
 <div className="actions"><button className="secondary" onClick={()=>setOfficeForm(value=>!value)}>{officeForm?'নতুন অফিস বন্ধ করুন':'＋ নতুন অফিস ঠিকানা যোগ'}</button><button className="secondary" disabled={!data?.birthPlace?.district} onClick={startOfficeFromBirthplace}>জন্মস্থানের ঠিকানা থেকে অফিস তৈরি</button></div>
 {officeForm&&<div className="office-form"><label>অফিসের নাম<input value={officeName} onChange={e=>setOfficeName(e.target.value)} placeholder="যেমন: নতুন অফিস"/></label><label>জন্মস্থান, স্থায়ী ও বর্তমান ঠিকানার JSON<textarea value={officeJSON} onChange={e=>setOfficeJSON(e.target.value)} placeholder={'{"birthPlace":{...},"permanentAddress":{...},"presentAddress":{...}}'}/></label><div className="actions"><button onClick={saveOffice}>{editingOfficeId?'পরিবর্তন স্থায়ীভাবে সেভ করুন':'অফিস সংরক্ষণ করুন'}</button><button className="secondary" onClick={()=>{setOfficeForm(false);setEditingOfficeId('');setOfficeError('')}}>বাতিল</button></div><p className="muted">সেভ করলে Bot-এর react-custom-offices.json Registry এবং React-এর Local Storage—দুই জায়গাতেই স্থায়ীভাবে আপডেট হবে।</p></div>}
 {customOffices.length>0&&<div className="custom-offices">নিজের অফিস: {customOffices.map(office=><span key={office.id}>{office.name} <button className="text-button" onClick={()=>deleteOffice(office.id)} aria-label={office.name+' মুছুন'}>মুছুন</button></span>)}</div>}
 {officeError&&<p className="error" role="alert">{officeError}</p>}</section>
<section className="panel section"><div className="panel-head"><h2>ঠিকানা</h2><span>অমিল থাকলে সতর্কতা পড়ুন</span></div>{result.addressWarnings?.length>0&&<div className="warning">{result.addressWarnings.map((w,i)=><p key={i}>⚠️ {w}</p>)}</div>}{ADDRESSES.map(([role,title])=><details key={role} open={role==='birthPlace'}><summary>{title} <small>{data[role]?.district||'জেলা নেই'}</small></summary><div className="address-fields">{ADDRESS_FIELDS.map(([field,label])=>{const src=officeSources[role]?.[field]||(role==='birthPlace'&&selectedCandidate?(result.addressCandidates||[]).find(x=>x.id===selectedCandidate)?.sources?.[field]:result.addressSources?.[role]?.[field]);const wasEdited=edited.includes(role+'.'+field);return <label key={field}><span>{label}{wasEdited&&<em className="source manual">হাতে সংশোধিত</em>}{!wasEdited&&src&&<em className={'source '+src.source}>{src.source==='office'?'অফিস ঠিকানা':src.source==='geo'?'Geo প্রস্তাব':src.source==='input'?'মূল লেখা':src.source==='default'?'ডিফল্ট':src.source==='transliteration'?(src.from?.endsWith('En')?'ইংরেজি থেকে বাংলা':'বাংলা থেকে ইংরেজি'):'লেখায় মিলেছে'}</em>}</span>{field==='district'?<select value={geoCatalog.find(x=>x.name===get(data,role+'.district'))?.id||''} onChange={e=>updateAddressGeo(role,'district',e.target.value)}><option value="">জেলা নির্বাচন</option>{geoCatalog.map(x=><option key={x.id} value={x.id}>{x.name} ({x.division})</option>)}</select>:field==='upazila'?<select value={get(data,role+'.upazila')} disabled={!geoOptions(role).upazilas.length} onChange={e=>updateAddressGeo(role,'upazila',e.target.value)}><option value="">উপজেলা নির্বাচন</option>{geoOptions(role).upazilas.map(x=><option key={x.id} value={x.name}>{x.name}</option>)}</select>:field==='union'?<select value={get(data,role+'.union')} disabled={!geoOptions(role).unions.length} onChange={e=>updateAddressGeo(role,'union',e.target.value)}><option value="">ইউনিয়ন নির্বাচন</option>{geoOptions(role).unions.map(x=><option key={x.id} value={x.name}>{x.name}</option>)}</select>:field==='ward'?<select value={get(data,role+'.ward')} disabled={!geoOptions(role).wards.length} onChange={e=>updateAddressGeo(role,'ward',e.target.value)}><option value="">ওয়ার্ড নির্বাচন</option>{geoOptions(role).wards.map(x=><option key={x.id} value={x.number}>{x.name} ({x.number})</option>)}</select>:<input value={get(data,role+'.'+field)} placeholder={EMPTY} onChange={e=>edit(role+'.'+field,e.target.value)}/>}</label>})}</div></details>)}</section>
 <section className="panel section json-panel"><div className="panel-head"><h2>JSON ফলাফল</h2><div className="actions"><button disabled={!approved||((result.addressCandidates||[]).length>1&&!selectedCandidate)} onClick={copy}>JSON কপি</button><button disabled={!approved||((result.addressCandidates||[]).length>1&&!selectedCandidate)} className="secondary" onClick={download}>JSON ডাউনলোড</button></div></div>{edited.length>0&&<div className="warning compact-warning">⚠️ {edited.length}টি ফিল্ড হাতে বদলানো হয়েছে; JSON নেওয়ার আগে মিলিয়ে নিন।</div>}{result.warnings?.length>0&&<div className="warning compact-warning">{result.warnings.map((w,i)=><p key={i}>⚠️ {w}</p>)}</div>}<label className="approval approval-compact"><input type="checkbox" disabled={(result.addressCandidates||[]).length>1&&!selectedCandidate} checked={approved} onChange={e=>{if(e.target.checked&&reviewToken){approveBotReview()}else{setApproved(e.target.checked)}}}/><span>আমি মূল লেখা, নাম, জন্মতারিখ ও ঠিকানা মিলিয়ে দেখেছি; Geo প্রস্তাবও যাচাই করেছি।</span></label><pre>{json}</pre></section><StandaloneWebApply data={syncWardBeforeOutput(data)} approved={approved} raw={raw}/></>}
 <footer>নির্বাচিত চালু AI Provider-এ আগে সরাসরি Request যায়। সব AI ব্যর্থ হলে Local Rules Parser দিয়ে fallback JSON তৈরি হয়।</footer></main>
}
createRoot(document.getElementById('root')).render(<App/>);
