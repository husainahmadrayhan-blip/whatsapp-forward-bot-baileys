const fs = require('fs');
const p = 'C:\\projacts\\whatsapp-forward-bot-baileys\\index.js';
let s = fs.readFileSync(p, 'utf8');

const target = `            if(!addressBn && inputClass==='FULL_FORMAT'){
                let choices=[];
                try { choices=await extractMakeAddressesByGemini(addressInput); }
                catch(e){
                    console.log('[MAKE FULL FORMAT] GEMINI_CALL_FAILED:',e.message);
                    await makeReply(message,'❌ ADDRESS_GEMINI_ERROR: Full Format ঠিকানা তৈরি হয়নি।\\nকারণ: '+String(e?.message||e)+'\\nGemini API Key/Quota/Network এবং CMD log পরীক্ষা করুন; তারপর একই Full Format আবার পাঠান।');
                    return true;
                }`;

const localFallbackBlock = `            if(!addressBn && inputClass==='FULL_FORMAT'){
                let choices=[];
                try { choices=await extractMakeAddressesByGemini(addressInput); }
                catch(e){
                    console.log('[MAKE FULL FORMAT] GEMINI_CALL_FAILED:',e.message);
                    const localSplit = splitMakeAddresses(addressInput);
                    const fallbackBn = String(localSplit?.addressBn || '').trim();
                    const fallbackEn = String(localSplit?.addressEn || '').trim();
                    if (fallbackBn && fallbackEn) {
                        console.log('[MAKE FULL FORMAT] LOCAL_FALLBACK_USED');
                        choices = [{ addressBn: fallbackBn, addressEn: fallbackEn }];
                    } else {
                        await makeReply(message,'❌ ADDRESS_GEMINI_ERROR: Full Format ঠিকানা তৈরি হয়নি।\\nকারণ: '+String(e?.message||e)+'\\nGemini API Key/Quota/Network এবং CMD log পরীক্ষা করুন; তারপর একই Full Format আবার পাঠান।');
                        return true;
                    }
                }`;

if (!s.includes(target)) throw new Error('FULL_FORMAT catch target not found');
s = s.replace(target, localFallbackBlock);
fs.writeFileSync(p, s, 'utf8');
console.log('FULL_FORMAT_LOCAL_FALLBACK_ADDED');
