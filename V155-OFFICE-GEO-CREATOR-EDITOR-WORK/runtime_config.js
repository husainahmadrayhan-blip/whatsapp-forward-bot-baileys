const fs = require('fs');
const path = require('path');
const file = path.resolve(__dirname, 'runtime-overrides.json');

function clone(v){ return v === undefined ? v : JSON.parse(JSON.stringify(v)); }
function deepMerge(target, source){
  if (!source || typeof source !== 'object') return target;
  for (const [k,v] of Object.entries(source)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) deepMerge(target[k], v);
    else target[k] = clone(v);
  }
  return target;
}
function load(){
  for(const candidate of [file,file+'.bak']){
    try{
      const data=JSON.parse(fs.readFileSync(candidate,'utf8'));
      if(data && typeof data==='object' && !Array.isArray(data))return data;
      throw new Error('Settings must be an object');
    }catch(error){if(fs.existsSync(candidate))console.error('[SETTINGS READ ERROR]',candidate,error.message);}
  }
  if(fs.existsSync(file)||fs.existsSync(file+'.bak'))throw new Error('Saved settings unreadable; restore backup before saving.');
  return {};
}
function save(overrides){
  const json=JSON.stringify(overrides,null,2);
  const tmp=file+'.tmp-'+process.pid;
  fs.writeFileSync(tmp,json,'utf8');
  // Keep the latest successful state in both files; corrupt main must never overwrite backup.
  fs.renameSync(tmp,file);
  const backupTmp=file+'.bak.tmp-'+process.pid;
  fs.writeFileSync(backupTmp,json,'utf8');
  fs.renameSync(backupTmp,file+'.bak');
}
function setPath(root, pathString, value){
  const parts = String(pathString).split('.').filter(Boolean); let cur=root;
  for(let i=0;i<parts.length-1;i++){ if(!cur[parts[i]] || typeof cur[parts[i]]!=='object') cur[parts[i]]={}; cur=cur[parts[i]]; }
  cur[parts[parts.length-1]]=value;
}
module.exports={file,deepMerge,load,save,setPath};
