const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const EventEmitter = require('events');

class FakeClient extends EventEmitter {
  constructor(){super();}
  initialize(){return Promise.resolve();}
  async getState(){return 'CONNECTED';}
  async sendMessage(){return {id:{_serialized:'x'}};}
}
class FakeLocalAuth { constructor(){} }
class FakeMessage { constructor(client,data){this._patch(data)} _patch(data){Object.assign(this,data);return this;} }
const fakeWweb={Client:FakeClient,LocalAuth:FakeLocalAuth,Message:FakeMessage,MessageMedia:class MessageMedia{constructor(m,d,f,s){this.mimetype=m;this.data=d;this.filename=f;this.filesize=s;}}};
const original=Module._load;
Module._load=function(request,...args){
  if(request==='whatsapp-web.js') return fakeWweb;
  if(request==='qrcode-terminal') return {generate(){}};
  return original.call(this,request,...args);
};
const {extractApplicationNumber,extractBirthDate,extractName,findOffice,isBirthRegistrationFormat}=require('./index.js');
const config=require('./config');
const corpus=JSON.parse(fs.readFileSync('./message_input_corpus_100x2.json','utf8'));

for(const c of corpus.applicationCases){
  assert.strictEqual(extractApplicationNumber(c.text),c.expectedApplicationNumber,`Application case ${c.id}`);
  assert.ok(extractBirthDate(c.text),`DOB case ${c.id}`);
  assert.ok(extractName(c.text),`Name case ${c.id}`);
  assert.ok(findOffice(c.expectedOfficeHint),`Office case ${c.id}`);
}
for(const c of corpus.formatCases){
  assert.strictEqual(isBirthRegistrationFormat(c.text),true,`Format case ${c.id}`);
}
console.log('PASS: 100 Application input variants');
console.log('PASS: 100 Format input variants');
console.log('ALL 200 VARIANT CASES PASS');
