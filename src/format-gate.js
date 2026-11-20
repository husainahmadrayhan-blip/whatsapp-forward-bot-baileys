'use strict';
// Deterministic Strong-Regex Format gate based on the supplied DOB/Father/Mother
// label specification. No AI classification or heuristic line-count acceptance.
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const MONTHS = {
  january:1, jan:1, february:2, feb:2, march:3, mar:3, april:4, apr:4,
  may:5, june:6, jun:6, july:7, jul:7, august:8, aug:8,
  september:9, sep:9, sept:9, october:10, oct:10, november:11, nov:11,
  december:12, dec:12,
  জানুয়ারি:1, জানুয়ারি:1, ফেব্রুয়ারি:2, ফেব্রুয়ারি:2, মার্চ:3, এপ্রিল:4,
  মে:5, জুন:6, জুলাই:7, আগস্ট:8, সেপ্টেম্বর:9, অক্টোবর:10, নভেম্বর:11, ডিসেম্বর:12
};
const DOB_LABEL = /(?:জন্ম\s*তারিখ|জন্মতারিখ|জন্ম\s*তাং|জন্মের\s*তারিখ|জন্মের\s*তাং|জন্ম\s*[:ঃ]|জন্ম\s*সাল|\bdate\s*of\s*birth\b|\bdate\s*:\s*of\s*birth\b|\bbirth\s*date\b|\bbirthdate\b|\bbirth\b|\bd\.?o\.?b\.?\b|\bdob\b|person\s*birth\s*date|date\s*off\s*birth|dste\s*of\s*birth)/iu;
const APPLICANT_NAME = /(?:^|[★♦️*\s])(?:নাম(?:\s*বাংলায়|\s*বাংলায়)?|applicant\s*name|name\s*\(bangla\)|name|নাম\s*ইংরেজিতে)\s*[:ঃ-]/iu;
const FATHER_HEADER = /(?:পিতার\s*(?:তথ্য|নাম|জন্ম)|পিতার\s*[,ঃ:]|পিতা\s*[:ঃ]|বাবার\s*নাম|father(?:'s)?\s*(?:name|dob|date\s*of\s*birth)|father\s*[:：-]|farhers\s*name|dath\s*ers\s*name|FATHER's\s*ENGLISH|♦+\s*পিতার)/iu;
const MOTHER_HEADER = /(?:মাতার\s*(?:তথ্য|নাম|জন্ম)|মাতার\s*[,ঃ:]|মাতা\s*[:ঃ]|মায়ের\s*নাম|mother(?:'s)?\s*(?:name|dob|date\s*of\s*birth)|mother\s*[:：-]|MOTHER's\s*NAME\s*ENGLI|♦+\s*মাতার)/iu;
const FATHER_NAME = /(?:পিতার\s*নাম|বাবার\s*নাম|father(?:'s)?\s*name|father\s*name|fathers\s*name|farhers\s*name|dath\s*ers\s*name|FATHER's\s*ENGLISH|পিতার\s*তথ্য)/iu;
const MOTHER_NAME = /(?:মাতার\s*নাম|মায়ের\s*নাম|mother(?:'s)?\s*name|mother\s*name|mothers\s*name|MOTHER's\s*NAME\s*ENGLI|মাতার\s*তথ্য)/iu;
function norm(s){return String(s||'').replace(/[০-৯]/g,c=>String(BN_DIGITS.indexOf(c))).replace(/[★♦️◾🎂📅*]/gu,' ').replace(/[：]/gu,':').replace(/\s+/gu,' ').trim();}
function validDate(d,m,y){if(y<1800||y>2100||m<1||m>12||d<1)return false;const dt=new Date(Date.UTC(y,m-1,d));return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d;}
function dateCandidates(line){
  const s=norm(line), out=[]; let m;
  const add=(d,mo,y,raw,kind)=>{d=Number(d);mo=Number(mo);y=Number(y);if(y<100)y+=y>=50?1900:2000;if(validDate(d,mo,y))out.push({value:`${String(d).padStart(2,'0')}-${String(mo).padStart(2,'0')}-${y}`,raw,kind});};
  const numeric=/(\d{1,4})\s*([./-]{1,3})\s*(\d{1,2})\s*\2\s*(\d{2,4})/gu;
  while((m=numeric.exec(s))){const a=Number(m[1]),b=Number(m[3]),c=Number(m[4]);if(m[1].length===4){if(validDate(c,b,a))out.push({value:`${String(c).padStart(2,'0')}-${String(b).padStart(2,'0')}-${a}`,raw:m[0],kind:'YMD'});}else{const y=c<100?(c>=50?1900+c:2000+c):c;if(validDate(a,b,y))out.push({value:`${String(a).padStart(2,'0')}-${String(b).padStart(2,'0')}-${y}`,raw:m[0],kind:'DMY'});else if(validDate(b,a,y))out.push({value:`${String(b).padStart(2,'0')}-${String(a).padStart(2,'0')}-${y}`,raw:m[0],kind:'MDY'});}}
  const monthName=/(\d{1,2})\s*[- ]?([A-Za-z]+|জানুয়ারি|জানুয়ারি|ফেব্রুয়ারি|ফেব্রুয়ারি|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর)[, -]+(\d{4})/giu;
  while((m=monthName.exec(s))){const mo=MONTHS[m[2].toLowerCase()];if(mo)add(m[1],mo,m[3],m[0],'named-month');}
  const monthFirst=/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/giu;
  while((m=monthFirst.exec(s))){const mo=MONTHS[m[1].toLowerCase()];if(mo)add(m[2],mo,m[3],m[0],'month-first');}
  // Eight digits are accepted only when DDMMYYYY is valid and the DOB context is explicit.
  const compact=/(?:^|\D)(\d{8})(?:$|\D)/gu;
  while((m=compact.exec(s))){const v=m[1];add(v.slice(0,2),v.slice(2,4),v.slice(4),v,'compact-DDMMYYYY');}
  return out;
}
function firstLine(lines, re, from=0, to=lines.length){for(let i=from;i<to;i++)if(re.test(lines[i]))return i;return -1;}
function jsonCheck(raw){try{const j=JSON.parse(raw);const root=j.data||j;const p=root.person||root.applicant||root;const f=root.father||root.fathers||p.father||{};const m=root.mother||root.mothers||p.mother||{};const dob=p.birthDate||p.dateOfBirth||p.date_of_birth||p.dob||p.DOB||'';const pn=p.nameBn||p.nameEn||p.name||p.fullName||[p.firstNameBn,p.lastNameBn].filter(Boolean).join(' ')||[p.firstNameEn,p.lastNameEn].filter(Boolean).join(' ');const fn=f.nameBn||f.nameEn||f.name||[f.firstNameBn,f.lastNameBn].filter(Boolean).join(' ')||[f.firstNameEn,f.lastNameEn].filter(Boolean).join(' ');const mn=m.nameBn||m.nameEn||m.name||[m.firstNameBn,m.lastNameBn].filter(Boolean).join(' ')||[m.firstNameEn,m.lastNameEn].filter(Boolean).join(' ');const date=dateCandidates(String(dob))[0];if(date)return {isFormat:true,dobRaw:date.value,reason:'strong-regex-dob-json',matched:{applicantName:!!pn,fatherName:!!fn,motherName:!!mn,dob:true}};return null;}catch(_){return null;}}
function classify(value){
  const raw=String(value||'').trim();
  if(!raw)return {isFormat:false,dobRaw:null,reason:'empty'};
  const json=jsonCheck(raw);
  if(json)return json;
  const lines=raw.split(/\r?\n/u).map(norm).filter(Boolean);
  const fatherAt=firstLine(lines,FATHER_HEADER), motherAt=firstLine(lines,MOTHER_HEADER);
  const applicantEnd=Math.min(...[fatherAt,motherAt].filter(x=>x>=0).concat([lines.length]));
  // Format intake is intentionally DOB-only. Applicant/father/mother names are
  // NOT mandatory. Do not treat parent DOBs, office dates or timestamps as applicant DOB.
  let dob=null, parentSection=false;
  for(let i=0;i<lines.length;i++){
    if(FATHER_HEADER.test(lines[i])||MOTHER_HEADER.test(lines[i])){parentSection=true;continue;}
    if(parentSection)continue;
    const hasDobLabel=/(?:জন্ম\s*তারিখ|জন্মতারিখ|জন্ম\s*তাং|জন্মের\s*তারিখ|\bdate\s*of\s*birth\b|\bbirth\s*date\b|\bbirthdate\b|\bdob\b|\bd\.?o\.?b\.?\b)/iu.test(lines[i]);
    const vals=dateCandidates(lines[i]);
    if(vals.length&&hasDobLabel){dob=vals[0];break;}
    // Label and date may be on adjacent lines.
    if(hasDobLabel&&i+1<lines.length&&!FATHER_HEADER.test(lines[i+1])&&!MOTHER_HEADER.test(lines[i+1])){
      const next=dateCandidates(lines[i+1]);if(next.length){dob=next[0];break;}
    }
  }
  if(!dob){
    const inline=raw.match(/(?:DOB|Date\\s*of\\s*Birth|জন্ম\\s*তারিখ|জন্মতারিখ)\\s*[:：-]?\\s*([^\\r\\n]+)/iu);
    if(inline){const vals=dateCandidates(inline[1]);if(vals.length)dob=vals[0];}
  }
  if(!dob)return {isFormat:false,dobRaw:null,reason:'strong-regex-missing:valid-applicant-DOB',matched:{dob:false}};
  return {isFormat:true,dobRaw:dob.value,reason:'strong-regex-dob-match',matched:{dob:true},dateKind:dob.kind};
}
function mightBeFormat(value){return classify(value).isFormat;}
module.exports={mightBeFormat,classify,normalize:norm,dateCandidates};
