const assert = require('assert/strict');
const bridge = require('./unified_platform_bridge');

async function run() {
  assert.equal(bridge.normalizePhone('01700000000'), '+8801700000000');
  assert.equal(bridge.normalizePhone('+8801700000000'), '+8801700000000');
  assert.equal(bridge.normalizePhone('01900000000'), '+8801900000000');
  assert.equal(bridge.normalizePhone('12345'), '');

  const transport = { lidToPhone: new Map([['12345@lid','8801700000000']]) };
  assert.equal(bridge.phoneFromMessage({ raw:{key:{remoteJid:'12345@lid'}} }, transport), '+8801700000000');
  assert.equal(bridge.phoneFromMessage({ raw:{key:{remoteJid:'120@g.us',participantAlt:'8801700000000@s.whatsapp.net'}} }, transport), '+8801700000000');

  let sent = [];
  let marked = [];
  const fetchImpl = async (url, options={}) => {
    if (url.endsWith('/api/internal/bot/resolve-user')) {
      const body=JSON.parse(options.body);
      assert.equal(body.phone,'+8801700000000');
      return {ok:true,json:async()=>({registered:true,user:{id:1,phone:body.phone}})};
    }
    if (url.endsWith('/api/internal/otp/queue')) {
      return {ok:true,json:async()=>({items:[{id:'otp-test-1',phone:'+8801700000000',code:'123456',expires_at:Math.floor(Date.now()/1000)+120}]})};
    }
    if (url.endsWith('/api/internal/bot/otp-sent')) {
      marked.push(JSON.parse(options.body).id);
      return {ok:true,json:async()=>({ok:true})};
    }
    throw new Error('Unexpected URL '+url);
  };
  const identity=await bridge.resolveMessageIdentity({raw:{key:{remoteJidAlt:'8801700000000@s.whatsapp.net'}}},transport,{key:'test',fetchImpl});
  assert.equal(identity.registered,true);
  const stop=bridge.startOtpDelivery({
    sock:{},
    sendMessage:async(jid,text)=>{sent.push({jid,text});}
  },{baseUrl:'http://unit.test',key:'test',fetchImpl,intervalMs:60000});
  await new Promise(resolve=>setTimeout(resolve,80));
  stop();
  assert.equal(sent.length,1);
  assert.equal(sent[0].jid,'8801700000000@s.whatsapp.net');
  assert.match(sent[0].text,/123456/);
  assert.deepEqual(marked,['otp-test-1']);
  console.log('PASS: phone normalization, WhatsApp JID/LID resolution, central account lookup, OTP delivery and delivery acknowledgement');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
