const fs = require('fs');
const path = require('path');

class IdentityCounts {
  constructor(file = 'identity_counts.json') {
    this.file = path.resolve(__dirname, file);
    this.days = new Map();
    this.load();
  }
  day() { return new Date().toLocaleDateString('en-CA', {timeZone:'Asia/Dhaka'}); }
  key(type, id, extra='') { return `${type}:${String(id||'').trim()}:${String(extra||'').trim()}`; }
  increment(type, id, extra='') {
    const day = this.day();
    const data = this.days.get(day) || { counts:{}, updatedAt:Date.now() };
    const k = this.key(type,id,extra);
    data.counts[k] = Number(data.counts[k]||0)+1;
    data.updatedAt = Date.now();
    this.days.set(day,data); this.save();
    return data.counts[k];
  }
  get(type,id,extra='') { return (this.days.get(this.day())?.counts?.[this.key(type,id,extra)]) || 0; }
  load() { try { if (fs.existsSync(this.file)) { const d=JSON.parse(fs.readFileSync(this.file,'utf8')); for (const [k,v] of Object.entries(d.days||{})) this.days.set(k,v); } } catch(e) { console.log('⚠️ Identity count load:',e.message); } }
  save() { try { const days={}; for(const [k,v] of this.days) days[k]=v; fs.writeFileSync(this.file,JSON.stringify({days},null,2),'utf8'); } catch(e) { console.log('⚠️ Identity count save:',e.message); } }
}
module.exports = { IdentityCounts };
