'use strict';
const {normalizeBirthDate}=require('./office_matcher');
const DATE=/(?:\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/g;
const BIRTH=/date\s*of\s*birth|det\s*of\s*brt|birth\s*date|জন্ম\s*তারিখ|জন্মতারিখ/i;
const EXCLUDE=/issue\s*date|date\s*of\s*issue|registration\s*date|date\s*of\s*registration|নিবন্ধনের\s*তারিখ|ইস্যু\s*তারিখ|প্রদানের\s*তারিখ/i;
function extract(lines){
 const rows=(lines||[]).map(x=>String(x||''));const text=rows.join('\n');
 const brns=[...text.matchAll(/(?<!\d)(\d{17})(?!\d)/g)].map(m=>m[1]);
 const years=[...new Set(brns.map(n=>Number(n.slice(0,4))).filter(y=>y>=1900&&y<=new Date().getFullYear()))];
 const candidates=[];
 for(let i=0;i<rows.length;i++){
  const row=rows[i];if(EXCLUDE.test(row))continue;
  const birth=BIRTH.test(row)|| (i>0&&BIRTH.test(rows[i-1])&&!EXCLUDE.test(rows[i-1]));
  for(const m of row.matchAll(DATE)){
   const dob=normalizeBirthDate(m[0]);if(!dob)continue;
   const year=Number(dob.slice(0,4));
   if(years.length&&!years.includes(year))continue;
   candidates.push({dob,labeled:birth,index:i});
  }
 }
 const labeled=[...new Set(candidates.filter(c=>c.labeled).map(c=>c.dob))];
 if(labeled.length===1)return {dob:labeled[0],reason:'birth-label',brnYears:years};
 if(labeled.length>1)return {dob:null,reason:'ambiguous-birth-label',brnYears:years};
 const all=[...new Set(candidates.map(c=>c.dob))];
 if(all.length===1&&years.length===1)return {dob:all[0],reason:'unique-date-brn-year',brnYears:years};
 return {dob:null,reason:all.length?'ambiguous-or-unlabeled':'no-safe-dob',brnYears:years};
}
module.exports={extract};
