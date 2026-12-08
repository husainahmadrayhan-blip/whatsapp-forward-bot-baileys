import React,{useEffect,useState} from 'react';
import './apply-missing.css';

const norm=v=>String(v||'').toLowerCase().replace(/[\\s\\u200c\\u200d\\uFEFF]/g,'').trim();
function personName(p){
 return norm(p?.nameBn||[p?.firstNameBn,p?.lastNameBn].filter(Boolean).join(' '));
}
function MissingApplySteps({data}){
 const [sessions,setSessions]=useState([]),[waitingCount,setWaitingCount]=useState(0),[status,setStatus]=useState('Bot-এর চলমান আবেদন খোঁজা হচ্ছে…'),[error,setError]=useState('');
 const person=data?.person||{};
 const expectedName=personName(person);
 const expectedDob=String(person.birthDate||'').trim();
 const matches=(s)=> {
  const name=norm(s?.name),dob=String(s?.birthDate||'').trim();
  return !!expectedName&&!!expectedDob&&name===expectedName&&dob===expectedDob;
 };
 const matched=sessions.find(matches)||null;
 useEffect(()=>{
  let alive=true,inFlight=false;
  async function refresh(){
   if(inFlight)return;
   inFlight=true;
   try{
    const r=await fetch('/api/bot-existing/current',{cache:'no-store'});
    const j=await r.json();
    if(!r.ok||!j.ok)throw new Error(j.error||'Bot session পাওয়া যায়নি');
    if(!alive)return;
    const list=j.session?[j.session]:[];
    setSessions(list);setWaitingCount(Number(j.waitingCount||0));setError('');
    if(list.length){
     const s=list[0];
     setStatus(matches(s)?'JSON-এর নাম ও জন্মতারিখের সঙ্গে Bot আবেদন মিলেছে।':'Bot-এর আবেদন পাওয়া গেছে, কিন্তু বর্তমান JSON-এর সঙ্গে মিল নেই—ভুল আবেদন দেখানো/নিয়ন্ত্রণ বন্ধ রাখা হয়েছে।');
    }else setStatus('এখন Bot-এর কোনো OTP-ধাপের আবেদন নেই।');
   }catch(e){if(alive){setError(e.message);setStatus('Bot-এর status পাওয়া যাচ্ছে না');}}
   finally{inFlight=false;}
  }
  refresh();const timer=setInterval(refresh,2500);return()=>{alive=false;clearInterval(timer)};
 },[expectedName,expectedDob]);
 return <section className="panel section missing-apply">
  <div className="panel-head"><h2>Bot-এর চলমান আবেদন · Missing Steps</h2><span>Existing Bot Session</span></div>
  <p className="muted">শুধু একই নাম ও জন্মতারিখের বিদ্যমান Bot session শনাক্ত করা হবে। নতুন Browser, Playwright বা application/session তৈরি করা হয় না।</p>
  <div className="missing-status" role="status">{status}</div>
  {error&&<p className="missing-status" role="alert">{error}<br/>Bot চালু আছে কি না এবং Local Bridge (8791) পরীক্ষা করুন।</p>}
  {matched&&<div className="missing-result">
   <p><strong>Application:</strong> {matched.shortId||'—'}</p><p><strong>নাম:</strong> {matched.name||'—'}</p><p><strong>জন্ম তারিখ:</strong> {matched.birthDate||'—'}</p><p><strong>Session state:</strong> {matched.state||'—'}</p><p><strong>Phone:</strong> {matched.phone||'ফোনের অপেক্ষায়'}</p><p><strong>OTP:</strong> {matched.receivedOtp||'অপেক্ষমাণ'}</p><p><strong>Waiting applications:</strong> {waitingCount}</p>
  </div>}
  {!matched&&sessions.length>0&&<div className="missing-result"><p><strong>JSON-এর আবেদন:</strong> {person.firstNameBn||''} {person.lastNameBn||''}</p><p><strong>জন্ম তারিখ:</strong> {expectedDob||'—'}</p><p><strong>Bot-এর বর্তমান আবেদন:</strong> {sessions[0]?.name||'—'} · {sessions[0]?.birthDate||'—'}</p><p><strong>Session ID:</strong> {sessions[0]?.shortId||'—'}</p></div>}
  <small className="missing-warning">নাম ও জন্মতারিখ exact match না হলে এই panel session-টিকে সংশ্লিষ্ট আবেদন হিসেবে দেখাবে না। Phone/OTP control এখনও যুক্ত করা হয়নি; কোনো OTP request বা Submit স্বয়ংক্রিয়ভাবে পাঠানো হয় না।</small>
 </section>
}
export default MissingApplySteps;
