const fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const source=fs.readFileSync(path.join(__dirname,'V153-Engine','src','react-application.js'),'utf8');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v337-install-'));fs.mkdirSync(path.join(dir,'src'));fs.mkdirSync(path.join(dir,'react-parser'));
const version=source.match(/const EMBEDDED_PARSER_VERSION='([^']+)'/)[1];let health;
const c={require,fs,path,__dirname:path.join(dir,'src'),process,EMBEDDED_PARSER_VERSION:version,AbortSignal,fetch:async()=>({ok:true,json:async()=>health})};vm.createContext(c);vm.runInContext(source.slice(source.indexOf('function isPublicReviewTunnelOrigin('),source.indexOf('function freeLocalPort(')),c);
(async()=>{try{
 const id=c.parserInstallationId();health={ok:true,version,installationId:id};assert(await c.probe('http://127.0.0.1:62529'));
 health={ok:true,version,installationId:'other-folder'};assert.equal(await c.probe('http://127.0.0.1:62529'),false);
 health={ok:true,version};assert.equal(await c.probe('http://127.0.0.1:62529'),false);
 health={ok:true,version:'old',installationId:id};assert.equal(await c.probe('http://127.0.0.1:62529'),true);
 console.log('PASS: same-installation parser accepted across compatible version labels; foreign/missing-identity servers rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
