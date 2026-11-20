'use strict';

const months = {january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};
const digits = {'০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9'};

function parseParentCertificateText(raw) {
  const text=String(raw||'').replace(/[০-৯]/g,c=>digits[c]);
  const lines=text.split(/\r?\n/);
  const brns=new Set(), dates=new Set();
  const addDate=(day,month,year)=>{
    const d=Number(day),m=Number(month),y=Number(year);
    const date=new Date(Date.UTC(y,m-1,d));
    if(y>=1800&&y<=new Date().getUTCFullYear()&&date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d)
      dates.add(`${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')}/${y}`);
  };
  for(let index=0;index<lines.length;index++){
    const line=lines[index];
    const brnLabel=/birth\s*registration\s*(?:number|no\.?|#)?|\bbrn\b|জন্ম\s*নিবন্ধন/i.test(line);
    const dobLabel=/date\s*of\s*birth|birth\s*date|\bdob\b|জন্ম\s*তারিখ|জন্মতারিখ/i.test(line);
    // Verification pages put the labels in a header row and values below it.
    const next=lines[index+1]||'';
    const valueLine=brnLabel||dobLabel?line+' '+next:line;
    if(brnLabel){
      for(const match of valueLine.matchAll(/(?<!\d)(?:\d[\s-]*){17}(?!\d)/g)){
        const n=match[0].replace(/\D/g,'');
        if(n.length===17&&Number(n.slice(0,4))>=1800&&Number(n.slice(0,4))<=new Date().getUTCFullYear())brns.add(n);
      }
    }
    if(!dobLabel)continue;
    for(const match of valueLine.matchAll(/\b(\d{1,2})\s*[-/. ]\s*(\d{1,2})\s*[-/. ]\s*(\d{4})\b/g))addDate(match[1],match[2],match[3]);
    for(const match of valueLine.matchAll(/\b(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\b/g))addDate(match[3],match[2],match[1]);
    for(const match of valueLine.matchAll(/\b(\d{1,2})\s*[-,. ]*\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s*[-,. ]*\s*(\d{4})\b/gi))addDate(match[1],months[match[2].toLowerCase()],match[3]);
  }
  const pairs=[];
  for(const brn of brns)for(const dob of dates)if(brn.slice(0,4)===dob.slice(-4))pairs.push({brn,birthDate:dob});
  return pairs.length===1?pairs[0]:null;
}

function parentRoleFromCaption(caption){
  const value=String(caption||'').trim();
  if(/^(পিতা|বাবা|father)(?:\b|\s|$)/i.test(value))return 'father';
  if(/^(মাতা|মা|mother)(?:\b|\s|$)/i.test(value))return 'mother';
  return null;
}

module.exports={parseParentCertificateText,parentRoleFromCaption};
