
const fs = require("fs");
const path = require("path");
const root = process.cwd();
const files = [];
function walk(d){
  for(const x of fs.readdirSync(d,{withFileTypes:true})){
    if(x.name==="node_modules" || x.name.startsWith(".")) continue;
    const p=path.join(d,x.name);
    if(x.isDirectory()) walk(p); else files.push(p);
  }
}
walk(root);
const js=files.find(x=>path.basename(x)==="index.js");
if(!js) throw new Error("index.js not found");
const s=fs.readFileSync(js,"utf8");
const checks=[
  ["serial customer text", s.includes("আজকের জমা")],
  ["document prompt", s.includes("ডকুমেন্টস দিন")],
  ["OTP monitor ID 265545630904405@lid", fs.readFileSync(path.join(root,"config.js"),"utf8").includes("265545630904405@lid")],
  ["serial customer message implementation", s.includes("আজকের জমা-${serial}")],
];
for(const [n,ok] of checks){
  console.log((ok?"PASS":"FAIL")+" → "+n);
  if(!ok) process.exitCode=1;
}
