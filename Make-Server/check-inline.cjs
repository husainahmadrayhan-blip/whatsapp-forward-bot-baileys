const fs=require('fs'),vm=require('vm');
const html=fs.readFileSync(process.argv[2],'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).filter(x=>x.trim());
let ok=0,fail=[];
for(let i=0;i<scripts.length;i++){try{new vm.Script(scripts[i],{filename:'inline-'+i+'.js'});ok++;}catch(e){fail.push({i,error:e.message});}}
console.log(JSON.stringify({scripts:scripts.length,syntaxOk:ok,failures:fail.slice(0,8)},null,2));
if(fail.length)process.exit(1);
