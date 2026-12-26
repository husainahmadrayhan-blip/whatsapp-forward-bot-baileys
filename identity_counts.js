const fs = require('fs');
const path = require('path');

class IdentityCounts {
  constructor(file = 'identity_counts.json') {
    this.file = path.resolve(__dirname, file);
    this.days = new Map();
    this.load();
  }
  day() { return new Date(Date.now() - 3*60*60*1000).toLocaleDateString('en-CA', {timeZone:'Asia/Dhaka'}); }
  key(type, id, extra='') { return `${type}:${String(id||'').trim()}:${String(extra||'').trim()}`; }
  increment(type, id, extra='') {
    // V5.6 and the isolated V153 worker share this JSON ledger. Use an
    // exclusive lock and reload the latest snapshot before every increment
    // so concurrent processes cannot overwrite each other's counters.
    const lock = this.file + '.lock';
    let fd = null;
    for (let attempt=0; attempt<300; attempt++) {
      try { fd = fs.openSync(lock, 'wx'); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try { const stat=fs.statSync(lock); if(Date.now()-stat.mtimeMs>15000) fs.unlinkSync(lock); } catch (_) {}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
      }
    }
    if (fd === null) throw new Error('Identity counter lock timeout');
    try {
      try { const latest=JSON.parse(fs.readFileSync(this.file,'utf8')); for(const [dayKey,value] of Object.entries(latest.days||{})) this.days.set(dayKey,value); } catch (_) {}
      const day = this.day();
      const data = this.days.get(day) || { counts:{}, updatedAt:Date.now() };
      const k = this.key(type,id,extra);
      data.counts[k] = Number(data.counts[k]||0)+1;
      data.updatedAt = Date.now();
      this.days.set(day,data); this.save();
      return data.counts[k];
    } finally {
      try { fs.closeSync(fd); } catch (_) {}
      try { fs.unlinkSync(lock); } catch (_) {}
    }
  }
  get(type,id,extra='') { return (this.days.get(this.day())?.counts?.[this.key(type,id,extra)]) || 0; }
  getDailyPersistent(type,id,extra='') {
    try {
      if (fs.existsSync(this.file)) {
        const latest = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        for (const [dayKey, value] of Object.entries(latest.days || {})) this.days.set(dayKey, value);
      }
    } catch (_) {}
    const day = this.day();
    const k = this.key(type, id, extra);
    const n = Number(this.days.get(day)?.counts?.[k] || 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  incrementDailyPersistent(type,id,extra='') {
    const lock = this.file + '.lock';
    let fd = null;
    for (let attempt=0; attempt<300; attempt++) {
      try { fd = fs.openSync(lock, 'wx'); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try { const stat=fs.statSync(lock); if(Date.now()-stat.mtimeMs>15000) fs.unlinkSync(lock); } catch (_) {}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
      }
    }
    if (fd === null) throw new Error('Identity counter lock timeout');
    try {
      try {
        const latest = JSON.parse(fs.readFileSync(this.file,'utf8'));
        for(const [dayKey,value] of Object.entries(latest.days||{})) this.days.set(dayKey,value);
      } catch (_) {}
      const day = this.day();
      const k = this.key(type,id,extra);
      const data = this.days.get(day) || { counts:{}, updatedAt:Date.now() };
      const prevToday = Number(data.counts[k] || 0);
      const nextVal = (Number.isFinite(prevToday) && prevToday > 0 ? Math.floor(prevToday) : 0) + 1;
      data.counts[k] = nextVal;
      data.updatedAt = Date.now();
      this.days.set(day,data);
      this.save();
      return nextVal;
    } finally {
      try { fs.closeSync(fd); } catch (_) {}
      try { fs.unlinkSync(lock); } catch (_) {}
    }
  }
  load() { try { if (fs.existsSync(this.file)) { const d=JSON.parse(fs.readFileSync(this.file,'utf8')); for (const [k,v] of Object.entries(d.days||{})) this.days.set(k,v); } } catch(e) { console.log('⚠️ Identity count load:',e.message); } }
  save() { try { const days={}; for(const [k,v] of this.days) days[k]=v; fs.writeFileSync(this.file,JSON.stringify({days},null,2),'utf8'); } catch(e) { console.log('⚠️ Identity count save:',e.message); } }
}
module.exports = { IdentityCounts };
