async function refreshBridgeStatus(){
  chrome.runtime.sendMessage({type:'BDRIS_BRIDGE_STATUS'},r=>{
    const el=document.getElementById('bridgeBox');
    if(chrome.runtime.lastError){el.textContent='Bot: OFFLINE — Extension service worker reload করুন';return;}
    const id=String(r?.profileId||r?.bridgeProfileId||'').slice(0,8)||'—';
    el.textContent=`Bot: ${r?.bridgeStatus||'OFFLINE'} | HTTP: ${r?.httpActive?'ACTIVE':'WAITING'} | Port: ${r?.bridgePort||'—'} | Profile: ${id}`;
  });
}
document.getElementById('testBridge').onclick=()=>{
  const btn=document.getElementById('testBridge');
  const out=document.getElementById('bridgeTestResult');
  btn.disabled=true; btn.textContent='Checking 8791 / 8788…';
  out.style.display='block'; out.style.background='#fff7d6'; out.style.color='#6b5200'; out.textContent='Bot connection পরীক্ষা হচ্ছে…';
  chrome.runtime.sendMessage({type:'BDRIS_BRIDGE_TEST_CONNECT'},r=>{
    btn.disabled=false; btn.textContent='🔌 Connect / Check Bot';
    if(chrome.runtime.lastError){
      out.style.background='#fee2e2';out.style.color='#991b1b';out.textContent='🔴 NOT CONNECTED\nService worker: '+chrome.runtime.lastError.message;return;
    }
    const id=String(r?.profileId||'').slice(0,8)||'—';
    if(r?.ok){
      out.style.background='#dcfce7';out.style.color='#166534';
      out.textContent=`🟢 CONNECTED\nPort: ${r.port}\nProfile: ${id}\nBot profile registration: OK`;
    }else{
      out.style.background='#fee2e2';out.style.color='#991b1b';
      const details=(r?.attempts||[]).map(x=>`${x.port}: ${x.ok?'OK':(x.error||'FAILED')}`).join('\n');
      out.textContent=`🔴 NOT CONNECTED\nProfile: ${id}\n${details||r?.error||'Unknown connection error'}`;
    }
    refreshBridgeStatus();
  });
};
document.getElementById('reconnectBridge').onclick=()=>chrome.runtime.sendMessage({type:'BDRIS_BRIDGE_RECONNECT'},()=>setTimeout(refreshBridgeStatus,800));
refreshBridgeStatus();
setInterval(refreshBridgeStatus,2000);


const box=document.getElementById("json"), status=document.getElementById("status");

chrome.storage.session.get("appData").then(r=>{
  if(r.appData) box.value=JSON.stringify(r.appData,null,2);
});

document.getElementById("save").onclick=()=>{
  try{
    const data=JSON.parse(box.value);
    chrome.runtime.sendMessage({type:"SAVE_DATA",data},()=>{
      status.textContent="Saved.";
    });
  }catch(e){status.textContent="JSON error: "+e.message;}
};

document.getElementById("fill").onclick=()=>{
  chrome.runtime.sendMessage({type:"FILL_CURRENT", addressType:"ALL"});
  status.textContent="সব ঠিকানা Fill command sent.";
};
document.getElementById("fillBirth").onclick=()=>{
  chrome.runtime.sendMessage({type:"FILL_CURRENT", addressType:"BIRTHPLACE"});
  status.textContent="জন্মস্থান নির্বাচন করে Fill শুরু হয়েছে।";
};
document.getElementById("fillPermanent").onclick=()=>{
  chrome.runtime.sendMessage({type:"FILL_CURRENT", addressType:"PERMANENT"});
  status.textContent="স্থায়ী ঠিকানা নির্বাচন করে Fill শুরু হয়েছে।";
};

document.getElementById("open").onclick=()=>{
  chrome.tabs.create({url:"https://bdris.gov.bd/"});
};
function action(action,value){
  chrome.runtime.sendMessage({type:"BDRIS_ACTION",action,value},r=>{
    status.textContent=action==="READ_APPLICATION_NO"&&r?.applicationNumber
      ?"Application Number: "+r.applicationNumber
      :(r?.ok?"কাজটি সম্পন্ন হয়েছে।":(r?.error||"BDRIS page reload করুন।"));
  });
}
document.getElementById("uploadDocument").onclick=()=>chrome.runtime.sendMessage({type:"BDRIS_UPLOAD_OPEN"},r=>status.textContent=r?.ok?"BDRIS upload box opened.":(r?.error||"Upload box পাওয়া যায়নি।"));
document.getElementById("docParent").onclick=()=>chrome.runtime.sendMessage({type:"BDRIS_UPLOAD_TYPE"},r=>status.textContent=r?.ok?"File Type ঘর ready.":(r?.error||"File Type পাওয়া যায়নি।"));
document.getElementById("docMedical").onclick=()=>chrome.runtime.sendMessage({type:"BDRIS_UPLOAD_TYPE"},r=>status.textContent=r?.ok?"File Type ঘর ready.":(r?.error||"File Type পাওয়া যায়নি।"));
document.getElementById("startUpload").onclick=()=>chrome.runtime.sendMessage({type:"BDRIS_UPLOAD_START"},r=>status.textContent=r?.ok?"Start upload চাপা হয়েছে।":(r?.error||"Start button পাওয়া যায়নি।"));
document.getElementById("sendOtp").onclick=()=>action("SEND_OTP",document.getElementById("phoneAction").value.trim());
document.getElementById("submitApplication").onclick=()=>action("SUBMIT",document.getElementById("otpAction").value.trim());
document.getElementById("hasAttachments").onclick=()=>action("HAS_ATTACHMENTS");
document.getElementById("declaration").onclick=()=>action("DECLARATION");
document.getElementById("selfRelation").onclick=()=>action("SELF_RELATION");
document.getElementById("otherRelation").onclick=()=>action("OTHER_RELATION");
document.getElementById("copyBirthPerm").onclick=()=>action("COPY_BIRTH_PERM");
document.getElementById("copyPermPresent").onclick=()=>action("COPY_PERM_PRESENT");
document.getElementById("readApplicationNo").onclick=()=>action("READ_APPLICATION_NO");
