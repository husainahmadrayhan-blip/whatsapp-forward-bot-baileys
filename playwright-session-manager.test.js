'use strict';
const assert=require('assert');
const {PlaywrightSessionManager}=require('./playwright-session-manager');
(async()=>{
 const m=new PlaywrightSessionManager({headless:true});
 assert.equal(m.sessions.size,0);
 assert.throws(()=>m.require('missing'),/APPLICATION_SESSION_NOT_FOUND/);
 assert.equal(m.maxSessions>=1,true);
 await m.shutdown();
 console.log('Playwright session manager unit smoke test passed');
})().catch(e=>{console.error(e);process.exit(1)});
