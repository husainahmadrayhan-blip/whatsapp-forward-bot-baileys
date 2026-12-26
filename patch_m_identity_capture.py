from pathlib import Path
import shutil,datetime
p=Path(r"C:\projacts\whatsapp-forward-bot-baileys\index.js")
s=p.read_text(encoding="utf-8")
backup=p.with_name("index.js.pre-m-phone-"+datetime.datetime.now().strftime("%Y%m%d-%H%M%S")+".bak")
shutil.copy2(p,backup)
old="""async function finishMGeneration(session, target){
  const billingMessage={from:String(target||session?.key||'')};
"""
new="""async function finishMGeneration(session, target){
  // Capture the verified WhatsApp phone at /m command entry. The delivery JID
  // may be a WhatsApp LID, which is not itself a phone number and can change.
  const billingMessage={from:String(session?.whatsappPhone||target||session?.key||'')};
"""
if old not in s: raise SystemExit("finishMGeneration billing anchor missing")
s=s.replace(old,new,1)
old2="""  if(/^\\/m(?:\\s|$)/i.test(rawText)){
    await sendMText(rawJid || chatJid, '⏳ /m কমান্ড পেয়েছি। ফরম্যাট/ইনপুট যাচাই করছি...');
"""
new2="""  if(/^\\/m(?:\\s|$)/i.test(rawText)){
    const senderIdentity=await unifiedPlatformBridge.resolveMessageIdentity(m,client).catch(error=>{console.warn('[M WALLET IDENTITY CAPTURE]',error?.message||error);return null;});
    const senderPhone=senderIdentity?.phone||centralPhoneFromJid(rawJid||chatJid);
    await sendMText(rawJid || chatJid, '⏳ /m কমান্ড পেয়েছি। ফরম্যাট/ইনপুট যাচাই করছি...');
"""
if old2 not in s: raise SystemExit("/m command entry anchor missing")
s=s.replace(old2,new2,1)
old3="""      chatJid: rawJid || chatJid,
      step: q ? 'await_brn' : 'await_format',
"""
new3="""      chatJid: rawJid || chatJid,
      whatsappPhone: senderPhone || '',
      step: q ? 'await_brn' : 'await_format',
"""
if old3 not in s: raise SystemExit("m session object anchor missing")
s=s.replace(old3,new3,1)
p.write_text(s,encoding="utf-8")
print("PATCHED: /m stores normalized WhatsApp identity on session; backup:",backup)
