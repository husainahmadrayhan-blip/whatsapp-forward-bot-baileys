
let appData = null;
// Every JSON/application owns a separate Chrome tab. Keeping pending state by
// tab prevents a later JSON from replacing the data of an earlier tab.
const pendingTabs = new Map();
const sessionTabs = new Map();
const fillInFlight = new Set();
const pendingKey = tabId => `pendingTab_${tabId}`;
const uploadWindowKey = sessionKey => `uploadWindow_${sessionKey}`;
const applicationWindowKey = sessionKey => `applicationOriginalWindow_${sessionKey}`;
const OTP_KEEPER_TAB_KEY = "bdrisOtpKeeperTabId";
const OTP_KEEPER_READY_KEY = "bdrisOtpKeeperInitialized";
const sessionKeeperKey = sessionKey => `otpKeeper_${sessionKey}`;
const ACTIVE_KEEPER_SESSION_KEY = "bdrisActiveOtpKeeperSessionKey";

async function waitForKeeperToken(tabId) {
  let lastError='BDRIS OTP keeper প্রস্তুত হয়নি';
  for(let attempt=0;attempt<8;attempt++){
    try {
      const result=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action:'OTP_TOKEN_READY'});
      if(result?.ok&&result.ready)return true;
      lastError=result?.error||lastError;
      if(/session শেষ হয়েছে/i.test(lastError))break;
    }catch(error){lastError=error.message||lastError;}
    await new Promise(resolve=>setTimeout(resolve,300));
  }
  throw new Error(lastError);
}

const RECEIVER_MISSING_RE = /Receiving end does not exist|Could not establish connection|message port closed|The message port closed before a response was received/i;
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function ensureBdrisReceiver(tabId, reason='BDRIS') {
  let lastError='content receiver প্রস্তুত নয়';
  // Navigation destroys the old MV3 content-script port. Keep the exact tab and
  // patiently attach to the NEW document instead of treating that transition as failure.
  for(let attempt=0;attempt<60;attempt++){
    let tab;
    try { tab=await chrome.tabs.get(tabId); }
    catch(error){ throw new Error(`${reason}: Chrome tab পাওয়া যায়নি (${error.message})`); }
    const url=tab.url||'';
    if(url && !/^https:\/\/([^.]+\.)?bdris\.gov\.bd\//i.test(url))
      throw new Error(`${reason}: BDRIS tab অন্য পেজে চলে গেছে: ${url}`);
    if(tab.status!=='complete'){ await sleep(350); continue; }
    try{
      const ready=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_READY_CHECK'});
      if(ready) return true;
      lastError='receiver ping-এর উত্তর পাওয়া যায়নি';
    }catch(error){ lastError=error.message||lastError; }
    if(RECEIVER_MISSING_RE.test(lastError)){
      try{
        await chrome.scripting.executeScript({target:{tabId},files:['content.js']});
        await sleep(300);
        const ready=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_READY_CHECK'});
        if(ready) return true;
      }catch(error){ lastError=error.message||lastError; }
    }
    await sleep(Math.min(1200,350+attempt*35));
  }
  throw new Error(`${reason}: Extension receiver তৈরি হয়নি: ${lastError}`);
}

async function sendPreviewActionWhenReady(tabId, action, data={}) {
  let lastError='BDRIS tab-এর Extension প্রস্তুত নয়';
  for(let attempt=0;attempt<90;attempt++){
    const tab=await chrome.tabs.get(tabId).catch(()=>null);
    if(!tab) throw new Error('Preview/OTP-এর Chrome tab বন্ধ হয়ে গেছে');
    if(tab.url&&!/^https:\/\/([^.]+\.)?bdris\.gov\.bd\//i.test(tab.url))
      throw new Error('BDRIS Preview tab অন্য পেজে চলে গেছে: '+(tab.url||''));
    if(tab.status==='complete'){
      try{
        await ensureBdrisReceiver(tabId,`Preview/OTP ${action}`);
        const response=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action,...data});
        if(response)return response;
        lastError='Extension থেকে উত্তর পাওয়া যায়নি';
      }catch(error){
        lastError=error.message||lastError;
        // A receiver disappearing here is expected during BDRIS navigation.
        // Retry the same pinned tab; never fall back to whichever tab is active.
        if(!RECEIVER_MISSING_RE.test(lastError) && !/receiver তৈরি হয়নি/i.test(lastError)) throw error;
      }
    }
    await sleep(Math.min(1500,450+attempt*25));
  }
  throw new Error('BDRIS Preview/OTP receiver দীর্ঘ সময়েও প্রস্তুত হয়নি: '+lastError);
}

async function waitForPreviewDocument(tabId, baselineUrl='', baselineTabIds=new Set()) {
  const deadline=Date.now()+90000;
  let sawLoading=false;
  await sleep(650);
  while(Date.now()<deadline){
    const current=await chrome.tabs.get(tabId).catch(()=>null);
    if(current?.status==='loading') sawLoading=true;
    const all=await chrome.tabs.query({});
    const freshChild=all.find(item=>
      !baselineTabIds.has(item.id) && item.openerTabId===tabId &&
      /^https:\/\/([^.]+\.)?bdris\.gov\.bd\//i.test(item.url||'')
    );
    if(freshChild?.id){
      // The new child becomes this application's pinned Preview/OTP tab.
      while(Date.now()<deadline){
        const child=await chrome.tabs.get(freshChild.id).catch(()=>null);
        if(child?.status==='complete'){
          try{ await ensureBdrisReceiver(freshChild.id,'Preview child navigation'); return freshChild.id; }
          catch(error){ if(!RECEIVER_MISSING_RE.test(error.message||'')&&!/receiver তৈরি হয়নি/i.test(error.message||'')) throw error; }
        }
        await sleep(350);
      }
    }
    const url=current?.url||'';
    const changed=!!current && (sawLoading || (baselineUrl && url!==baselineUrl));
    if(changed && current.status==='complete'){
      try{ await ensureBdrisReceiver(tabId,'Preview same-tab navigation'); return tabId; }
      catch(error){ if(!RECEIVER_MISSING_RE.test(error.message||'')&&!/receiver তৈরি হয়নি/i.test(error.message||'')) throw error; }
    }
    // BDRIS can replace the DOM without changing URL. Do a REAL preview-ready
    // probe after the first second; the old logic waited almost the full 90s
    // when BDRIS redrew in-place, which made OTP Keeper look unnecessarily slow.
    if(current?.status==='complete'){
      try{
        await ensureBdrisReceiver(tabId,'Preview pinned-tab recovery');
        if(sawLoading) return tabId;
        if(Date.now() > deadline-88000){
          const ready=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action:'WAIT_PREVIEW_READY'}).catch(()=>null);
          if(ready?.ok) return tabId;
        }
        if(Date.now()+5000>=deadline) return tabId;
      }catch(error){
        if(!RECEIVER_MISSING_RE.test(error.message||'')&&!/receiver তৈরি হয়নি/i.test(error.message||'')) throw error;
      }
    }
    await sleep(350);
  }
  await ensureBdrisReceiver(tabId,'Preview navigation recovery');
  return tabId;
}

async function captureTabWithFocus(tabId) {
  let lastError=new Error("Screenshot capture হয়নি");
  let original=null;
  try{
    const tab=await chrome.tabs.get(tabId); const win=await chrome.windows.get(tab.windowId);
    original={windowId:tab.windowId,state:win.state,left:win.left,top:win.top,width:win.width,height:win.height};
    // Full-size only while capturing; restore the tiled/small application window afterwards.
    await chrome.windows.update(tab.windowId,{state:'maximized',focused:true});
    await chrome.tabs.update(tabId,{active:true}); await new Promise(r=>setTimeout(r,650));
    return await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  }catch(error){lastError=error;throw lastError;}
  finally{
    if(original){try{
      await chrome.windows.update(original.windowId,{state:'normal'});
      if([original.left,original.top,original.width,original.height].every(Number.isFinite))
        await chrome.windows.update(original.windowId,{left:original.left,top:original.top,width:original.width,height:original.height});
      if(original.state==='minimized') await chrome.windows.update(original.windowId,{state:'normal'});
    }catch(_){}}
  }
}

// Preserve the operator's pre-application window geometry separately from the
// temporary 760px document-upload geometry. One session owns one saved snapshot.
async function rememberApplicationWindow(sessionKey,tabId){
  if(!sessionKey||!tabId)return;
  const key=applicationWindowKey(sessionKey);
  if((await chrome.storage.session.get(key))[key])return;
  const tab=await chrome.tabs.get(tabId);
  const win=await chrome.windows.get(tab.windowId);
  await chrome.storage.session.set({[key]:{windowId:win.id,state:win.state,left:win.left,top:win.top,width:win.width,height:win.height}});
}
async function restoreApplicationWindow(sessionKey){
  const key=applicationWindowKey(sessionKey);
  const original=(await chrome.storage.session.get(key))[key];
  if(!original)return false;
  // Keep the snapshot until restoration succeeds; retry is safe.
  const win=await chrome.windows.get(original.windowId);
  if(win.state!=='normal')await chrome.windows.update(original.windowId,{state:'normal'});
  const bounds={};
  for(const field of ['left','top','width','height'])if(Number.isFinite(original[field]))bounds[field]=original[field];
  if(Object.keys(bounds).length)await chrome.windows.update(original.windowId,bounds);
  // The final BDRIS preview must be readable at full desktop size.
  await chrome.windows.update(original.windowId,{state:'maximized'});
  await chrome.storage.session.remove(key);
  console.log('[BDRIS WINDOW] restored original full window for',sessionKey);
  return true;
}

async function tileApplicationWindow(tabId,slot=0,count=3){
  try{
    const tab=await chrome.tabs.get(tabId); const displays=await chrome.system.display.getInfo();
    const d=displays.find(x=>x.isPrimary)||displays[0]; if(!d)return;
    const area=d.workArea||d.bounds; const n=Math.max(1,Math.min(3,Number(count)||3));
    const i=Math.max(0,Math.min(n-1,Number(slot)||0)); const width=Math.floor(area.width/n);
    await chrome.windows.update(tab.windowId,{state:'normal',left:area.left+i*width,top:area.top,width:i===n-1?area.width-width*i:width,height:area.height,focused:false});
    console.log(`[BDRIS WINDOW] tiled slot=${i+1}/${n}`);
  }catch(error){console.warn('[BDRIS WINDOW] tile failed',error.message||error);}
}

async function cleanupLegacyBdrisTabs() {
  // Existing application and keeper tabs belong to active users. Startup or
  // Extension reload must never close them or discard their session mapping.
  const saved=await chrome.storage.session.get(null);
  for(const [key,tabId] of Object.entries(saved)){
    if(!key.startsWith('sessionTab_')||!tabId) continue;
    try { await chrome.tabs.get(tabId); sessionTabs.set(key.slice('sessionTab_'.length),tabId); }
    catch (_) { await chrome.storage.session.remove(key); }
  }
  return {restored:sessionTabs.size};
}

async function closeOtpKeepers(exceptTabId = 0) {
  const saved=await chrome.storage.session.get(null);
  const removeKeys=[];
  const closeIds=new Set();
  for(const [key,value] of Object.entries(saved)){
    if(!key.startsWith("otpKeeper_")) continue;
    if(value?.tabId && value.tabId!==exceptTabId) closeIds.add(value.tabId);
    if(value?.tabId!==exceptTabId) removeKeys.push(key);
  }
  // Also remove orphan keeper tabs left by an older Extension version whose
  // storage mapping no longer exists.
  const tabs=await chrome.tabs.query({url:["https://bdris.gov.bd/*","https://*.bdris.gov.bd/*"]});
  for(const tab of tabs){
    if(tab.id!==exceptTabId && /^\[OTP KEEPER\]/i.test(tab.title||"")) closeIds.add(tab.id);
  }
  for(const tabId of closeIds) await chrome.tabs.remove(tabId).catch(()=>{});
  if(removeKeys.length) await chrome.storage.session.remove(removeKeys);
  if(!exceptTabId) await chrome.storage.session.remove(ACTIVE_KEEPER_SESSION_KEY);
}

async function cleanupApplicationSession(sessionKey,{closeApplication=true}={}) {
  const tabStorageKey=`sessionTab_${sessionKey}`;
  const keeperStorageKey=sessionKeeperKey(sessionKey);
  const saved=await chrome.storage.session.get([tabStorageKey,keeperStorageKey,ACTIVE_KEEPER_SESSION_KEY]);
  const tabId=sessionTabs.get(sessionKey)||saved[tabStorageKey];
  const keeper=saved[keeperStorageKey];
  if(keeper?.tabId) await chrome.tabs.remove(keeper.tabId).catch(()=>{});
  if(closeApplication&&tabId) await chrome.tabs.remove(tabId).catch(()=>{});
  sessionTabs.delete(sessionKey);
  if(tabId){ pendingTabs.delete(tabId); fillInFlight.delete(tabId); }
  await chrome.storage.session.remove([tabStorageKey,keeperStorageKey,uploadWindowKey(sessionKey),applicationWindowKey(sessionKey),...(tabId?[pendingKey(tabId)]:[])]);
  if(saved[ACTIVE_KEEPER_SESSION_KEY]===sessionKey)
    await chrome.storage.session.remove(ACTIVE_KEEPER_SESSION_KEY);
  return {cleaned:true,closedApplication:!!tabId,closedKeeper:!!keeper?.tabId};
}

async function getOtpKeeperTabId() {
  const saved=await chrome.storage.session.get(OTP_KEEPER_TAB_KEY);
  const tabId=saved[OTP_KEEPER_TAB_KEY];
  if(!tabId) return null;
  try { await chrome.tabs.get(tabId); return tabId; }
  catch(_) {
    await chrome.storage.session.remove([OTP_KEEPER_TAB_KEY,OTP_KEEPER_READY_KEY]);
    return null;
  }
}

async function createBdrisTab(url, options={}) {
  // WebSocket commands run in the service worker, which has no currentWindow.
  // Bind the new tab explicitly to a normal window of this Chrome profile.
  const windows=await chrome.windows.getAll({populate:true,windowTypes:['normal']});
  const target=windows.find(win=>win.tabs?.some(tab=>/^https:\/\/([^.]+\.)?bdris\.gov\.bd\//i.test(tab.url||'')))
    || windows.find(win=>win.focused) || windows[0];
  if(target?.id!=null)return chrome.tabs.create({windowId:target.id,url,...options});
  const created=await chrome.windows.create({url,focused:options.active!==false});
  const tab=created?.tabs?.[0];
  if(tab?.id&&options.pinned)await chrome.tabs.update(tab.id,{pinned:true});
  if(!tab?.id)throw new Error('Chrome profile-এ নতুন BDRIS window/tab তৈরি হয়নি');
  return tab;
}


async function cleanupPermanentOtpKeeperTabs() {
  // OTP keepers are per active application only. Older releases created a
  // permanent pinned #bdris-otp-keeper tab on every browser start; close only
  // those legacy permanent tabs and never create a replacement at startup.
  const tabs=await chrome.tabs.query({url:["https://bdris.gov.bd/*","https://*.bdris.gov.bd/*"]});
  const legacy=tabs.filter(tab=>/#bdris-otp-keeper(?:$|[?&])/i.test(tab.url||''));
  for(const tab of legacy) if(tab.id) await chrome.tabs.remove(tab.id).catch(()=>{});
  await chrome.storage.session.remove([OTP_KEEPER_TAB_KEY,OTP_KEEPER_READY_KEY]);
}

async function ensureOtpKeeperSession() {
  let tabId=await getOtpKeeperTabId();
  if(!tabId){
    // Open visibly the first time so the operator can confirm that the keeper
    // exists. It remains pinned and may work in the background afterwards.
    const tab=await createBdrisTab("https://bdris.gov.bd/#bdris-otp-keeper",{active:true,pinned:true});
    if(!tab?.id) throw new Error("OTP keeper tab তৈরি হয়নি");
    tabId=tab.id;
    await chrome.storage.session.set({[OTP_KEEPER_TAB_KEY]:tabId,[OTP_KEEPER_READY_KEY]:false});
  }
  chrome.alarms.create("bdris-otp-session-refresh",{periodInMinutes:30});
  chrome.alarms.create("bdris-otp-keeper-watch",{periodInMinutes:1});
  return tabId;
}

chrome.alarms.onAlarm.addListener(async alarm=>{
  if(alarm.name==="bdris-otp-keeper-watch"){
    // Legacy versions created a blank keeper every minute. Disable that alarm
    // permanently; a keeper now exists only for the current prepared session.
    await chrome.alarms.clear("bdris-otp-keeper-watch");
    return;
  }
  if(alarm.name!=="bdris-otp-session-refresh") return;
  const saved=await chrome.storage.session.get(null);
  for(const [key,value] of Object.entries(saved)){
    if(!key.startsWith('otpKeeper_')||!value?.sourceTabId) continue;
    try{
      await chrome.tabs.get(value.sourceTabId);
      const copy=await chrome.tabs.duplicate(value.sourceTabId);
      if(!copy?.id) continue;
      await chrome.tabs.update(copy.id,{active:false,pinned:true});
      await new Promise(resolve=>setTimeout(resolve,900));
      await chrome.tabs.sendMessage(copy.id,{type:"BDRIS_OTP_KEEPER_MARK"}).catch(()=>{});
      try { await waitForKeeperToken(copy.id); }
      catch(error) { await chrome.tabs.remove(copy.id).catch(()=>{});throw error; }
      // Update this application's mapping before closing its previous clone.
      await chrome.storage.session.set({[key]:{...value,tabId:copy.id,refreshedAt:Date.now()}});
      if(value.tabId) await chrome.tabs.remove(value.tabId).catch(()=>{});
    }catch(error){
      console.warn('[BDRIS OTP KEEPER] rebuild failed for',key,error);
    }
  }
});
chrome.runtime.onStartup.addListener(async()=>{
  await chrome.alarms.clear("bdris-otp-keeper-watch");
  await cleanupPermanentOtpKeeperTabs().catch(error=>console.warn("[BDRIS] legacy keeper cleanup failed",error));
  await cleanupLegacyBdrisTabs().catch(error=>console.warn("[BDRIS] stale tab cleanup failed",error));
  chrome.alarms.create("bdris-otp-session-refresh",{periodInMinutes:30});
});
chrome.runtime.onInstalled.addListener(async()=>{
  await chrome.alarms.clear("bdris-otp-keeper-watch");
  await cleanupPermanentOtpKeeperTabs().catch(error=>console.warn("[BDRIS] legacy keeper cleanup failed",error));
  await cleanupLegacyBdrisTabs().catch(error=>console.warn("[BDRIS] stale tab cleanup failed",error));
  chrome.alarms.create("bdris-otp-session-refresh",{periodInMinutes:30});
});
chrome.tabs.onRemoved.addListener(async tabId=>{
  const saved=await chrome.storage.session.get(null);
  const remove=[];
  for(const [key,value] of Object.entries(saved)){
    if(key.startsWith("otpKeeper_")&&value?.tabId===tabId) remove.push(key);
  }
  if(remove.length) await chrome.storage.session.remove(remove);
});

async function enableInspectLikeUploadLayout(sessionKey, tabId) {
  // During document upload BDRIS needs the narrow responsive layout.
  // Save the operator's original geometry once and restore after upload 2.
  const tab=await chrome.tabs.get(tabId);
  if(!tab?.id)throw new Error('APPLICATION_TAB_CLOSED');
  const win=await chrome.windows.get(tab.windowId);
  const key=uploadWindowKey(sessionKey);
  const existing=(await chrome.storage.session.get(key))[key];
  if(!existing){
    await chrome.storage.session.set({[key]:{
      windowId:win.id,state:win.state,left:win.left,top:win.top,
      width:win.width,height:win.height
    }});
  }
  try{
    const displays=await chrome.system.display.getInfo();
    const d=displays.find(x=>x.isPrimary)||displays[0];
    const area=d?.workArea||d?.bounds;
    const targetWidth=Math.min(700,Math.max(500,Number(area?.width||700)));
    if(win.state!=='normal')await chrome.windows.update(win.id,{state:'normal'});
    await chrome.windows.update(win.id,{width:targetWidth});
    await new Promise(r=>setTimeout(r,300));
    console.log(`[BDRIS UPLOAD] narrow layout session=${sessionKey} tab=${tabId} width=${targetWidth}`);
    return {ok:true,viewport:targetWidth,preserved:true};
  }catch(error){
    console.warn('[BDRIS UPLOAD] narrow layout failed:',error.message||error);
    await restoreUploadWindow(sessionKey).catch(()=>{});
    throw error;
  }
}

async function restoreUploadWindow(sessionKey) {
  const key=uploadWindowKey(sessionKey);
  try {
    const original=(await chrome.storage.session.get(key))[key];
    if(!original) return;
    await chrome.windows.update(original.windowId,{state:"normal"});
    await chrome.windows.update(original.windowId,{
      left:original.left,top:original.top,width:original.width,height:original.height
    });
    if(original.state&&original.state!=="normal")
      await chrome.windows.update(original.windowId,{state:original.state});
  } catch(error) {
    console.warn("[BDRIS UPLOAD] window restore failed",error);
  } finally {
    await chrome.storage.session.remove(key);
  }
}
async function setPendingTab(tabId, pending) {
  pendingTabs.set(tabId, pending);
  await chrome.storage.session.set({[pendingKey(tabId)]:pending});
}
async function getPendingTab(tabId) {
  if (pendingTabs.has(tabId)) return pendingTabs.get(tabId);
  const saved = await chrome.storage.session.get(pendingKey(tabId));
  const pending = saved[pendingKey(tabId)] || null;
  if (pending) pendingTabs.set(tabId, pending);
  return pending;
}
async function deletePendingTab(tabId) {
  pendingTabs.delete(tabId);
  await chrome.storage.session.remove(pendingKey(tabId));
}

async function reportStageError(sessionKey, message, stage='fill') {
  const payload={type:'BDRIS_STAGE_ERROR',sessionKey,stage,message};
  if(bridgeSocket?.readyState===WebSocket.OPEN){
    try{bridgeSocket.send(JSON.stringify(payload));return;}catch(error){console.warn('[BDRIS STAGE] WS send failed:',error.message);}
  }
  // HTTP-only profiles must still deliver child-number prompts to WhatsApp.
  try{
    if(!bridgePort)bridgePort=await discoverBridgePort();
    if(!bridgePort)throw new Error('Bot HTTP port পাওয়া যায়নি');
    const profileId=await getPersistentProfileId();
    const r=await fetch(`http://127.0.0.1:${bridgePort}/stage-error`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,profileId})});
    const data=await r.json();if(!r.ok||!data.ok)throw new Error(data.error||'HTTP stage delivery failed');
  }catch(error){console.warn('[BDRIS STAGE] HTTP fallback failed:',error.message);}
}

function sendFillWhenReady(tabId, data, addressType, timeout = 30000) {
  if (fillInFlight.has(tabId)) return;
  fillInFlight.add(tabId);
  const deadline = Date.now() + timeout;
  const attempt = async () => {
    try {
      const ready = await chrome.tabs.sendMessage(tabId, {type:"BDRIS_READY_CHECK"});
      // Office selection has no country/division fields yet. The following
      // application form retains the original country/division readiness gate.
      const officeStep = addressType === "BIRTHPLACE" || addressType === "PERMANENT";
      if (officeStep ? ready?.officeChoiceVisible : ready?.ok && !ready?.officeChoiceVisible) {
        const started = await chrome.tabs.sendMessage(tabId, {type:"BDRIS_FILL", data, addressType});
        if (!started?.started) throw new Error(started?.error || 'ফিল শুরু হওয়ার নিশ্চয়তা পাওয়া যায়নি');
        // The content script confirms office navigation via
        // BDRIS_OFFICE_NEXT_CLICKED. Do not advance pending state merely
        // because the asynchronous fill was accepted.
        if (!officeStep) await deletePendingTab(tabId);
        fillInFlight.delete(tabId);
        return;
      }
    } catch (error) { console.warn('[BDRIS FILL] retry',tabId,error?.message); }
    if (Date.now() < deadline) { setTimeout(attempt, 400); return; }
    fillInFlight.delete(tabId);
    console.warn("BDRIS form/AJAX readiness timeout", tabId, addressType);
    const sessionKey=data?.__botSessionKey;
    if(sessionKey) reportStageError(sessionKey, `ফিল শুরু হয়নি: ${addressType} ধাপের BDRIS form প্রস্তুত হয়নি`);
  };
  setTimeout(attempt, 600);
}

// Local Node.js + Baileys bridge. This only receives commands from the new
// Bot; all BDRIS filling remains in the existing Extension content logic.
let bridgeBusy = false;
let bridgeSocket = null;
let bridgePort = 0;
let bridgeReconnectTimer = null;
let httpLastOkAt = 0;
let httpLastError = '';
let httpLastProfileId = '';

// Chrome heavily throttles page timers/network callbacks in a minimized window.
// BDRIS form/upload code depends on those callbacks. If a window that owns an
// active application/keeper is minimized, restore it to NORMAL immediately.
// It does not select a different tab and therefore preserves session->tab binding.
let restoringBdrisWindow=false;
async function restoreMinimizedBdrisWindows(){
  if(restoringBdrisWindow)return;
  restoringBdrisWindow=true;
  try{
    const saved=await chrome.storage.session.get(null);
    const protectedTabs=new Set();
    for(const [key,value] of Object.entries(saved)){
      if(key.startsWith('sessionTab_')&&Number(value)) protectedTabs.add(Number(value));
      if(key.startsWith('otpKeeper_')&&Number(value?.tabId)) protectedTabs.add(Number(value.tabId));
    }
    const windows=await chrome.windows.getAll({populate:true,windowTypes:['normal']});
    for(const win of windows){
      if(win.state!=='minimized')continue;
      const owns=(win.tabs||[]).some(tab=>protectedTabs.has(Number(tab.id)));
      if(!owns)continue;
      try{
        await chrome.windows.update(win.id,{state:'normal'});
        console.log(`[BDRIS WINDOW] minimized active BDRIS window restored id=${win.id}`);
      }catch(error){
        console.warn(`[BDRIS WINDOW] restore failed id=${win.id}:`,error.message||error);
      }
    }
  }finally{restoringBdrisWindow=false;}
}
// V104 diagnostic: do NOT auto-restore a minimized BDRIS window. We need to
// observe the real failure point instead of hiding it by forcing NORMAL.
const V104_MINIMIZE_DIAGNOSTIC=false;
if(!V104_MINIMIZE_DIAGNOSTIC){
  chrome.windows.onBoundsChanged.addListener(()=>{restoreMinimizedBdrisWindows().catch(()=>{});});
  chrome.windows.onFocusChanged.addListener(()=>{restoreMinimizedBdrisWindows().catch(()=>{});});
  chrome.alarms.create('bdris-window-keepalive',{periodInMinutes:0.5});
  chrome.alarms.onAlarm.addListener(alarm=>{
    if(alarm.name==='bdris-window-keepalive')restoreMinimizedBdrisWindows().catch(()=>{});
  });
}

async function handleBridgeCommand(command) {
  if (!command) return;
  if (command.action === "START_APPLICATION" && command.data?.json) {
    appData = command.data.json;
    await chrome.storage.session.set({appData, ...(command.data.sessionKey||appData.__botSessionKey ? {[`applicationJson_${command.data.sessionKey||appData.__botSessionKey}`]:appData} : {})});
    const type = command.data.officeType === "PERMANENT" ? "PERMANENT" : "BIRTHPLACE";
    await fillActiveTab(type, appData);
    const sessionKeyForWindow=command.data.sessionKey||appData.__botSessionKey;
    const applicationTab=sessionTabs.get(sessionKeyForWindow);
    if(applicationTab)await rememberApplicationWindow(sessionKeyForWindow,applicationTab);
    const tileSlot=Number(command.data.tileSlot ?? appData.__tileSlot ?? 0);
    const tileCount=Number(command.data.tileCount ?? appData.__tileCount ?? 3);
    const sessionKey=command.data.sessionKey||appData.__botSessionKey;
    // V292: Do not auto-tile/shrink the application window after 3 seconds.
    // Keep its existing dimensions throughout application startup.
    return {started:true};
  }
  if(command.action==='CHILD_ORDER_REPLY') {
    const info=command.data||{};
    let tabId=sessionTabs.get(info.sessionKey)||0;
    if(!tabId){const saved=await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);tabId=saved[`sessionTab_${info.sessionKey}`]||0;}
    if(!tabId)throw new Error('এই আবেদনের BDRIS tab পাওয়া যায়নি');
    return await chrome.tabs.sendMessage(tabId,{type:'BDRIS_CHILD_ORDER_REPLY',sessionKey:info.sessionKey,value:info.value});
  }
  if (command.action === "CREATE_MANUAL_OTP_KEEPER") {
    const info=command.data||{};
    if(!info.sessionKey) throw new Error("OTP Keeper session key পাওয়া যায়নি");
    if(!info.json?.person) throw new Error("OTP Keeper reference JSON পাওয়া যায়নি");
    const ownKey=sessionKeeperKey(info.sessionKey);

    // V132 KEEPER-ONLY: /otp keper must NEVER start/fill another BDRIS
    // application. The fixed JSON is metadata/reference only. Clone the
    // already verified/completed application tab so its BDRIS session/token
    // is preserved for SEND_OTP, while SUBMIT_OTP stays bound to sourceTabId.
    let sourceTabId=sessionTabs.get(info.sessionKey);
    if(!sourceTabId){
      const sourceSaved=await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);
      sourceTabId=sourceSaved[`sessionTab_${info.sessionKey}`];
    }
    if(!sourceTabId) throw new Error("মূল verified application tab পাওয়া যায়নি; OTP Keeper শুরু করা হয়নি");
    let sourceTab;
    try { sourceTab=await chrome.tabs.get(sourceTabId); }
    catch(_) { throw new Error("মূল verified application tab বন্ধ হয়ে গেছে; OTP Keeper শুরু করা হয়নি"); }

    const previous=(await chrome.storage.session.get(ownKey))[ownKey];
    const keeper=await chrome.tabs.duplicate(sourceTabId);
    if(!keeper?.id) throw new Error("completed session থেকে OTP Keeper clone তৈরি হয়নি");
    const tabId=keeper.id;
    try{
      await chrome.tabs.update(tabId,{active:false,pinned:true});
      const deadline=Date.now()+30000;
      while(Date.now()<deadline){
        const tab=await chrome.tabs.get(tabId);
        if(tab.status==='complete') break;
        await new Promise(r=>setTimeout(r,300));
      }
      await ensureBdrisReceiver(tabId,'Manual OTP keeper completed-session clone');
      await chrome.tabs.sendMessage(tabId,{type:"BDRIS_OTP_KEEPER_MARK"}).catch(()=>{});
      await waitForKeeperToken(tabId);

      // Do not call setPendingTab, BDRIS_FILL, BDRIS_OPEN_APPLICATION or
      // START_APPLICATION here. keeperJson is retained only as reference data.
      const keeperJson=JSON.parse(JSON.stringify(info.json));
      await chrome.storage.session.set({
        [ownKey]:{tabId,sourceTabId,createdAt:Date.now(),refreshedAt:Date.now(),manual:true,keeperJson,keeperOnly:true,sourceUrl:sourceTab.url||''},
        [ACTIVE_KEEPER_SESSION_KEY]:info.sessionKey
      });
      if(previous?.tabId&&previous.tabId!==tabId) await chrome.tabs.remove(previous.tabId).catch(()=>{});
      chrome.alarms.create("bdris-otp-session-refresh",{periodInMinutes:30});
      return {ok:true,manualKeeper:true,keeperOnly:true,keeperTabId:tabId,sourceTabId,jsonApplied:false,clonedCompletedSession:true};
    }catch(error){
      await chrome.tabs.remove(tabId).catch(()=>{});
      throw error;
    }
  }
  if (command.action === "UPLOAD_FILE") {
    const info = command.data || {};
    let tabId = sessionTabs.get(info.sessionKey);
    if (!tabId) {
      const saved = await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);
      tabId = saved[`sessionTab_${info.sessionKey}`];
    }
    if (!tabId) throw new Error("এই আবেদনের Chrome tab পাওয়া যায়নি");

    // V102 BACKGROUND-SAFE UPLOAD:
    // Do not require the operator to keep the application tab in front. Chrome
    // temporarily selects the exact session-bound tab for BDRIS' upload widget,
    // then restores whichever tab the operator was using. This also prevents a
    // different application's active tab from receiving the file.
    let targetTab, previousActiveId = 0;
    try {
      targetTab = await chrome.tabs.get(tabId);
      const activeTabs = await chrome.tabs.query({active:true, windowId:targetTab.windowId});
      previousActiveId = activeTabs[0]?.id && activeTabs[0].id !== tabId ? activeTabs[0].id : 0;
      await chrome.tabs.update(tabId,{active:true});
    } catch(error) {
      const detail=`session=${info.sessionKey||'-'} tab=${tabId||'-'} activation=${error.message}`;
      reportStageError(info.sessionKey,detail,'document-upload-activate');
      throw new Error('Document upload-এর application tab activate করা যায়নি: '+detail);
    }

    const restorePreviousTab = async()=>{
      if(previousActiveId) await chrome.tabs.update(previousActiveId,{active:true}).catch(()=>{});
    };

    let pageStatus;
    try {
      await new Promise(r=>setTimeout(r,250));
      pageStatus=await ensureBdrisReceiver(tabId,'Document upload').then(()=>chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action:'GET_PAGE_STATUS'}));
      if(!pageStatus?.documentReady) {
        const detail=pageStatus?.bdrisError || `বর্তমান পেজ ${pageStatus?.url||'অজানা'}; Document page এখনও আসেনি`;
        reportStageError(info.sessionKey, detail, 'before-upload');
        throw new Error(`Document upload শুরু হয়নি; আগের BDRIS ধাপে আটকে আছে: ${detail}`);
      }

      const layout=await enableInspectLikeUploadLayout(info.sessionKey, tabId);
      if(!layout?.ok) throw new Error("Document upload-এর narrow layout প্রস্তুত হয়নি");

      let result;
      try {
        result = await chrome.tabs.sendMessage(tabId, {
          type:"BDRIS_ACTION", action:"UPLOAD_FILE",
          base64:info.base64, name:info.fileName, mime:info.mimeType, index:info.index
        });
      } catch (error) {
        if (!/message channel closed|asynchronous response/i.test(error.message)) throw error;
        result = {ok:true,uploadStarted:true,channelReloaded:true};
      }
      if (!result?.ok) throw new Error(result?.error || "Extension upload ব্যর্থ");

      const deadline = Date.now() + 45000;
      let lastStatus = null;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 600));
        try {
          await ensureBdrisReceiver(tabId,'Document upload status');
          lastStatus = await chrome.tabs.sendMessage(tabId, {
            type:"BDRIS_ACTION", action:"CHECK_UPLOAD_STATUS", index:info.index, name:info.fileName
          });
          if (lastStatus?.status === "success") {
            if(Number(info.index)===2){
              // Both documents are confirmed. Restore both temporary upload
              // layout and the original full window BEFORE Preview/screenshot.
              await restoreUploadWindow(info.sessionKey);
              await restoreApplicationWindow(info.sessionKey);
            }
            await restorePreviousTab();
            return {...result, uploaded:true, verified:true, uploadDiagnostics:lastStatus};
          }
          if (lastStatus?.status === "failed") throw new Error(lastStatus.error || "BDRIS Document upload ব্যর্থ দেখিয়েছে");
        } catch (error) {
          if (/BDRIS Document upload ব্যর্থ/i.test(error.message)) throw error;
          lastStatus={...(lastStatus||{}),receiverError:error.message};
        }
      }

      const d=lastStatus||{};
      let finalWindowState='unknown';
      try{finalWindowState=(await chrome.windows.get(targetTab.windowId)).state||'unknown';}catch(_){}
      const detail=[
        `Document ${info.index}`,
        `window=${finalWindowState}`,
        `trace=${Array.isArray(d.trace)?d.trace.join('>'):'-'}`,
        `url=${d.href||pageStatus?.url||'unknown'}`,
        `visibility=${d.visibilityState||'unknown'}`,
        `focus=${String(d.hasFocus??'unknown')}`,
        `ready=${d.readyState||'unknown'}`,
        `committed=${d.committedCount??'?'}`,
        `added=${String(d.committedAdded??false)}`,
        `activeUpload=${String(d.active??false)}`,
        `fileInputs=${d.fileInputs??'?'}`,
        `typeSelects=${d.typeSelects??'?'}`,
        `startButtons=${d.startButtons??'?'}`,
        d.bdrisError?`BDRIS=${d.bdrisError}`:'',
        d.receiverError?`receiver=${d.receiverError}`:''
      ].filter(Boolean).join(' | ');
      reportStageError(info.sessionKey,detail,'document-upload-timeout');
      throw new Error(`Document ${info.index} upload success নিশ্চিত হয়নি; ${detail}`);
    } catch(error) {
      reportStageError(info.sessionKey,String(error.message||error).slice(0,600),'document-upload');
      throw error;
    } finally {
      await restorePreviousTab();
    }
  }
  if (command.action === "FINALIZE_PREVIEW") {
    const info = command.data || {};
    let tabId = sessionTabs.get(info.sessionKey);
    if (!tabId) {
      const saved = await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);
      tabId = saved[`sessionTab_${info.sessionKey}`];
    }
    if (!tabId) throw new Error("এই আবেদনের Chrome tab পাওয়া যায়নি");
    await chrome.tabs.update(tabId, {active:true});
    const tab = await chrome.tabs.get(tabId);
    const previewBaselineUrl=tab.url||'';
    const previewBaselineTabIds=new Set((await chrome.tabs.query({})).map(item=>item.id));
    // FINALIZE_PREVIEW itself can navigate/reload the BDRIS document. Chrome then
    // destroys the old content-script message port before sendResponse arrives.
    // That specific receiver/channel-close error means navigation may have started;
    // do not report it as Preview failure and do not click Finalize a second time.
    let result=null;
    try {
      await ensureBdrisReceiver(tabId,'Preview finalize');
      // V310: Repair missing editable BDRIS fields using THIS application's
      // original JSON before finalizing. Never write into the server-generated
      // OTP/Preview display: changing that DOM would only fake the screenshot.
      const jsonKey=`applicationJson_${info.sessionKey}`;
      const stored=(await chrome.storage.session.get(jsonKey))[jsonKey];
      if(!stored?.person)throw new Error('এই আবেদনের মূল JSON পাওয়া যায়নি; Preview বন্ধ রাখা হয়েছে');
      const repaired=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action:'VERIFY_ORIGINAL_FIELDS',json:stored});
      if(!repaired?.ok)throw new Error('BDRIS-এর মূল ফর্মে তথ্য যাচাই হয়নি: '+(repaired?.error||'unknown'));
      console.log('[BDRIS PREVIEW] original editable fields checked',repaired.checked,repaired.repaired);

      result=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_ACTION',action:'FINALIZE_PREVIEW',relation:info.relation||'SELF'});
      if(result && !result.ok) throw new Error(result.error || 'Preview page খোলা যায়নি');
    } catch(error) {
      if(!RECEIVER_MISSING_RE.test(error.message||'')) throw error;
      console.warn('[BDRIS PREVIEW] navigation replaced receiver; waiting for new Preview receiver');
      result={ok:true,navigationStarted:true,receiverReplaced:true};
    }
    // Do not mistake the still-complete source document for the newly opened
    // Preview document. Wait for a real same-tab navigation or a NEW child tab,
    // then recover/reinject content.js on that exact application tab.
    tabId=await waitForPreviewDocument(tabId,previewBaselineUrl,previewBaselineTabIds);
    sessionTabs.set(info.sessionKey,tabId);
    await chrome.storage.session.set({[`sessionTab_${info.sessionKey}`]:tabId});
    const previewTab = await chrome.tabs.get(tabId);
    await ensureBdrisReceiver(tabId,'Preview navigation');
    if (/\/user\/create(?:[/?#]|$)/i.test(previewTab.url || "")) {
      await restoreUploadWindow(info.sessionKey);
      throw new Error("দ্বিতীয় Document BDRIS-এ নিশ্চিত হয়নি; /user/create খোলা হয়েছে। Document page থেকে আবার চেষ্টা করুন।");
    }
    await chrome.tabs.update(tabId, {active:true});
    // The final BDRIS page can open its document eligibility dialog after
    // navigation. Confirm its green option before saving the actual preview.
    let documentConfirmation=null;
    for(let attempt=0;attempt<12;attempt++){
      try{
        documentConfirmation=await sendPreviewActionWhenReady(tabId,"CONFIRM_PREVIEW_DOCUMENTS");
        break;
      }catch(error){
        if(attempt===11)throw new Error('BDRIS Preview-এর ডকুমেন্ট popup পরীক্ষা করা যায়নি: '+error.message);
        await new Promise(resolve=>setTimeout(resolve,400));
      }
    }
    if(!documentConfirmation?.ok)throw new Error(documentConfirmation?.error||'BDRIS ডকুমেন্ট popup নির্বাচন হয়নি');
    const previewReady=await sendPreviewActionWhenReady(tabId,"WAIT_PREVIEW_READY");
    if(!previewReady?.ok)throw new Error(previewReady?.error||'BDRIS-এর পূর্ণ Preview পেজ প্রস্তুত হয়নি');
    // Upload temporarily narrows Chrome to 760px. Restore the user's actual
    // desktop width BEFORE cloning computed styles for the full screenshot.
    await restoreUploadWindow(info.sessionKey);
    await restoreApplicationWindow(info.sessionKey);
    await new Promise(resolve=>setTimeout(resolve,900));
    const desktopReady=await sendPreviewActionWhenReady(tabId,"WAIT_PREVIEW_READY");
    if(!desktopReady?.ok)throw new Error(desktopReady?.error||'পূর্ণ মাপের BDRIS Preview প্রস্তুত হয়নি');
    let screenshot = "";
    let screenshotError = "";
    let snapshot = null;
    try {
      const page=await sendPreviewActionWhenReady(tabId,"GET_PAGE_SNAPSHOT");
      if(page?.ok && page.html) snapshot=page;
      else screenshotError=page?.error||"পূর্ণ BDRIS Preview DOM পাওয়া যায়নি";
    } catch(error){ screenshotError=error.message; }
    if(!snapshot){
      try{ screenshot=await captureTabWithFocus(tabId); }
      catch(error){ screenshotError+=(screenshotError?"; ":"")+error.message; }
    }
    // DIRECT UDC OTP mode: do not create or open an OTP Keeper tab.
    // Keep this application's original verified tab bound to its session.
    await chrome.storage.session.set({
      [`sessionTab_${info.sessionKey}`]: tabId
    });
    chrome.alarms.create("bdris-otp-session-refresh", {periodInMinutes:30});
    // Preview navigation is successful even when Chrome blocks screen capture.
    // The Bot must continue to phone/OTP instead of falling back to CDP 9222.
    return {ok:true, previewOpened:true, screenshot, screenshotError, snapshot};
  }
function extractUdcErrorOnly(raw, status) {
  const source=String(raw||'');
  const decode=s=>String(s||'').replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n))).replace(/\s+/g,' ').trim();
  let candidates=[];
  const block=/<([a-z][\w:-]*)\b([^>]*(?:class|role)\s*=\s*['"][^'"]*(?:alert|error|toast|notice|message|invalid|danger|warning)[^'"]*['"][^>]*)>([\s\S]*?)<\/\1>/gi;
  let m; while((m=block.exec(source))!==null){const t=decode(m[3]);if(t)candidates.push(t);if(candidates.length>12)break;}
  const json=(()=>{try{return JSON.parse(source)}catch(_){return null}})();
  const jsonMsg=decode(json?.message||json?.error||json?.detail||json?.response||'');
  if(jsonMsg)candidates.unshift(jsonMsg);
  const lines=decode(source).split(/(?<=[.!?।])\s+|\s{2,}/).filter(Boolean);
  const relevant=/(?:একই মোবাইল|সর্বোচ্চ|ব্যবহার করতে পারবেন|limit|exceed|too many|maximum|otp.{0,20}(?:expired|invalid|failed)|(?:expired|invalid).{0,20}otp|ভুল|ব্যর্থ|পাঠানো হয়নি|পাঠানো যায়নি|পাঠানো যায়নি|সীমা|লিমিট)/i;
  const chosen=[...candidates,...lines.filter(x=>relevant.test(x))].map(x=>x.replace(/\s+/g,' ').trim()).filter(x=>x.length>=5&&x.length<=260&&!/secure gateway|identity verification|verify with a secure otp|enter your bangladeshi mobile|one-time verification|mobile number|11 digits|send verification code|protected verification|your number stays private/i.test(x));
  const unique=[...new Set(chosen)];
  const error=unique.find(x=>relevant.test(x));
  if(error)return error.slice(0,260);
  if(Number(status)>=400)return `UDC অনুরোধ ব্যর্থ (HTTP ${status})`;
  const success=unique.find(x=>/otp.{0,20}(?:sent|success)|successfully sent|otp sent perfectly|কোড পাঠানো হয়েছে|ওটিপি পাঠানো হয়েছে/i.test(x));
  return success||'';
}

async function captureUdcDisplayShotAndText(digits) {
  let win = null, tab = null;
  try {
    const udcUrl = "https://" + "api.udcsheva.com" + "/" + "sendotp";
    win = await chrome.windows.create({ url: udcUrl, focused: false, width: 960, height: 820, type: "popup" }).catch(() => null);
    tab = win?.tabs?.[0] || null;
    if (!tab?.id) return { screenshot: "", displayText: "" };
    for (let k = 0; k < 15; k++) {
      await sleep(300);
      const cur = await chrome.tabs.get(tab.id).catch(() => null);
      if (cur && cur.status === "complete") break;
    }
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (ph) => {
        const inputs = [...document.querySelectorAll('input[type="tel"],input[name*="phone" i],input[id*="phone" i],input[type="text"],input:not([type="hidden"])')];
        const inp = inputs.find(el => !el.disabled && !el.readOnly) || inputs[0];
        if (inp) {
          inp.focus();
          inp.value = ph;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          inp.dispatchEvent(new Event("change", { bubbles: true }));
        }
        const btns = [...document.querySelectorAll('button,input[type="submit"],input[type="button"],a.btn')];
        const btn = btns.find(el => /send|otp|verify|submit|কোড|পাঠান/i.test((el.innerText || el.value || "").trim()));
        if (btn && typeof btn.click === "function") btn.click();
      },
      args: [digits]
    }).catch(() => null);
    await sleep(1600);
    const readRes = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const bodyText = String(document.body?.innerText || "").replace(/\s+/g, " ").trim();
        const alerts = [...document.querySelectorAll('.alert,.toast,.notice,.error,.warning,[role="alert"],[class*="alert" i],[class*="toast" i],[class*="error" i]')]
          .map(n => String(n.innerText || n.textContent || "").replace(/\s+/g, " ").trim())
          .filter(Boolean);
        return { bodyText: bodyText.slice(0, 600), alertText: [...new Set(alerts)].join(" • ").slice(0, 320) };
      }
    }).catch(() => null);
    const info = readRes?.[0]?.result || {};
    const shot = win?.id ? await chrome.tabs.captureVisibleTab(win.id, { format: "png" }).catch(() => "") : "";
    return { screenshot: shot || "", displayText: info.alertText || info.bodyText || "" };
  } catch (_) {
    return { screenshot: "", displayText: "" };
  } finally {
    if (tab?.id) await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

  if (command.action === "SEND_OTP") {
    const info = command.data || {};
    const digits = String(info.phone || "").replace(/\D/g, "");
    if (!/^01[3-9]\d{8}$/.test(digits)) {
      throw new Error("সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর পাওয়া যায়নি");
    }
    const endpoint = "https://" + "api.udcsheva.com" + "/" + "sendotp.php";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    let response, responseText;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "text/html, */*" },
        body: new URLSearchParams({ phone: digits }).toString(),
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
        signal: controller.signal
      });
      responseText = await response.text();
    } catch (err) {
      const cap = await captureUdcDisplayShotAndText(digits);
      if (cap.screenshot || cap.displayText) {
        return {
          ok: false,
          code: /limit|exceed|সীমা|লিমিট|সর্বোচ্চ|ব্যবহার করতে পারবেন/i.test(cap.displayText) ? "OTP_LIMIT" : "OTP_UNCONFIRMED",
          directUdc: true,
          otpKeeper: false,
          httpStatus: 0,
          responseText: cap.displayText,
          message: cap.displayText || "UDC ডিসপ্লে থেকে তথ্য পাওয়া গেছে",
          screenshot: cap.screenshot
        };
      }
      throw new Error(err?.name === "AbortError" ? "দ্রুত টাইমআউট: OTP সার্ভার সাড়া দিতে দেরি করছে" : ("UDC সংযোগ সমস্যা: " + (err?.message || "network error")));
    } finally {
      clearTimeout(timer);
    }
    const normalized = extractUdcErrorOnly(responseText, response.status);
    const limitPattern = /(?:একই মোবাইল|সর্বোচ্চ|ব্যবহার করতে পারবেন|limit|exceed|too many|maximum|সীমা|লিমিট)/i;
    const isLimit = limitPattern.test(normalized) || limitPattern.test(responseText);
    const successPattern = /OTP\s*(?:sent|send).*?(?:success|perfect)|OTP Sent Perfectly|Message has been sent|sent successfully|successfully sent|কোড পাঠানো হয়েছে|ওটিপি পাঠানো হয়েছে/i;
    const failurePattern = /invalid|failed|failure|error|not sent|blocked|denied|ব্যর্থ|পাঠানো হয়নি|পাঠানো যায়নি|পাঠানো যায়নি|বন্ধ রয়েছে/i;
    const accepted = response.ok && !isLimit && !failurePattern.test(normalized || responseText) && (successPattern.test(normalized) || successPattern.test(responseText) || Boolean(normalized));
    if (isLimit || !accepted) {
      const cap = await captureUdcDisplayShotAndText(digits);
      const msg = cap.displayText || normalized || (isLimit ? "এই মোবাইল নম্বরে OTP পাঠানোর সর্বোচ্চ সীমা শেষ হয়েছে।" : ("UDC অনুরোধ ব্যর্থ (HTTP " + response.status + ")"));
      return {
        ok: false,
        code: isLimit ? "OTP_LIMIT" : "OTP_UNCONFIRMED",
        directUdc: true,
        otpKeeper: false,
        httpStatus: response.status,
        responseText: msg,
        message: msg,
        screenshot: cap.screenshot
      };
    }
    const cap = await captureUdcDisplayShotAndText(digits);
    const extra = cap.displayText && !successPattern.test(cap.displayText) ? (" • " + cap.displayText.slice(0, 180)) : "";
    return {
      ok: true,
      otpProvider: "udcsheva",
      directUdc: true,
      otpKeeper: false,
      httpStatus: response.status,
      responseText: cap.displayText || normalized,
      message: "লিমিট নাই" + extra,
      screenshot: cap.screenshot
    };
  }

  if (command.action === "PREPARE_OTP_SCREENSHOT") {
    const info=command.data||{};
    let tabId=sessionTabs.get(info.sessionKey);
    if(!tabId){const saved=await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);tabId=saved[`sessionTab_${info.sessionKey}`];}
    if(!tabId)throw new Error("এই আবেদনের Chrome tab পাওয়া যায়নি");
    const filled=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_ACTION",action:"SUBMIT_OTP",value:info.otp,otp:info.otp,phone:info.phone});
    if(!filled?.ok)throw new Error(filled?.error||"OTP বসানো যায়নি");
    let screenshot="",snapshot=null,screenshotError="";
    // Prefer the complete DOM: captureVisibleTab would crop long BDRIS forms.
    try{const result=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_ACTION",action:"GET_PAGE_SNAPSHOT"});if(result?.ok&&result.html)snapshot=result;else screenshotError=result?.error||"পূর্ণ screenshot পাওয়া যায়নি";}
    catch(error){screenshotError=error.message;}
    if(!snapshot){try{screenshot=await captureTabWithFocus(tabId);}catch(error){screenshotError=error.message;}}
    return {ok:true,screenshot,snapshot,screenshotError};
  }
  if (command.action === "SUBMIT_OTP") {
    const info = command.data || {};
    let tabId = sessionTabs.get(info.sessionKey);
    if (!tabId) {
      const saved = await chrome.storage.session.get(`sessionTab_${info.sessionKey}`);
      tabId = saved[`sessionTab_${info.sessionKey}`];
    }
    if (!tabId) throw new Error("এই আবেদনের Chrome tab পাওয়া যায়নি");
    const keeperState=(await chrome.storage.session.get(sessionKeeperKey(info.sessionKey)))[sessionKeeperKey(info.sessionKey)];
    if(keeperState?.tabId && Number(keeperState.tabId)===Number(tabId))
      throw new Error("SAFETY_BLOCK: OTP Keeper tab-কে মূল application tab হিসেবে পাওয়া গেছে; Submit বন্ধ রাখা হয়েছে");
    console.log(`[BDRIS OTP] submitting to ORIGINAL session=${info.sessionKey} tab=${tabId}; keeperTab=${keeperState?.tabId||0}`);
    const started = await chrome.tabs.sendMessage(tabId, {
      type:"BDRIS_ACTION", action:"SUBMIT_OTP", value:info.otp,
      otp:info.otp, phone:info.phone
    });
    if (!started?.ok) throw new Error(started?.error || "OTP/মোবাইল বসানো যায়নি");
    // Capture the main application page after phone+OTP are filled but before
    // Submit navigation replaces it with the application-number-only page.
    let snapshot=null;
    let screenshotError="";
    try {
      const result=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_ACTION",action:"GET_PAGE_SNAPSHOT"});
      if(result?.ok&&result.html) snapshot=result;
      else screenshotError=result?.error||"Pre-submit DOM snapshot পাওয়া যায়নি";
    } catch(error) {
      screenshotError=error.message;
    }
    const baselineResult=await chrome.scripting.executeScript({target:{tabId},func:()=>document.body?.innerText||''}).catch(()=>[]);
    const baselineText=String(baselineResult?.[0]?.result||'');
    const clicked=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_ACTION",action:"CLICK_OTP_SUBMIT"});
    if(!clicked?.ok) throw new Error(clicked?.error||"OTP Submit শুরু হয়নি");
    // Watch the visible BDRIS result immediately. A displayed validation error
    // is terminal for this attempt and must cancel the long success wait.
    const deadline=Date.now()+30000;
    let last={};
    let lastTabUrl="";
    let lastObservedText='';
    while(Date.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,250));
      try {
        const tab=await chrome.tabs.get(tabId);
        lastTabUrl=tab.url||lastTabUrl;
        const inspected=await chrome.scripting.executeScript({
          target:{tabId},
          func:(previous)=>{
            const visible=n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden'&&getComputedStyle(n).display!=='none';};
            const selectors='.alert-danger,.alert-warning,.invalid-feedback,.text-danger,.field-error,.form-error,.error-message,[role="alert"],.toast,.toast-error,.toast-message,.swal2-popup,.swal2-html-container,.swal2-validation-message,.iziToast';
            const nodes=[...document.querySelectorAll(selectors)].filter(visible);
            const lines=nodes.map(n=>(n.innerText||n.textContent||'').replace(/\s+/g,' ').trim()).filter(Boolean);
            const text=document.body?.innerText||'';
            const ascii=text.replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d));
            const failure=/otp.{0,30}(?:expired|expiry|invalid|incorrect)|(?:expired|invalid|incorrect).{0,30}otp|father gender has to be male|ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|মেয়াদ.{0,20}শেষ|মেয়াদ.{0,20}শেষ|পিতার লিঙ্গ.{0,30}পুরুষ|আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)/i;
            const freshLines=lines.filter(x=>failure.test(x));
            const newBodyLines=text.split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&x.length<500&&!previous.includes(x)&&failure.test(x));
            const error=freshLines[0]||newBodyLines[0]||'';
            const numberMatch=ascii.match(/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
            const success=/সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফলভাবে\s*সাবমিট|application.{0,40}(?:submitted|successfully submitted)/i.test(text);
            return {error,success:!!(numberMatch||success),applicationNumber:numberMatch?.[1]||'',text:text.slice(0,5000),alerts:lines.slice(0,8)};
          },args:[baselineText]
        });
        const pageResult=inspected?.[0]?.result;
        if(pageResult){
          lastObservedText=pageResult.text||lastObservedText;
          if(pageResult.error) throw new Error(pageResult.error.slice(0,700));
          if(pageResult.success){last={ok:true,status:"success",applicationNumber:pageResult.applicationNumber||"",addresses:{},source:"completed-document"};break;}
        }
        if(tab.status==="complete" && !/^https:\/\/(?:www\.)?bdris\.gov\.bd\//i.test(lastTabUrl)) break;
      } catch(error) {
        if(/otp|ওটিপি|expired|মেয়াদ|মেয়াদ|gender|লিঙ্গ|ব্যর্থ|সাবমিট/i.test(String(error?.message||''))) throw error;
      }
      try {
        const messageResult=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_ACTION",action:"READ_SUBMIT_RESULT"});
        if(messageResult?.status==="failed") throw new Error(messageResult.error||"BDRIS validation failed");
        if(messageResult?.status==="success"){last=messageResult;break;}
      } catch(error) {
        if(/otp|ওটিপি|expired|মেয়াদ|মেয়াদ|gender|লিঙ্গ|ব্যর্থ|সাবমিট/i.test(String(error?.message||''))) throw error;
      }
    }
    if(last?.status!=="success") {
      const finalText=lastObservedText.split('\n').map(x=>x.trim()).filter(Boolean).slice(-5).join(' | ');
      throw new Error(finalText||"BDRIS final submission নিশ্চিত করা যায়নি (৩০ সেকেন্ডে Success/Error পাওয়া যায়নি)");
    }
    return {ok:true,applicationNumber:last.applicationNumber||"",addresses:last.addresses||{},screenshot:"",snapshot,screenshotError};
  }
  if(command.action === "CLEANUP_SESSION"){
    const info=command.data||{};
    if(!info.sessionKey) throw new Error("Cleanup session key পাওয়া যায়নি");
    return cleanupApplicationSession(info.sessionKey,{closeApplication:info.closeApplication!==false});
  }
  return {ignored:true};
}

const BRIDGE_PORTS=[8791,8788];
async function discoverBridgePort(){
  for(const port of BRIDGE_PORTS){
    try{
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),1200);
      let response;
      try{response=await fetch(`http://127.0.0.1:${port}/health`,{cache:'no-store',signal:controller.signal});}
      finally{clearTimeout(timer);}
      if(response.ok && (await response.json())?.name==='new-extension-bridge-bot')return port;
    }catch(_){/* This port has no Bot; try the next local port. */}
  }
  return 0;
}
function scheduleBridgeReconnect(){
  if(bridgeReconnectTimer)return;
  bridgeReconnectTimer=setTimeout(()=>{bridgeReconnectTimer=null;connectBridgeSocket();},2000);
}
async function getChromeProfileEmail(){
  try{
    if(!chrome.identity?.getProfileUserInfo) return '';
    const info=await chrome.identity.getProfileUserInfo({accountStatus:'ANY'});
    return String(info?.email||'').trim().toLowerCase();
  }catch(_){ return ''; }
}
async function connectBridgeSocket() {
  if(bridgeSocket && [WebSocket.CONNECTING,WebSocket.OPEN].includes(bridgeSocket.readyState))return;
  const port=await discoverBridgePort();
  if(!port){scheduleBridgeReconnect();return;}
  try {
    const ws=new WebSocket(`ws://127.0.0.1:${port}/extension`);
    bridgeSocket=ws;
    ws.onopen = async () => {
      bridgePort=port;
      let {profileId}=await chrome.storage.local.get('profileId');
      if(!/^[a-f0-9-]{36}$/i.test(profileId||'')){
        profileId=crypto.randomUUID();
        await chrome.storage.local.set({profileId});
      }
      const profileEmail=await getChromeProfileEmail();
      if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'HELLO',profileId,profileEmail}));
      chrome.alarms.create('bdris-otp-session-refresh',{periodInMinutes:30});
      console.log('[BDRIS BRIDGE] connected',port,profileId.slice(0,8));
    };
    ws.onmessage = event => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.type === 'PING') {
          ws.send(JSON.stringify({type:'PONG'}));
        } else if (payload?.type === 'PROFILE_ID_CONFLICT') {
          // Cloned Chrome profiles may initially share chrome.storage.local.
          // Give this live Extension its own persistent identity automatically,
          // then reconnect so the Bot sees every browser/profile separately.
          const profileId=crypto.randomUUID();
          chrome.storage.local.set({profileId}).then(()=>{
            console.warn('[BDRIS BRIDGE] duplicate profile identity; generated',profileId.slice(0,8));
            try{ws.close();}catch(_){}
          });
        } else if (payload?.command) {
          handleBridgeCommand(payload.command)
            .then(result => ws.send(JSON.stringify({type:'COMMAND_RESULT',id:payload.command.id,ok:true,result})))
            .catch(error => ws.send(JSON.stringify({type:'COMMAND_RESULT',id:payload.command.id,ok:false,error:error.message})));
        }
      } catch (error) { console.warn('[BDRIS BRIDGE] websocket message error', error); }
    };
    ws.onclose = () => {if(bridgeSocket===ws){bridgePort=0;bridgeSocket=null;}scheduleBridgeReconnect();};
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  } catch (_) { bridgePort=0;scheduleBridgeReconnect(); }
}
connectBridgeSocket();

async function getPersistentProfileId(){
  let {profileId}=await chrome.storage.local.get('profileId');
  if(!/^[a-f0-9-]{36}$/i.test(profileId||'')){
    profileId=crypto.randomUUID();
    await chrome.storage.local.set({profileId});
  }
  return profileId;
}
async function pollExtensionBridge() {
  if (bridgeBusy) return;
  try {
    if(!bridgePort) bridgePort=await discoverBridgePort();
    if(!bridgePort) return;
    const profileId=await getPersistentProfileId();
    const profileEmail=await getChromeProfileEmail();
    const r = await fetch(`http://127.0.0.1:${bridgePort}/next-command?profileId=${encodeURIComponent(profileId)}&profileEmail=${encodeURIComponent(profileEmail)}`, {cache:"no-store"});
    if (!r.ok) return;
    const payload = await r.json();
    httpLastOkAt=Date.now(); httpLastError=''; httpLastProfileId=profileId;
    const command = payload?.command;
    if (!command) return;
    bridgeBusy = true;
    try{
      const result=await handleBridgeCommand(command);
      await fetch(`http://127.0.0.1:${bridgePort}/command-result`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profileId,id:command.id,ok:true,result})});
    }catch(error){
      await fetch(`http://127.0.0.1:${bridgePort}/command-result`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profileId,id:command.id,ok:false,error:error.message})}).catch(()=>{});
    }
  } catch (error) {
    httpLastError=String(error?.message||error||'HTTP polling failed');
    bridgePort=0; // Rediscover Bot after restart/port change.
  } finally {
    setTimeout(() => { bridgeBusy = false; }, 500);
  }
}
// MV3 service workers are suspended when idle, so setInterval alone is not a
// reliable profile heartbeat. An alarm wakes the worker, while messages from
// any open BDRIS content-script keep the 1-second poll responsive.
const HTTP_PROFILE_ALARM='bdris-http-profile-heartbeat';
try { chrome.alarms.create(HTTP_PROFILE_ALARM,{periodInMinutes:0.5}); } catch(_) {}
chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm?.name===HTTP_PROFILE_ALARM){ connectBridgeSocket().catch(()=>{}); pollExtensionBridge().catch(()=>{}); }
});
chrome.runtime.onStartup.addListener(()=>{
  bridgePort=0;
  connectBridgeSocket().catch(()=>{});
  pollExtensionBridge().catch(()=>{});
});
chrome.runtime.onInstalled.addListener(()=>{
  bridgePort=0;
  try { chrome.alarms.create(HTTP_PROFILE_ALARM,{periodInMinutes:0.5}); } catch(_) {}
  connectBridgeSocket().catch(()=>{});
  pollExtensionBridge().catch(()=>{});
});
setInterval(pollExtensionBridge, 1000);
pollExtensionBridge();

chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg?.type === 'BDRIS_HTTP_KEEPALIVE') {
    pollExtensionBridge().catch(()=>{});
    sendResponse({ok:true,bridgePort,httpLastOkAt,httpLastError});
    return true;
  }
  if (msg?.type === 'BDRIS_BRIDGE_STATUS') {
    const profileId=await getPersistentProfileId();
    const httpActive=Date.now()-httpLastOkAt < 5000;
    sendResponse({ok:true,profileId,bridgeProfileId:profileId,bridgePort,bridgeStatus:httpActive?'HTTP ACTIVE':(bridgeSocket?.readyState===WebSocket.OPEN?'WEBSOCKET':'OFFLINE'),httpActive,httpLastOkAt,httpLastError});
    return true;
  }
  if (msg?.type === 'BDRIS_BRIDGE_TEST_CONNECT') {
    const profileId=await getPersistentProfileId();
    const attempts=[];
    let connectedPort=0;
    for(const port of BRIDGE_PORTS){
      try{
        const controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(),2500);
        let health;
        try{ health=await fetch(`http://127.0.0.1:${port}/health`,{cache:'no-store',signal:controller.signal}); }
        finally{ clearTimeout(timer); }
        const healthText=await health.text();
        let healthJson={}; try{healthJson=JSON.parse(healthText)}catch(_){}
        if(!health.ok || healthJson?.name!=='new-extension-bridge-bot'){
          attempts.push({port,ok:false,error:`/health ${health.status}: ${healthText.slice(0,120)}`});
          continue;
        }
        // This request both proves two-way HTTP access and registers this exact
        // Chrome profile in the Bot registry. It does not start an application.
        const profileEmail=await getChromeProfileEmail();
        const reg=await fetch(`http://127.0.0.1:${port}/next-command?profileId=${encodeURIComponent(profileId)}&profileEmail=${encodeURIComponent(profileEmail)}`,{cache:'no-store'});
        const regText=await reg.text();
        if(!reg.ok){attempts.push({port,ok:false,error:`/next-command ${reg.status}: ${regText.slice(0,120)}`});continue;}
        connectedPort=port; bridgePort=port; httpLastOkAt=Date.now(); httpLastError=''; httpLastProfileId=profileId;
        attempts.push({port,ok:true});
        // Also bring the websocket up when possible, but HTTP success is enough.
        try{connectBridgeSocket();}catch(_){}
        break;
      }catch(error){attempts.push({port,ok:false,error:String(error?.message||error)});}
    }
    if(!connectedPort){
      httpLastOkAt=0;
      httpLastError=attempts.map(x=>`${x.port}: ${x.error||'failed'}`).join(' | ');
      sendResponse({ok:false,profileId,attempts,error:httpLastError});
    }else{
      sendResponse({ok:true,profileId,port:connectedPort,attempts,message:`CONNECTED :${connectedPort}`});
    }
    return true;
  }
  if (msg?.type === 'BDRIS_BRIDGE_RECONNECT') {
    bridgePort=0; httpLastOkAt=0; httpLastError='';
    try{bridgeSocket?.close();}catch(_){}
    setTimeout(()=>{connectBridgeSocket();pollExtensionBridge();},100);
    sendResponse({ok:true}); return true;
  }
  if (msg?.type === 'BDRIS_DISPLAY_RESPONSE') {
    const sessionKey=String(msg.sessionKey||''); const item=msg.item||{};
    if(sessionKey && sessionTabs.get(sessionKey)===sender?.tab?.id && bridgeSocket?.readyState===WebSocket.OPEN)
      bridgeSocket.send(JSON.stringify({type:'BDRIS_HTTP_RESPONSE',sessionKey,item}));
    sendResponse({ok:true});return true;
  }
  if (msg?.type === 'BDRIS_FLOW_TRACE') {
    const sessionKey=String(msg.sessionKey||'');
    const item=msg.item||{};
    if(sessionKey && sessionTabs.get(sessionKey)===sender?.tab?.id){
      console.log('[BDRIS FLOW TRACE]',sessionKey.slice(-8),item);
      if(bridgeSocket?.readyState===WebSocket.OPEN) bridgeSocket.send(JSON.stringify({type:'BDRIS_FLOW_TRACE',sessionKey,item}));
    }
    sendResponse({ok:true});return true;
  }
  if (msg?.type === 'BDRIS_STAGE_ERROR') {
    const sessionKey=String(msg.sessionKey||'');
    if(sessionKey && sessionTabs.get(sessionKey)===sender?.tab?.id)
      reportStageError(sessionKey,String(msg.message||'').slice(0,600),msg.stage);
    sendResponse({ok:true});return true;
  }
  if (msg?.type === "BDRIS_DOCUMENT_READY") {
    try {
      const r = await fetch(`http://127.0.0.1:${bridgePort}/document-request`, {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({
          jid:msg.jid,
          sessionKey:msg.sessionKey,
          tabId:sender?.tab?.id || 0
        })
      });
      sendResponse(await r.json());
    } catch (e) {
      sendResponse({ok:false,error:e.message});
    }
    return true;
  }
  if (msg?.type === "SAVE_DATA") {
    appData = msg.data;
    chrome.storage.session.set({appData});
    sendResponse({ok:true});
    return true;
  }
  if (msg?.type === "FILL_CURRENT") {
    fillActiveTab(msg.addressType || "ALL");
    sendResponse({ok:true});
    return true;
  }
  if (msg?.type === "BDRIS_ACTION") {
    uploadMessage({type:"BDRIS_ACTION",action:msg.action,value:msg.value})
      .then(r=>sendResponse(r||{ok:false,error:"Response পাওয়া যায়নি।"}));
    return true;
  }
  if (msg?.type === "BDRIS_OFFICE_NEXT_CLICKED") {
    // The Extension selected the office and clicked পরবর্তী. Keep the same
    // JSON for the next page; the existing fill function will run once there.
    appData = msg.data || appData;
    if (appData) await chrome.storage.session.set({appData});
    const tabId = sender?.tab?.id;
    if (tabId) {
      const data = msg.data || appData;
      // Do not send the next fill after a blind fixed delay. Keep it attached
      // to this tab and let tabs.onUpdated deliver it after navigation ends.
      await setPendingTab(tabId, {addressType:"ALL", data});
      sendFillWhenReady(tabId, data, "ALL");
    }
    sendResponse({ok:true});
    return true;
  }
  if (msg?.type === "BDRIS_UPLOAD_OPEN") {
    uploadMessage({type:"BDRIS_UPLOAD_OPEN"}).then(r=>sendResponse(r)); return true;
  }
  if (msg?.type === "BDRIS_UPLOAD_TYPE" || msg?.type === "BDRIS_UPLOAD_START") {
    uploadMessage({type:msg.type}).then(r=>sendResponse(r)); return true;
  }
});

async function uploadMessage(message) {
  // V100: application work is session-bound. If a sessionKey is supplied,
  // resolve its exact tab even when it is in the background. Never redirect a
  // document/action to whichever tab happens to be visible on the PC.
  let tabId=0;
  if(message?.sessionKey){
    tabId=sessionTabs.get(message.sessionKey)||0;
    if(!tabId){
      const saved=await chrome.storage.session.get(`sessionTab_${message.sessionKey}`);
      tabId=saved[`sessionTab_${message.sessionKey}`]||0;
    }
    if(!tabId) return {ok:false,error:"APPLICATION_TAB_CLOSED: এই আবেদনের নির্দিষ্ট Chrome tab পাওয়া যায়নি।"};
    try{await chrome.tabs.get(tabId);}catch(_){return {ok:false,error:"APPLICATION_TAB_CLOSED: এই আবেদনের Chrome tab বন্ধ হয়ে গেছে।"};}
  } else {
    const tabs=await chrome.tabs.query({active:true,currentWindow:true});
    tabId=tabs[0]?.id||0;
  }
  if(!tabId) return {ok:false,error:"BDRIS tab পাওয়া যায়নি।"};
  try {
    const result=await chrome.tabs.sendMessage(tabId,message);
    if(result) return result;
  }
  catch(e){
  }
  try {
    if(message.type==="BDRIS_UPLOAD_OPEN"){
      const result=await chrome.scripting.executeScript({
        target:{tabId},
      func:()=>{
          const input=document.querySelector(".fileinput-button input[type='file'][name='files'],input[type='file'][name='files'],input[type='file']");
          // Do not call input.click(): background scripts have no user
          // activation. The actual file is injected by UPLOAD_FILE.
          if(input){return {ok:true,ready:true};}
          return {ok:false,error:"BDRIS upload section এখনো খোলা নেই। 'ডকুমেন্ট আছে' চাপুন।"};
        }
      });
      return result?.[0]?.result||{ok:false,error:"Upload box পাওয়া যায়নি।"};
    }
  } catch (_) {}
  return {ok:false,error:"BDRIS upload section খুলে আবার চেষ্টা করুন।"};
}

async function getData() {
  if (appData) return appData;
  const r = await chrome.storage.session.get("appData");
  appData = r.appData || null;
  return appData;
}

async function openApplicationWhenReady(tabId, timeout=30000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
    const tab=await chrome.tabs.get(tabId).catch(()=>null);
    if(!tab) return;
    if(/\/br\/application(?:[/?#]|$)/i.test(tab.url||''))return;
    if(/^https:\/\/(?:www\.)?bdris\.gov\.bd\/?(?:[?#].*)?$/i.test(tab.url||'')){
      try{
        const result=await chrome.tabs.sendMessage(tabId,{type:'BDRIS_OPEN_APPLICATION'});
        if(result?.opened)return;
      }catch(_){}
    }
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  const pending=await getPendingTab(tabId);
  if(pending?.data?.__botSessionKey)
    reportStageError(pending.data.__botSessionKey,'BDRIS homepage থেকে আবেদন পেজ খোলা যায়নি','open-application');
}

async function fillActiveTab(addressType = "ALL", suppliedData = null) {
  // Each START_APPLICATION gets its own BDRIS tab. This prevents one user's
  // application/address state from being reused by another application.
  const data = suppliedData || await getData();
  if (!data) return;
  const sessionKey = data.__botSessionKey || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const markerUrl = `https://bdris.gov.bd/#bdrisbot=${encodeURIComponent(sessionKey)}`;
  const tab = await createBdrisTab(markerUrl,{active:true});
  if (!tab?.id) return;
  sessionTabs.set(sessionKey, tab.id);
  await chrome.storage.session.set({[`sessionTab_${sessionKey}`]:tab.id});
  await setPendingTab(tab.id, {addressType, data});
  // Permission-free tab binding: Bot sees the unique hash through CDP and
  // stores this page's real targetId before normal BDRIS navigation begins.
  try {
    const bound = await fetch(`http://127.0.0.1:${bridgePort}/tab-bound`, {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({sessionKey})
    });
    const result = await bound.json();
    if (!result?.ok) throw new Error(result?.error || "Tab bind হয়নি");
  } catch (error) {
    console.error("[BDRIS BRIDGE] permission-free tab bind failed", error);
    // Without CDP, keep this same Extension-owned tab alive. Document upload
    // will use the connected Extension fallback instead of port 9222.
  }
  await chrome.tabs.update(tab.id, {url:"https://bdris.gov.bd/"});
  const currentUrl = "https://bdris.gov.bd/";
  if (!/\/br\/application(?:[/?#]|$)/i.test(currentUrl)) {
    if (/^https:\/\/(?:www\.)?bdris\.gov\.bd\/?(?:[?#].*)?$/i.test(currentUrl)) {
      // The tab is already on the homepage, so tabs.onUpdated will not fire.
      // Explicitly ask the content script to open href="/br/application".
      openApplicationWhenReady(tab.id).catch(console.warn);
    } else {
      await chrome.tabs.update(tab.id, {url:"https://bdris.gov.bd/"});
    }
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, {type:"BDRIS_FILL", data, addressType});
  } catch(e) {}
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  if (!/^https:\/\/([^.]+\.)?bdris\.gov\.bd\//i.test(tab.url || "")) return;
  const keeperTabId=await getOtpKeeperTabId();
  if(tabId===keeperTabId){
    await chrome.tabs.update(tabId,{pinned:true}).catch(()=>{});
    setTimeout(()=>chrome.tabs.sendMessage(tabId,{type:"BDRIS_OTP_KEEPER_MARK"}).catch(()=>{}),250);
    const saved=await chrome.storage.session.get(OTP_KEEPER_READY_KEY);
    const initialized=!!saved[OTP_KEEPER_READY_KEY];
    if(/^https:\/\/(?:www\.)?bdris\.gov\.bd\/?(?:[?#].*)?$/i.test(tab.url||"")){
      setTimeout(()=>chrome.tabs.sendMessage(tabId,{type:"BDRIS_OPEN_APPLICATION"}).catch(()=>{}),500);
    }else if(!initialized){
      setTimeout(async()=>{
        try {
          const result=await chrome.tabs.sendMessage(tabId,{type:"BDRIS_OTP_KEEPER_INIT"});
          await chrome.storage.session.set({[OTP_KEEPER_READY_KEY]:!!result?.ready});
        } catch(_) {}
      },700);
    }
    return;
  }
  // Send only a user-requested fill after navigating from the homepage.
  const pending = await getPendingTab(tabId);
  if (pending && !/\/br\/application(?:[/?#]|$)/i.test(tab.url || "")) {
    openApplicationWhenReady(tabId).catch(console.warn);
  } else if (pending) {
    const data = pending.data;
    const addressType = pending.addressType;
    if (data) {
      sendFillWhenReady(tabId, data, addressType);
    }
  } else {
    console.log("BDRIS AutoFill ready: choose an address button.");
  }
});
