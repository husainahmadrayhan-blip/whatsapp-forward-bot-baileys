'use strict';
const assert=require('assert'),http=require('http'),path=require('path');
const {PlaywrightSessionManager}=require('./direct-apply-playwright-manager.cjs');
(async()=>{
 const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html><head><title>Local Playwright Test</title></head><body><form><input name="test" value="ok"></form></body></html>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const mgr=new PlaywrightSessionManager({headless:true,contentScript:path.join(__dirname,'playwright','content.js'),maxSessions:1});
 try{const view=await mgr.create({applicationId:'local-playwright-test',data:null,url:'http://127.0.0.1:'+server.address().port+'/mock'});assert.strictEqual(view.status,'ready');assert(view.url.includes('127.0.0.1'));const status=mgr.view(mgr.require('local-playwright-test'));assert.strictEqual(status.status,'ready');assert.strictEqual(status.applicationId,'local-playwright-test');assert.strictEqual(await mgr.require('local-playwright-test').page.title(),'Local Playwright Test');await mgr.close('local-playwright-test');assert.strictEqual(mgr.sessions.has('local-playwright-test'),false);console.log('PASS: copied Playwright manager launches isolated headless browser, navigates local mock, reads status, and closes cleanly.');console.log('SAFE: localhost mock only; no BDRIS page opened or application submitted.');}finally{await mgr.shutdown();server.close();server.closeAllConnections?.();}
})().catch(e=>{console.error(e);process.exit(1);});
