const fs = require('fs');
const path = require('path');
const os = require('os');

// Data lives outside the extracted application folder so installing a new ZIP
// does not replace customer mappings, counts, rules, cases or pending work.
const DATA_DIR = path.resolve(process.env.BOT_DATA_DIR || path.join(os.homedir(), '.whatsapp-forward-bot-data'));
function ensureDir(){ fs.mkdirSync(DATA_DIR,{recursive:true}); }
function dataPath(name){ ensureDir(); return path.join(DATA_DIR, name); }
function migrateFile(name){
  ensureDir();
  const dest=dataPath(name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  if(fs.existsSync(dest)) return dest;
  const src=path.resolve(__dirname,name);
  try { if(fs.existsSync(src)) fs.copyFileSync(src,dest); } catch(e){ console.log('⚠️ Data migration skipped →',name,e.message); }
  return dest;
}
function migrateDir(name){
  ensureDir();
  const dest=dataPath(name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  if(fs.existsSync(dest)) return dest;
  const src=path.resolve(__dirname,name);
  try { if(fs.existsSync(src)) fs.cpSync(src,dest,{recursive:true}); else fs.mkdirSync(dest,{recursive:true}); } catch(e){ fs.mkdirSync(dest,{recursive:true}); console.log('⚠️ Data directory migration skipped →',name,e.message); }
  return dest;
}
module.exports={DATA_DIR,dataPath,migrateFile,migrateDir};
