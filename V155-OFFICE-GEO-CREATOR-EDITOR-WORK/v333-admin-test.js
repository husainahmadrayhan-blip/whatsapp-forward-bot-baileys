const fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm'),assert=require('assert/strict'),events=require('events');
const policy=require('./office_identity_policy'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'v333-admin-')),file=path.join(tmp,'runtime-overrides.json');
const runtime={load:()=>{try{return JSON.parse(fs.readFileSync(file))}catch{return {}}},save:o=>fs.writeFileSync(file,JSON.stringify(o))};
const customRequire=id=>id==='./runtime_config'?runtime:id==='./admin_store'?{}:id==='./delivery_accounting'?{}:id==='./office_identity_policy'?policy:require(id);
const processStub={env:{ADMIN_PORT:'0',ADMIN_HOST:'127.0.0.1'}};
function boot(config){const ctx={require:customRequire,__dirname:tmp,module:{exports:{}},process:processStub,console:{log(){},error(){}},URL,Date,Buffer,Set,Map};vm.createContext(ctx);vm.runInContext(fs.readFileSync('admin_server.js','utf8'),ctx);return ctx.module.exports.startAdminServer(config);}
(async()=>{let server;try{
 const config={OFFICES:{}};server=boot(config);await events.once(server,'listening');
 const post=async(route,body)=>{const r=await fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
 let r=await post('/api/office',{id:'NEW',name:'New Office',number:'01812345678',whatsappIds:['919191@lid','123450001@g.us']});assert.equal(r.status,200);assert.equal(config.OFFICES.NEW.number,'8801812345678');assert.equal(policy.officeFor(config,'8801812345678@s.whatsapp.net').id,'NEW');
 r=await post('/api/mapping',{sourceId:'120363418189243977@g.us',defaultOfficeId:'NEW'});assert.equal(r.status,200);assert(policy.mappedGroup(config,'120363418189243977@g.us'));
 r=await post('/api/office',{id:'BAD',number:'',whatsappIds:['@lid']});assert.equal(r.status,400);assert(!runtime.load().OFFICES.BAD);
 await new Promise(r=>server.close(r));server=boot(runtime.load());await events.once(server,'listening');
 const saved=runtime.load();assert.equal(policy.officeFor(saved,'919191@lid').id,'NEW');assert.equal(policy.officeFor(saved,'123450001@g.us').id,'NEW');assert.equal(policy.officeFor(saved,'8801812345678@c.us').id,'NEW');assert(!policy.officeFor(saved,'120363418189243977@g.us'));
 console.log('PASS: real Admin HTTP save Office+group/LID+auto mapping, immediate recognition, restart and invalid identity rejection.');
}finally{if(server?.listening)await new Promise(r=>server.close(r));fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
