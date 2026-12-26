'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'ocr-usage-daily.json');
const TZ = 'Asia/Dhaka';
function dayKey(ts=Date.now()) { return new Date(ts).toLocaleDateString('en-CA', { timeZone: TZ }); }
function blank(day) {
  return { day, imageJobs: 0, aiImageJobs: 0, aiSuccess: 0, aiFailed: 0, aiModelAttempts: 0,
    localAttempts: 0, localSuccess: 0, localFailed: 0, extractionSuccess:0, extractionFailed:0, byMethod:{}, byModel: {}, byTask: {}, updatedAt: Date.now() };
}
function load() {
  try { const x = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (x && x.days && typeof x.days === 'object') return x; } catch (_) {}
  return { version: 1, days: {} };
}
function mutate(fn) {
  const data = load(); const day = dayKey(); const row = data.days[day] || (data.days[day] = blank(day));
  fn(row); row.updatedAt = Date.now();
  const keys = Object.keys(data.days).sort(); for (const k of keys.slice(0, Math.max(0, keys.length - 45))) delete data.days[k];
  const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, FILE);
  return row;
}
function taskName(task) { return String(task || 'unknown').slice(0, 80); }
function recordImageJob(task, imageCount=1) {
  return mutate(r => { const n = Math.max(1, Number(imageCount) || 1); r.imageJobs += n; r.aiImageJobs += n; const t=taskName(task); r.byTask[t] ||= { images:0, success:0, failed:0 }; r.byTask[t].images += n; });
}
function recordAiAttempt({task, model, outcome}) {
  return mutate(r => {
    r.aiModelAttempts++;
    const m=String(model||'unknown'); r.byModel[m] ||= { attempts:0, success:0, failed:0, images:0 };
    r.byModel[m].attempts++; r.byModel[m].images++;
    if (outcome === 'success') r.byModel[m].success++;
    if (outcome === 'failed') r.byModel[m].failed++;
  });
}
function recordAiJobResult(task, outcome) {
  return mutate(r => { const t=taskName(task); r.byTask[t] ||= {images:0,success:0,failed:0}; if(outcome==='success') {r.aiSuccess++;r.byTask[t].success++;} else if(outcome==='failed') {r.aiFailed++;r.byTask[t].failed++;} });
}
function recordLocal(outcome, task='identity') {
  return mutate(r => { r.localAttempts++; if(outcome==='success')r.localSuccess++; else if(outcome==='failed')r.localFailed++; const t='local:'+taskName(task);r.byTask[t] ||= {images:0,success:0,failed:0};r.byTask[t].images++;if(outcome==='success')r.byTask[t].success++;if(outcome==='failed')r.byTask[t].failed++; });
}
function recordExtraction(outcome, method, task='identity') { return mutate(r => { const m=String(method||'unknown');r.byMethod[m] ||= {success:0,failed:0};if(outcome==='success'){r.extractionSuccess++;r.byMethod[m].success++;}else if(outcome==='failed'){r.extractionFailed++;r.byMethod[m].failed++;}const t=taskName(task);r.byTask[t] ||= {images:0,success:0,failed:0};if(outcome==='success')r.byTask[t].success++;if(outcome==='failed')r.byTask[t].failed++; }); }
function summary(period='day') {
  const data=load(), today=dayKey();
  const keys=Object.keys(data.days).sort();
  const chosen=period==='all'?keys:period==='7d'?keys.slice(-7):[today];
  const total=blank(chosen.at(-1)||today);
  for(const k of chosen){const r=data.days[k];if(!r)continue;
    for(const f of ['imageJobs','aiImageJobs','aiSuccess','aiFailed','aiModelAttempts','localAttempts','localSuccess','localFailed','extractionSuccess','extractionFailed'])total[f]+=Number(r[f]||0);
    for(const [m,v] of Object.entries(r.byMethod||{})){total.byMethod ||= {};total.byMethod[m] ||= {success:0,failed:0};for(const f of ['success','failed'])total.byMethod[m][f]+=Number(v[f]||0);}
    for(const [m,v] of Object.entries(r.byModel||{})){total.byModel[m] ||= {attempts:0,success:0,failed:0,images:0};for(const f of ['attempts','success','failed','images'])total.byModel[m][f]+=Number(v[f]||0);}
    for(const [t,v] of Object.entries(r.byTask||{})){total.byTask[t] ||= {images:0,success:0,failed:0};for(const f of ['images','success','failed'])total.byTask[t][f]+=Number(v[f]||0);}
  }
  return {period,date:today,totals:total,days:chosen.map(k=>data.days[k]).filter(Boolean)};
}
module.exports={recordImageJob,recordAiAttempt,recordAiJobResult,recordLocal,recordExtraction,summary,dayKey};
