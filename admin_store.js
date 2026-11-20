const fs = require('fs');
const path = require('path');
const FILE = path.resolve(__dirname, 'admin-data.json');
function load(){ for(const f of [FILE,FILE+'.bak']){try{const d=JSON.parse(fs.readFileSync(f,'utf8'));if(d&&Array.isArray(d.customers))return d;}catch(e){if(fs.existsSync(f))console.error('[ADMIN DB READ ERROR]',f,e.message)}}return {customers:[],customerMappings:[],rates:{zones:{},customers:{}},counts:{},orderList:[],noticeBoard:[],ruleOverrides:{}};}
function save(d){const tmp=FILE+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(d,null,2),'utf8');if(fs.existsSync(FILE))fs.copyFileSync(FILE,FILE+'.bak');fs.renameSync(tmp,FILE);}
function ensure(){ const d=load(); d.customers ||= []; d.customerMappings ||= []; d.rates ||= {zones:{},customers:{}}; d.counts ||= {}; d.orderList ||= []; d.noticeBoard ||= []; d.ruleOverrides ||= {}; return d; }
module.exports={FILE,load,save,ensure};
