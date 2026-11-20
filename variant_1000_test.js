'use strict';
const assert = require('assert');
const Module = require('module');
const EventEmitter = require('events');
class FakeClient extends EventEmitter { initialize(){return Promise.resolve();} }
const orig = Module._load;
Module._load = function(request,...args){
  if(request==='whatsapp-web.js') return {Client:FakeClient,LocalAuth:class{},Message:class{},MessageMedia:class{}};
  if(request==='qrcode-terminal') return {generate(){}};
  return orig.call(this,request,...args);
};
const {extractApplicationNumber,extractBirthDate,extractName,findOffice}=require('./index.js');
const app='264532781';
const names=['Hasan','MST NASIMA','মোঃ জিহাদ মিয়া','MD FOYSAL','রহিম উদ্দিন','S M RAHMAN','মোঃ আলাউদ্দিন','Jannatul Ferdous','শামীমা আক্তার','Md. Rifat'];
const appLines=[
  `আবেদন নম্বর: ${app}`,`আবেদনপত্র নম্বর : ${app}`,`আবেদন নং ${app}`,`আবেদন নাম্বারঃ ${app}`,`Application Number: ${app}`,`Application No-${app}`,`application id ${app}`,`আবেদন আইডি = ${app}`,`নম্বর: ${app}`,`${app}`
];
const dateLines=['01/01/2000','1/1/2000','01-01-2000','1-1-2000','2000-01-01','2000/01/01','01.01.2000','১/১/২০০০','০১ ডিসেম্বর -২০০০','1 December 2000'];
const nameLines=n=>[`নাম: ${n}`,`নামঃ ${n}`,`Name: ${n}`,`NAME - ${n}`,`${n}`,`নাম বাংলায়: ${n}`,`নিজের নাম: ${n}`,`child's name: ${n}`,`নাম = ${n}`,`${n}`];
let count=0;
for(let i=0;i<10;i++) for(let j=0;j<10;j++) for(let k=0;k<10;k++){
  const text=`${appLines[i]}\n${nameLines(names[j])[k]}\n${dateLines[(i+j+k)%10]}\nZon-03`;
  assert.strictEqual(extractApplicationNumber(text),app,`application ${count+1}`);
  assert.ok(extractBirthDate(text),`DOB ${count+1}: ${text}`);
  assert.ok(extractName(text),`Name ${count+1}: ${text}`);
  assert.ok(findOffice(text,{allowShort:true}),`Office ${count+1}`);
  count++;
}
// Exact reported real-world case
assert.strictEqual(extractBirthDate('MST NASIMA\nzon-03\n০১ ডিসেম্বর -২০০০'),'01/12/2000');
assert.strictEqual(extractName('MST NASIMA\nzon-03\n০১ ডিসেম্বর -২০০০'),'MST NASIMA');
assert.strictEqual(findOffice('MST NASIMA\nzon-03\n০১ ডিসেম্বর -২০০০',{allowShort:true}).id,'ZON_03');
console.log(`PASS: ${count} generated Application/Name/DOB/Office variants`);
console.log('PASS: exact MST NASIMA + zon-03 + ০১ ডিসেম্বর -২০০০');
console.log('ALL 1000 VARIANT TESTS PASS');
