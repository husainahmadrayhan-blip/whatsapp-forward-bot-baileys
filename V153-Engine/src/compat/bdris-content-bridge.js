
(() => {
  if (window.__BDRIS_AUTOFILL_V346_ACTIVE__) return;
  window.__BDRIS_AUTOFILL_V346_ACTIVE__ = true;

// Keep the MV3 background worker awake while a BDRIS tab is open. This makes
// HTTP profile registration independent of a long-lived WebSocket/service-worker.
setInterval(()=>{
  try { window.__v154BridgeSend({type:'BDRIS_HTTP_KEEPALIVE'}).catch(()=>{}); } catch(_) {}
}, 1500);
try { window.__v154BridgeSend({type:'BDRIS_HTTP_KEEPALIVE'}).catch(()=>{}); } catch(_) {}

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Diagnostic trail: identifies the exact field and timing when BDRIS or
  // another script clears an address value. It does not change any value.
  const geoPrefixes = ["birthPlace", "permAddr", "prsntAddr"];
  const watchedIds = geoPrefixes.flatMap(p => [
    p+"Country", p+"Div", p+"Dist", p+"CityCorpCantOrUpazila",
    p+"PaurasavaOrUnion", p+"WardInCityCorp", p+"Area",
    p+"WardInPaurasavaOrUnion", p+"LocationId", p+"GeolocationId"
  ]);
  const diagnosticSnapshot = label => {
    const out = {};
    watchedIds.forEach(id => { const n = document.getElementById(id); if (n) out[id] = n.value; });
    console.groupCollapsed(`[BDRIS DIAGNOSTIC] ${label} ${new Date().toISOString()}`);
    console.table(out);
    console.trace("diagnostic call location");
    console.groupEnd();
  };
  const diagnosticRoot = document.querySelector("form") || document;
  function visibleBdrisError() {
    const selectors = '.toast,.toast-container > *,[class*="toast"],[class*="notification"],.alert:not(form .alert),[role="alert"]:not(form [role="alert"]),.swal2-container .swal2-popup,.sweet-alert .showSweetAlert,.modal.show > .modal-dialog .alert';
    return [...document.querySelectorAll(selectors)].filter(node => {
      const rect=node.getBoundingClientRect();
      return rect.width>0 && rect.height>0 && !node.closest('form,.form-group,.input-group,.field-wrapper');
    }).map(node => (node.innerText || node.textContent || '').replace(/\s+/g,' ').trim())
      .filter(text => text && !/^[×!\s]+$/.test(text)).slice(0,4).join(' | ').slice(0,550);
  }
  function reportStageFailure(stage, fallback) {
    const message=/^(?:CHILD_ORDER|PARENT_180_DAY)_(?:INPUT_REQUIRED|TIMEOUT):/.test(String(fallback||'')) ? String(fallback).slice(0,600) : [visibleBdrisError(),fallback].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(' | ').slice(0,600);
    window.__v154BridgeSend({type:'BDRIS_STAGE_ERROR',
      sessionKey:sessionStorage.getItem('bdrisBotSessionKey'),
      jid:sessionStorage.getItem('bdrisBotJid'),stage,message}).catch(()=>{});
  }
  function manualWarning(title, details) {
    let box = document.getElementById("bdris-autofill-warning");
    if (!box) {
      box = document.createElement("div");
      box.id = "bdris-autofill-warning";
      box.style.cssText = "position:fixed;z-index:2147483647;top:16px;right:16px;max-width:420px;background:#fff3cd;color:#664d03;border:2px solid #ffca2c;border-radius:8px;padding:14px;font:600 14px Arial;box-shadow:0 4px 18px #0004";
      document.body.appendChild(box);
    }
    box.innerHTML = `<div style="font-size:16px;margin-bottom:6px">⚠️ ${title}</div><div>${details}</div><div style="margin-top:8px;font-weight:400">এই field-টি BDRIS page-এ manually select করুন।</div>`;
    reportStageFailure(title, `${title}: ${String(details).replace(/<[^>]+>/g,' ')}`);
  }
  new MutationObserver(mutations => {
    for (const m of mutations) {
      const n = m.target?.closest?.("select,input,textarea");
      if (!n || !watchedIds.includes(n.id)) continue;
      if (m.type === "childList" || m.type === "attributes") {
        console.warn("[BDRIS DIAGNOSTIC] DOM changed", n.id, "value=", n.value,
          "options=", n.options?.length ?? "-");
        if (n.value === "" || n.value === "-1") diagnosticSnapshot("field cleared");
      }
    }
  }).observe(diagnosticRoot, {subtree:true, childList:true, attributes:true, attributeFilter:["value","selected","disabled","style"]});
  document.addEventListener("submit", () => {
    restoreExpectedGeoIds();
    diagnosticSnapshot("SUBMIT CAPTURE");
  }, true);
  ["input", "change", "blur"].forEach(type => document.addEventListener(type, e => {
    if (watchedIds.includes(e.target?.id)) {
      console.log("[BDRIS DIAGNOSTIC]", type, e.target.id, "=>", e.target.value);
    }
  }, true));
  console.info("[BDRIS DIAGNOSTIC] active. Watch console for 'DOM changed' and 'field cleared'.");

  const norm = v => String(v ?? "")
    .replace(/[০-৯]/g, d => "০১২৩৪৫৬৭৮৯".indexOf(d))
    .trim().replace(/\s+/g, " ").toLowerCase();
  const numberToken = v => {
    const m = norm(v).match(/(?:^|[^0-9])0*(\d{1,3})(?:[^0-9]|$)/);
    return m ? String(Number(m[1])) : "";
  };

  const bnDigits = s => String(s ?? "").replace(/[০-৯]/g, d => "০১২৩৪৫৬৭৮৯".indexOf(d));
  const enDigits = s => String(s ?? "").replace(/[০-৯]/g, d => "০১২৩৪৫৬৭৮৯".indexOf(d));

  function el(id) { return document.getElementById(id); }

  function setValue(node, value) {
    if (!node || value === undefined || value === null) return false;
    const proto = node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype :
                  node.tagName === "SELECT" ? HTMLSelectElement.prototype :
                  HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(node, String(value));
    else node.value = String(value);

    node.dispatchEvent(new Event("input", {bubbles:true}));
    node.dispatchEvent(new Event("change", {bubbles:true}));
    node.dispatchEvent(new Event("blur", {bubbles:true}));
    return true;
  }

  function fillText(id, value) {
    if (value === undefined || value === null || value === "") return false;
    return setValue(el(id), value);
  }

  // V126: BDRIS itself can sanitize a name during input/change/blur. That is why U+00AD
  // could disappear even when the Bot JSON was correct. For NAME fields only, fire the
  // normal events first, then restore the exact requested value through the native setter
  // without another sanitizing event. Address fields keep their existing cleaning rules.
  function fillNameText(id, value) {
    if (value === undefined || value === null || value === "") return false;
    const node=el(id);
    if(!node)return false;
    const exact=String(value);
    setValue(node, exact);
    const restore=()=>{
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if(setter)setter.call(node,exact); else node.value=exact;
      if(node.value!==exact)console.warn('[BDRIS AutoFill] exact name restore mismatch',id,JSON.stringify(exact));
    };
    restore();
    queueMicrotask(restore);
    setTimeout(restore,0);
    setTimeout(restore,50);
    return true;
  }

  function openAttachmentsWhenReady() {
    if (window.__BDRIS_ATTACH_READY_PROMISE) return window.__BDRIS_ATTACH_READY_PROMISE;
    window.__BDRIS_ATTACH_READY_PROMISE = new Promise(resolve => {
      const started = Date.now();
      const tick = () => {
        const modal=[...document.querySelectorAll('.modal.show,.modal.in,[role="dialog"]')]
          .find(node=>node.getClientRects().length>0&&/অ্যাটাচমেন্ট|ডকুমেন্ট|attachment/i.test(node.innerText||''));
        if(modal){
          const agree=[...modal.querySelectorAll('button,input[type="button"],input[type="submit"]')]
            .find(node=>node.getClientRects().length>0&&/আমার কাছে.*ডকুমেন্ট.*আছে/.test((node.innerText||node.value||'').replace(/\s+/g,' ')));
          if(agree&&!modal.dataset.bdrisAvailabilityAccepted){
            modal.dataset.bdrisAvailabilityAccepted='1';agree.click();
            console.log('[BDRIS AutoFill] attachment availability confirmed after DOB');
          }
          if(Date.now()-started<60000){setTimeout(tick,250);return;}
          console.warn('[BDRIS AutoFill] attachment availability dialog remained open');resolve(false);return;
        }
        const b = el("hasAttachmentsBtn");
        const enabled = b && !b.disabled && b.getAttribute("aria-disabled") !== "true";
        if (enabled && !b.dataset.bdrisClicked) {
          b.dataset.bdrisClicked = "1";
          b.click();
          console.log("[BDRIS AutoFill] document section opened after button became enabled");
          const inputStarted = Date.now();
          const waitForInput = () => {
            const availability=[...document.querySelectorAll('.modal.show,.modal.in,[role="dialog"]')]
              .find(node=>node.getClientRects().length>0&&/অ্যাটাচমেন্ট|ডকুমেন্ট|attachment/i.test(node.innerText||''));
            if(availability&&!availability.dataset.bdrisAvailabilityAccepted){
              const agree=[...availability.querySelectorAll('button,input[type="button"],input[type="submit"]')]
                .find(node=>/আমার কাছে.*ডকুমেন্ট.*আছে/.test((node.innerText||node.value||'').replace(/\s+/g,' ')));
              if(agree){availability.dataset.bdrisAvailabilityAccepted='1';agree.click();}
            }
            const input = document.querySelector("input[type='file'][name='files'],input[type='file']");
            if (input && (!availability||availability.getClientRects().length===0)) {
              console.log("[BDRIS AutoFill] upload input ready");
              resolve(true);
              return;
            }
            if (Date.now() - inputStarted < 15000) { setTimeout(waitForInput, 200); return; }
            console.warn("[BDRIS AutoFill] upload input was not created after document button click");
            resolve(false);
          };
          setTimeout(waitForInput, 200);
          return;
        }
        if (b && b.dataset.bdrisClicked) {
          const input = document.querySelector("input[type='file'][name='files'],input[type='file']");
          if (input) { resolve(true); return; }
        }
        if (Date.now() - started < 60000) { setTimeout(tick, 250); return; }
        console.warn("[BDRIS AutoFill] document button did not become enabled within 60 seconds");
        resolve(false);
      };
      tick();
    });
    return window.__BDRIS_ATTACH_READY_PROMISE;
  }

  function notifyDocumentReady(data) {
    // Direct React Apply sessions have a sessionKey but intentionally no WhatsApp jid.
    // The Playwright host routes this event by sessionKey; requiring jid here
    // silently drops the Direct Apply document-ready signal.
    const jid = data?.__botJid || sessionStorage.getItem("bdrisBotJid") || "";
    const nameKey = String(window.name || "").startsWith("BDRIS_BOT:")
      ? String(window.name).slice("BDRIS_BOT:".length) : "";
    const sessionKey = data?.__botSessionKey || sessionStorage.getItem("bdrisBotSessionKey") || nameKey;
    if (!sessionKey) return;
    window.__v154BridgeSend({type:"BDRIS_DOCUMENT_READY", jid, sessionKey});
  }

  // Display-only capture: no fetch/XHR/network response interception is installed.
  // Capture page-side validation/toast messages as well as network responses.
  // Some BDRIS validations (for example, 'Father gender has to be male') are
  // rendered directly in the DOM and never appear in fetch/XHR response bodies.
  // Only page-level notification surfaces are captured. Inline field hints
  // (e.g. .text-danger / .invalid-feedback) are not result messages.
  const pageNoticeSelectors = [
    '.toast','.toast-container > *','[class*="toast"]','[class*="notification"]',
    '.alert:not(form .alert)','[role="alert"]:not(form [role="alert"])',
    '.message-box','.status-message','#message','#messages',
    '.swal2-container .swal2-popup','.sweet-alert .showSweetAlert',
    '.modal.show > .modal-dialog .alert'
  ].join(',');
  const sentPageNotices = new Map();
  let noticeScanQueued = false;
  let activeDisplayAction = null;
  const visibleMessageText = node => String(node?.innerText || node?.textContent || '')
    .replace(/[\t\r\n]+/g,' ').replace(/\s+/g,' ').trim();
  const isVisibleDisplayNode = node => {
    if(!node || !node.getBoundingClientRect)return false;
    const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
    if(!rect.width||!rect.height||style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)return false;
    for(let p=node.parentElement;p&&p!==document.documentElement;p=p.parentElement){
      const ps=getComputedStyle(p);
      if(ps.display==='none'||ps.visibility==='hidden'||Number(ps.opacity)===0)return false;
    }
    return true;
  };
  // Only messages that appear/change after a real user/bot button action are forwarded.
  // This deliberately prevents static instructions and validation hints from being
  // misreported as errors.
  document.addEventListener('click',event=>{
    const button=event.target?.closest?.('button,[role="button"],input[type="button"],input[type="submit"],a.btn,.btn');
    if(!button)return;
    const baseline=new Set();
    for(const n of document.querySelectorAll(pageNoticeSelectors)){
      if(isVisibleDisplayNode(n)){
        const t=visibleMessageText(n);
        if(t)baseline.add(t.toLowerCase());
      }
    }
    activeDisplayAction={at:Date.now(),baseline,buttonText:visibleMessageText(button).slice(0,100)};
    setTimeout(()=>{if(activeDisplayAction&&Date.now()-activeDisplayAction.at>15000)activeDisplayAction=null;},15100);
  },true);
  function scanBdrisPageNotices(){
    noticeScanQueued=false;
    const sessionKey=sessionStorage.getItem('bdrisBotSessionKey');
    if(!sessionKey||!activeDisplayAction||Date.now()-activeDisplayAction.at>15000)return;
    const now=Date.now();
    const candidates=[...document.querySelectorAll(pageNoticeSelectors)]
      .filter(isVisibleDisplayNode)
      .filter(node=>!node.closest('form,.form-group,.input-group,.form-floating,.field-wrapper'))
      .map(node=>({node,message:visibleMessageText(node)}))
      .filter(x=>x.message&&x.message.length>=3&&x.message.length<=700)
      .filter(x=>!x.node.closest('#bdris-autofill-warning'))
      .filter(x=>!/^(\u00d7|!|\u26a0|\u2713|\u2715)+$/.test(x.message))
      // Prefer the smallest visible container to avoid forwarding an entire modal/page.
      .sort((a,b)=>a.message.length-b.message.length);
    const emitted=new Set();
    for(const {node,message} of candidates){
      const key=message.toLowerCase();
      if(activeDisplayAction.baseline.has(key)||emitted.has(key))continue;
      // Do not forward the static "review before submit" disclaimer or generic field prompts.
      if(/আবেদনপত্রটি সাবমিট করার পূর্বে|once submitted|cannot be edited after submission/i.test(message))continue;
      if(/^(অনুগ্রহ করে ঘরটি পূরণ করুন|click to select your birth date)$/i.test(message))continue;
      const previous=sentPageNotices.get(key)||0;
      if(now-previous<12000)continue;
      sentPageNotices.set(key,now);emitted.add(key);
      const cls=String(node.className||'').toLowerCase();
      const isError=node.matches('.alert-danger,.toast-error,[class*="toast-error"],.swal2-popup.swal2-icon-error,.modal.show .alert-danger') ||
        /(^|\s)(alert-danger|toast-error)(\s|$)/.test(cls) || /toast.*(error|danger)|(error|danger).*toast/.test(cls);
      const isSuccess=node.matches('.alert-success,.text-success,.toast-success')||/alert-success|text-success|toast-success/.test(cls);
      const item={at:new Date().toISOString(),source:'BDRIS_DISPLAY',method:'DISPLAY',
        actionId:'click-'+activeDisplayAction.at,action:activeDisplayAction.buttonText||'BDRIS Button Click',
        kind:isError?'validation-error':(isSuccess?'success':'page-notice'),
        stage:'after-button-click',status:null,ok:!isError,path:location.pathname.slice(0,160),
        title:'BDRIS Display Message',
        message:message.replace(/(?:\b\d{10,17}\b)/g,'[নম্বর গোপন]').slice(0,500)};
      window.__v154BridgeSend({type:'BDRIS_DISPLAY_RESPONSE',sessionKey,item}).catch(()=>{});
      console.info('[BDRIS CLICK DISPLAY MESSAGE]',item);
    }
    for(const [key,time] of sentPageNotices)if(now-time>60000)sentPageNotices.delete(key);
  }
  function queueBdrisPageNoticeScan(){
    if(noticeScanQueued)return;
    noticeScanQueued=true;
    setTimeout(scanBdrisPageNotices,80);
  }
  try{
    const noticeObserver=new MutationObserver(queueBdrisPageNoticeScan);
    noticeObserver.observe(document.documentElement||document,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','aria-hidden','aria-live','role']});
    document.addEventListener('DOMContentLoaded',queueBdrisPageNoticeScan,{once:true});
  }catch(error){console.warn('[BDRIS PAGE NOTICE] observer install failed',error);}

  const flowTrace=[];
  function pushFlowTrace(stage, extra={}) {
    const item={at:new Date().toISOString(),stage,visibility:document.visibilityState,hidden:document.hidden,
      focus:document.hasFocus(),ready:document.readyState,href:location.href,...extra};
    flowTrace.push(item); if(flowTrace.length>30)flowTrace.shift();
    console.log('[BDRIS FLOW TRACE]',item);
    window.__v154BridgeSend({type:'BDRIS_FLOW_TRACE',sessionKey:sessionStorage.getItem('bdrisBotSessionKey'),item}).catch(()=>{});
    return item;
  }
  function flowTraceSummary(){
    return flowTrace.slice(-12).map(x=>`${x.stage}[vis=${x.visibility},focus=${x.focus},ready=${x.ready}]`).join(' -> ');
  }
  function isChildOrderError(text) {
    const raw = String(text || '');
    const domErr = ['#motherBrn-error', '#fatherBrn-error', '#motherBrnError', '#fatherBrnError']
      .map(sel => {
        const n = document.querySelector(sel);
        return n && n.offsetParent !== null ? (n.innerText || n.textContent || '') : '';
      })
      .join(' ');
    const combined = `${raw} ${domErr}`;
    return /সন্তান.{0,80}(ক্রম|সংখ্যা|ইতিমধ্যে|আছে)|child\s*(?:order|number)|(?:mother|father).{0,120}already\s*(?:has|have)?\s*(?:a\s*)?\d+(?:st|nd|rd|th)?\s*child|already\s*(?:has|have)?\s*(?:a\s*)?\d+(?:st|nd|rd|th)?\s*child/i.test(combined);
  }
  function is180DayGapError(text) {
    const raw = String(text || '');
    const domErr = ['#motherBrn-error', '#fatherBrn-error', '#motherBrnError', '#fatherBrnError', '#motherDob-error', '#fatherDob-error']
      .map(sel => {
        const n = document.querySelector(sel);
        return n && n.offsetParent !== null ? (n.innerText || n.textContent || '') : '';
      })
      .join(' ');
    const combined = `${raw} ${domErr}`;
    return /difference\s+of\s+age\s+among\s+children|at\s+least\s*180\s*days|180\s*(?:days|দিন)|১৮০\s*(?:দিন|দিনের)|সন্তানদের?\s*বয়সের?\s*পার্থক্য/i.test(combined);
  }
  
  function parseParent180ReplyPayload(rawValue) {
    if (rawValue && typeof rawValue === 'object') {
      const roleRaw = String(rawValue.role || rawValue.target || '').toLowerCase();
      const role = /father|পিতা|বাবা/.test(roleRaw) ? 'father' : 'mother';
      return {
        role,
        brn: String(rawValue.brn || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '').slice(0, 17),
        birthDate: String(rawValue.birthDate || rawValue.dob || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).trim(),
        nameBn: String(rawValue.nameBn || rawValue.name_bn || '').trim(),
        nameEn: String(rawValue.nameEn || rawValue.name_en || '').trim()
      };
    }
    const text = String(rawValue || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));
    let role = 'mother';
    if (/(?:পিতা|বাবা|father)\s*(?:এর|র)?\s*(?:brn|dob|নাম|name)/i.test(text) && !/(?:মাতা|মা|mother)/i.test(text)) {
      role = 'father';
    }
    const brnMatch = text.match(/(?:brn|জন্ম\s*নিবন্ধন(?:\s*নম্বর)?|ubn)?[^0-9]{0,20}(\d{17})(?!\d)/i) || text.match(/\b(\d{17})\b/);
    const brn = brnMatch ? brnMatch[1] : '';
    const dobMatch = text.match(/(?:dob|birth\s*date|জন্ম\s*(?:তারিখ|নিবন্ধন\s*তারিখ))?[^0-9]{0,20}(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/i) || text.match(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\b/);
    const birthDate = dobMatch ? dobMatch[1] : '';
    let nameBn = '';
    const bnLabel = text.match(/(?:নাম\s*\(?বাংলা\)?|বাংলা\s*নাম|name\s*\(?bn\)?)\s*[:：\-]?\s*([^\r\n]+)/i);
    if (bnLabel) {
      nameBn = bnLabel[1].replace(/\s*(?:name\s*\(?en\)?|brn|dob).*$/i, '').trim();
    }
    let nameEn = '';
    const enLabel = text.match(/(?:name\s*\(?en\)?|ইংরেজি\s*নাম|english\s*name)\s*[:：\-]?\s*([^\r\n]+)/i);
    if (enLabel) {
      nameEn = enLabel[1].replace(/\s*(?:brn|dob|নাম).*$/i, '').trim();
    }
    if (!nameBn || !nameEn) {
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (brn && line.includes(brn)) continue;
        if (birthDate && line.includes(birthDate)) continue;
        const cleaned = line.replace(/^(?:নাম\s*\(?বাংলা\)?|বাংলা\s*নাম|name\s*\(?en\)?|ইংরেজি\s*নাম|brn|dob|মাতা|পিতা)\s*[:：\-]?\s*/i, '').trim();
        if (!cleaned) continue;
        if (!nameBn && /[\u0980-\u09FF]/.test(cleaned) && !/[A-Za-z]{3,}/.test(cleaned)) {
          nameBn = cleaned;
        } else if (!nameEn && /[A-Za-z]{2,}/.test(cleaned) && !/[\u0980-\u09FF]/.test(cleaned)) {
          nameEn = cleaned;
        }
      }
    }
    return { role, brn, birthDate, nameBn, nameEn };
  }

  let parent180Waiter = null;
  async function recover180DayParentAndAdvance(buttonSelector, nextSelector, initialError = '') {
    const sessionKey = sessionStorage.getItem('bdrisBotSessionKey');
    if (!sessionKey) { reportStageFailure('পিতা-মাতার তথ্য', 'Session key পাওয়া যায়নি'); return false; }
    if (parent180Waiter) { try { clearTimeout(parent180Waiter.timer); } catch (_) {} parent180Waiter = null; }
    let promptMsg = initialError || visibleBdrisError() || 'Difference of age among children needs to be at least 180 days';
    for (let attempt = 0; attempt < 8; attempt++) {
      let notifyReady;
      const ready = new Promise(resolve => { notifyReady = resolve; });
      const updatePromise = new Promise(resolve => {
        const timer = setTimeout(() => { if (parent180Waiter?.resolve === resolve) parent180Waiter = null; resolve(null); }, 10 * 60 * 1000);
        parent180Waiter = { resolve, timer, sessionKey };
        notifyReady();
      });
      await ready;
      reportStageFailure('পিতা-মাতার তথ্য', `PARENT_180_DAY_INPUT_REQUIRED: ${promptMsg} | মাতার/পিতার নতুন BRN, DOB, বাংলা ও ইংরেজি নাম দিন`);
      const payload = await updatePromise;
      if (!payload) { reportStageFailure('পিতা-মাতার তথ্য', 'PARENT_180_DAY_TIMEOUT: ১০ মিনিটে নতুন তথ্য পাওয়া যায়নি'); return false; }
      const u = parseParent180ReplyPayload(payload);
      if (!u.brn || u.brn.length !== 17) {
        promptMsg = '১৭ ডিজিটের সঠিক BRN পাওয়া যায়নি; আবার BRN, DOB, বাংলা ও ইংরেজি নাম দিন';
        continue;
      }
      const role = u.role;
      const prefix = role === 'father' ? 'father' : 'mother';
      fillText(`${prefix}Brn`, u.brn);
      if (u.birthDate) fillText(`${prefix}BirthDate`, u.birthDate);
      if (u.nameBn) fillNameText(`${prefix}NameBn`, u.nameBn);
      if (u.nameEn) fillNameText(`${prefix}NameEn`, u.nameEn);
      const checkBtn = document.getElementById(role === 'father' ? 'father-check' : 'mother-check');
      if (checkBtn && !checkBtn.disabled) {
        checkBtn.click();
        await sleep(1600);
      }
      const button = document.querySelector(buttonSelector);
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') {
        promptMsg = visibleBdrisError() || 'Verify সম্পন্ন হয়নি; আবার নতুন BRN/DOB/নাম দিন';
        continue;
      }
      const before = visibleBdrisError();
      pushFlowTrace('PARENT_180_DAY_RETRY', { role, attempt: attempt + 1 });
      button.click();
      const deadline = Date.now() + 10000;
      let still180 = false;
      while (Date.now() < deadline) {
        await sleep(300);
        const next = document.querySelector(nextSelector), previous = document.querySelector(buttonSelector);
        if (next && next.offsetParent !== null && (!previous || previous.offsetParent === null)) {
          pushFlowTrace('PARENT_180_DAY_ACCEPTED', { role, attempt: attempt + 1 });
          return true;
        }
        const err = visibleBdrisError();
        if (err && err !== before) {
          if (is180DayGapError(err)) { still180 = true; promptMsg = err; break; }
          if (isChildOrderError(err)) { return await recoverChildOrderAndAdvance(buttonSelector, nextSelector, err); }
          reportStageFailure('পিতা-মাতার তথ্য', err);
          return false;
        }
      }
      if (!still180) promptMsg = visibleBdrisError() || '১৮০ দিনের সমস্যা এখনো রয়েছে; নতুন BRN, DOB, বাংলা ও ইংরেজি নাম দিন';
    }
    reportStageFailure('পিতা-মাতার তথ্য', '১৮০ দিনের ত্রুটিতে সর্বোচ্চ চেষ্টা শেষ');
    return false;
  }

  // Auto-chain child order 1..11 before falling back to manual WhatsApp prompt.
  let childOrderWaiter=null;
  async function recoverChildOrderAndAdvance(buttonSelector,nextSelector,initialError='') {
    const select=el('thChild'); if(!select){reportStageFailure('সন্তান ক্রম','thChild select পাওয়া যায়নি');return false;}
    const sessionKey=sessionStorage.getItem('bdrisBotSessionKey');
    if(!sessionKey){reportStageFailure('সন্তান ক্রম','Session key পাওয়া যায়নি');return false;}
    if(childOrderWaiter){try{clearTimeout(childOrderWaiter.timer);}catch(_){}childOrderWaiter=null;}
    const initialVal=String(select.value||'').trim();
    const tried=new Set();
    let retriedInitial=false;
    let lastErr=String(initialError||visibleBdrisError()||'BDRIS সন্তান ক্রম গ্রহণ করেনি');
    for(let orderNum=1;orderNum<=11;orderNum++) {
      const candidate=String(orderNum);
      if(tried.has(candidate))continue;
      const option=findOption(select,candidate);
      if(!option)continue;
      if(initialVal && String(option.value)===initialVal && retriedInitial)continue;
      if(initialVal && String(option.value)===initialVal)retriedInitial=true;
      tried.add(candidate);
      select.value=option.value;fireSelectEvents(select);await sleep(450);
      const button=document.querySelector(buttonSelector);
      if(!button||button.disabled||button.getAttribute('aria-disabled')==='true'){
        reportStageFailure('সন্তান ক্রম','Next button পাওয়া যায়নি');return false;
      }
      const before=visibleBdrisError();
      pushFlowTrace('CHILD_ORDER_AUTO_RETRY',{orderNum,optionValue:option.value});
      button.click();
      const deadline=Date.now()+9000;
      let hitNonChildError='';
      while(Date.now()<deadline){
        await sleep(300);
        const next=document.querySelector(nextSelector),previous=document.querySelector(buttonSelector);
        if(next && next.offsetParent!==null && (!previous||previous.offsetParent===null)){
          pushFlowTrace('CHILD_ORDER_AUTO_ACCEPTED',{orderNum,optionValue:option.value});return true;
        }
        const err=visibleBdrisError();
        if(err && err!==before){
          lastErr=err;
          if(!isChildOrderError(err)){hitNonChildError=err;break;}
          break;
        }
      }
      if(hitNonChildError){
        reportStageFailure('সন্তান ক্রম',hitNonChildError);return false;
      }
      lastErr=visibleBdrisError()||lastErr;
    }
    let nextPrompt=`${lastErr}; ১–১১ অটো লোপে মেলেনি, সঠিক ক্রম লিখুন`;
    for(let attempt=0;attempt<11;attempt++) {
      // Install the waiter BEFORE telling WhatsApp, so a fast reply cannot be lost.
      let notifyReady;
      const ready=new Promise(resolve=>{notifyReady=resolve;});
      const candidatePromise=new Promise(resolve=>{
        const timer=setTimeout(()=>{if(childOrderWaiter?.resolve===resolve)childOrderWaiter=null;resolve(null);},10*60*1000);
        childOrderWaiter={resolve,timer,sessionKey};
        notifyReady();
      });
      await ready;
      reportStageFailure('সন্তান ক্রম',`CHILD_ORDER_INPUT_REQUIRED: ${nextPrompt || 'আবার ১–১১ লিখুন'}`);
      const candidate=await candidatePromise;
      if(!candidate){reportStageFailure('সন্তান ক্রম','CHILD_ORDER_TIMEOUT: ১০ মিনিটে কোনো সংখ্যা পাওয়া যায়নি');return false;}
      const option=findOption(select,candidate);
      if(!option){nextPrompt=`${candidate} এই BDRIS dropdown-এ নেই`;continue;}
      select.value=option.value;fireSelectEvents(select);await sleep(400);
      const button=document.querySelector(buttonSelector);
      if(!button||button.disabled){reportStageFailure('সন্তান ক্রম','Next button পাওয়া যায়নি');return false;}
      const before=visibleBdrisError();pushFlowTrace('CHILD_ORDER_USER_RETRY',{candidate});button.click();
      const deadline=Date.now()+9000;
      while(Date.now()<deadline){
        await sleep(300);
        const next=document.querySelector(nextSelector),previous=document.querySelector(buttonSelector);
        if(next && next.offsetParent!==null && (!previous||previous.offsetParent===null)){
          pushFlowTrace('CHILD_ORDER_ACCEPTED',{candidate});return true;
        }
        const err=visibleBdrisError();
        if(err&&err!==before){
          if(!isChildOrderError(err)){reportStageFailure('সন্তান ক্রম',err);return false;}
          break;
        }
      }
      nextPrompt=`${visibleBdrisError()||'পরবর্তী ধাপ খোলেনি'}; আবার ১–১১ লিখুন`;
    }
    reportStageFailure('সন্তান ক্রম','সন্তান ক্রমের সর্বোচ্চ চেষ্টা শেষ');return false;
  }

  async function clickNextWhenReady(selector, label, nextSelector, timeout = 20000) {
    pushFlowTrace(`${label}:WAIT_BUTTON`,{selector,nextSelector});
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const button = document.querySelector(selector);
      if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true" && button.offsetParent !== null) {
        const beforeError=visibleBdrisError();
        pushFlowTrace(`${label}:CLICK_BEFORE`,{buttonText:String(button.innerText||button.value||'').trim(),beforeError});
        button.click();
        pushFlowTrace(`${label}:CLICK_AFTER`);
        console.log("[BDRIS AutoFill] next clicked", label, selector);
        const stepDeadline=Date.now()+timeout;
        let lastHref=location.href;
        let childErrorFirstSeen=0;
        const childStage=label==='পিতা-মাতার নিবন্ধন যাচাই';
        while(Date.now()<stepDeadline){
          await sleep(300);
          if(location.href!==lastHref){pushFlowTrace(`${label}:URL_CHANGED`,{from:lastHref,to:location.href});lastHref=location.href;}
          const next=document.querySelector(nextSelector);
          const previous=document.querySelector(selector);
          if(next && (next.offsetParent !== null || (label==='ঠিকানা' && next.matches('input[type=file]'))) && (!previous || previous.offsetParent===null)){
            pushFlowTrace(`${label}:NEXT_READY`,{nextFound:true}); return true;
          }
          const error=visibleBdrisError();
          // BDRIS sometimes keeps the SAME validation text after Next, so
          // comparing against beforeError alone misses the child-order failure.
          // Allow a short response window to avoid treating an old warning as
          // a fresh failure before the server has processed this click.
          const parentBrnErr = ['#motherBrn-error','#fatherBrn-error']
            .map(s=>{const n=document.querySelector(s);return n&&n.offsetParent!==null?(n.innerText||n.textContent||'').trim():'';})
            .filter(Boolean).join(' | ');
          const effError = error || parentBrnErr;
          if(childStage && is180DayGapError(effError)) {
            if(!childErrorFirstSeen) childErrorFirstSeen=Date.now();
            if(effError!==beforeError || Date.now()-childErrorFirstSeen>=1200) {
              pushFlowTrace(`${label}:PARENT_180_DAY_DETECTED`,{error:effError});
              const recovered=await recover180DayParentAndAdvance(selector,nextSelector,effError);
              if(recovered)return true;
              return false;
            }
          } else if(childStage && (isChildOrderError(effError) || parentBrnErr)) {
            if(!childErrorFirstSeen) childErrorFirstSeen=Date.now();
            if(effError!==beforeError || Date.now()-childErrorFirstSeen>=1200) {
              pushFlowTrace(`${label}:CHILD_ORDER_DETECTED`,{error:effError,unchanged:effError===beforeError});
              const recovered=await recoverChildOrderAndAdvance(selector,nextSelector,effError);
              if(recovered)return true;
              return false;
            }
          } else childErrorFirstSeen=0;
          if(error && error!==beforeError){
            pushFlowTrace(`${label}:BDRIS_ERROR`,{error});
            if(is180DayGapError(error)){ const recovered=await recover180DayParentAndAdvance(selector,nextSelector,error); if(recovered)return true; return false; }
            if(isChildOrderError(error)){ const recovered=await recoverChildOrderAndAdvance(selector,nextSelector,error); if(recovered)return true; }
            reportStageFailure(label,`${error} | TRACE: ${flowTraceSummary()}`);return false;
          }
        }
        if(childStage){
          const lastError=visibleBdrisError();
          const parentBrnErr = ['#motherBrn-error','#fatherBrn-error']
            .map(s=>{const n=document.querySelector(s);return n&&n.offsetParent!==null?(n.innerText||n.textContent||'').trim():'';})
            .filter(Boolean).join(' | ');
          const effLastErr = lastError || parentBrnErr || 'child-order-timeout-auto-chain';
          if(is180DayGapError(effLastErr)){
            pushFlowTrace(`${label}:PARENT_180_DAY_TIMEOUT_RECOVERY`,{error:effLastErr});
            if(await recover180DayParentAndAdvance(selector,nextSelector,effLastErr))return true;
            return false;
          }
          if(isChildOrderError(effLastErr) || parentBrnErr || document.querySelector('#thChild')){
            pushFlowTrace(`${label}:CHILD_ORDER_TIMEOUT_RECOVERY`,{error:effLastErr});
            if(await recoverChildOrderAndAdvance(selector,nextSelector,effLastErr))return true;
            return false;
          }
        }
        pushFlowTrace(`${label}:NEXT_TIMEOUT`,{nextFound:!!document.querySelector(nextSelector)});
        reportStageFailure(label,`${label} ধাপে BDRIS পরবর্তী পেজে যায়নি | TRACE: ${flowTraceSummary()}`);
        return false;
      }
      await sleep(250);
    }
    pushFlowTrace(`${label}:BUTTON_TIMEOUT`,{buttonFound:!!document.querySelector(selector)});
    reportStageFailure(label,`${label} ধাপে BDRIS পরবর্তী button প্রস্তুত হয়নি | TRACE: ${flowTraceSummary()}`);
    return false;
  }

  function parentVerificationSignature(kind) {
    const ids = kind === "mother"
      ? ["motherNationality", "motherNameBn", "motherNameEn", "motherBrn", "motherBirthDate", "motherGender"]
      : ["fatherNationality", "fatherNameBn", "fatherNameEn", "fatherBrn", "fatherBirthDate", "fatherGender"];
    return ids.map(id => {
      const node = document.getElementById(id) || document.querySelector(`[name="${id}"]`);
      return String(node?.value ?? node?.textContent ?? "").trim();
    }).join("|");
  }

  async function verifyParentWhenReady(kind, timeout = 15000) {
    const id = kind === "mother" ? "mother-check" : "father-check";
    const label = kind === "mother" ? "Mother Verify" : "Father Verify";
    const button = document.getElementById(id);
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") {
      console.warn("[BDRIS AutoFill] parent verify button not ready", label);
      return false;
    }

    const before = parentVerificationSignature(kind);
    const beforeBodyText = document.body?.innerText || "";
    const successText = kind === "mother" ? /Mother record found/i : /Father record found/i;
    const errorText = /record not found|multiple records|wrong gender|not matched|invalid|failed|error|ত্রুটি|পাওয়া যায়নি|পাওয়া যায়নি|একাধিক|সঠিক নয়|সঠিক নয়|মিলেনি|১৮০|180|সন্তান|child/i;
    let settled = false;

    const result = await new Promise(resolve => {
      const finish = ok => {
        if (settled) return;
        settled = true;
        observer?.disconnect();
        resolve(ok);
      };

      const observer = new MutationObserver(() => {
        const text = document.body?.innerText || "";
        if (successText.test(text) || parentVerificationSignature(kind) !== before) {
          finish(true);
          return;
        }
        // Only treat an error as failure when new page text appears after this click.
        if (text !== beforeBodyText) {
          const delta = text.startsWith(beforeBodyText) ? text.slice(beforeBodyText.length) : text.slice(-2500);
          if (errorText.test(delta)) finish(false);
        }
      });
      observer.observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:["class","style","value"]});

      button.click();
      console.log("[BDRIS AutoFill] parent verify clicked", label);

      const deadline = Date.now() + timeout;
      const poll = () => {
        if (settled) return;
        const text = document.body?.innerText || "";
        if (successText.test(text) || parentVerificationSignature(kind) !== before) {
          finish(true);
          return;
        }
        if (text !== beforeBodyText) {
          const delta = text.startsWith(beforeBodyText) ? text.slice(beforeBodyText.length) : text.slice(-2500);
          if (errorText.test(delta)) { finish(false); return; }
        }
        if (Date.now() >= deadline) {
          console.warn("[BDRIS AutoFill] parent verify response timeout", label);
          finish(false);
          return;
        }
        setTimeout(poll, 100);
      };
      poll();
    });

    if (result) console.log("[BDRIS AutoFill] parent verify success", label);
    return result;
  }

  async function verifyParentsFor2013To2026(birthDate) {
    const m = String(birthDate || "").match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    const year = m ? Number(m[3]) : 0;
    if (year < 2013 || year > 2026) return true;

    console.log("[BDRIS AutoFill] 2013-2026 parent verification started", year);
    const motherOk = await verifyParentWhenReady("mother");
    if (!motherOk) {
      manualWarning("পিতা/মাতার Verify সম্পন্ন হয়নি", visibleBdrisError() || `${year} জন্মসালের জন্য Mother Verify BDRIS response দেয়নি বা সফল হয়নি`);
      return false;
    }

    const fatherOk = await verifyParentWhenReady("father");
    if (!fatherOk) {
      manualWarning("পিতা/মাতার Verify সম্পন্ন হয়নি", visibleBdrisError() || `${year} জন্মসালের জন্য Father Verify BDRIS response দেয়নি বা সফল হয়নি`);
      return false;
    }

    return true;
  }

  async function selectOfficeType(type) {
    const id = type === "BIRTHPLACE" ? "officeBirthplace" :
               type === "PERMANENT" ? "officePermanent" : "";
    if (!id) return true;
    // React-rendered BDRIS office controls may appear after the route loads.
    // Wait for hydration instead of failing on the first DOM lookup.
    const radioDeadline = Date.now() + 20000;
    let radio = document.getElementById(id);
    while (!radio && Date.now() < radioDeadline) {
      await sleep(250);
      radio = document.getElementById(id);
    }
    if (!radio) {
      const available = [...document.querySelectorAll('input[type="radio"]')]
        .map(node => `${node.id || '(no-id)'}:${node.name || ''}`)
        .slice(0, 12).join(', ');
      manualWarning("Address type পাওয়া যায়নি", `${id} radio page-এ নেই; URL=${location.href}; পাওয়া radio=${available || 'none'}`);
      return false;
    }
    if (!radio.checked) radio.click();
    radio.checked = true;
    radio.dispatchEvent(new Event("input", {bubbles:true}));
    radio.dispatchEvent(new Event("change", {bubbles:true}));
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const current = document.getElementById(id);
      if (current?.checked) {
        console.log("[BDRIS AutoFill] office address selected before fill:", id, radio.value);
        return true;
      }
      await sleep(100);
    }
    manualWarning("Address type select হয়নি", id);
    return false;
  }

  function findOption(select, value) {
    if (!select || value === undefined || value === null || value === "") return null;

    const wanted = norm(value);
    const wantedUpper = norm(value).toUpperCase();

    const options = [...select.options];

    // Exact value first.
    let found = options.find(o => norm(o.value) === wanted);
    if (found) return found;

    // Exact visible text / BDRIS data attributes.
    found = options.find(o => norm(o.textContent) === wanted);
    if (found) return found;

    found = options.find(o => norm(o.dataset.nameBn) === wanted);
    if (found) return found;

    found = options.find(o => norm(o.dataset.nameEn || "").toUpperCase() === wantedUpper);
    if (found) return found;

    // Numeric selects may use different representations for the same value:
    // JSON "02", BDRIS value "2", or visible Bangla "২য়". Compare their
    // numeric token before fuzzy text matching. This fixes thChild reliably.
    const wantedNumber = numberToken(value);
    if (wantedNumber) {
      found = options.find(o => String(o.value ?? "").trim() !== "" && numberToken(o.value) === wantedNumber);
      if (found) return found;
      found = options.find(o => numberToken(o.textContent) === wantedNumber);
      if (found) return found;
    }

    // Handle "ঢাকা" input against "ঢাকা বিভাগ", etc.
    found = options.find(o => {
      const bn = norm(o.dataset.nameBn || o.textContent);
      const en = norm(o.dataset.nameEn || o.textContent).toUpperCase();
      return bn === wanted || bn.includes(wanted) || wanted.includes(bn) ||
             en === wantedUpper || en.includes(wantedUpper) || wantedUpper.includes(en);
    });

    // Zone/Ward labels are inconsistent across BDRIS screens. If the
    // supplied value contains a number, compare the numeric part against
    // the option text and data attributes, while requiring a geo label.
    if (wantedNumber) {
      found = options.find(o => {
        const label = norm([o.textContent, o.value, o.dataset.nameBn, o.dataset.nameEn].filter(Boolean).join(" "));
        const isGeoLabel = /(zone|অঞ্চল|ward|ওয়ার্ড)/i.test(label);
        return isGeoLabel && numberToken(label) === wantedNumber;
      });
    }

    return found || null;
  }

  function addLeadingSpaceToRequestedNames() {
    // OTP keeper clones are already on the completed final page. Never alter
    // their field names, even if BDRIS redraws part of the form.
    if (document.documentElement.dataset.bdrisOtpKeeper === "true" ||
        /^\[OTP KEEPER\]/.test(document.title)) {
      console.log("[BDRIS] Leading-space skipped in OTP keeper");
      return 0;
    }
    const names = [
      // Preserve the existing name-attribute leading-space behavior. Add only
      // the applicant's first-name fields (BN/EN); never change input values.
      "personInfoForBirth.personFirstNameBn",
      "personInfoForBirth.personFirstNameEn",
      "personInfoForBirth.personNid",
      "personInfoForBirth.personLastNameBn",
      "personInfoForBirth.personLastNameEn",
      "personInfoForBirth.father.personNameBn",
      "personInfoForBirth.father.personNameEn",
      "personInfoForBirth.mother.personNameBn",
      "personInfoForBirth.mother.personNameEn"
    ];
    let changed = 0;
    names.forEach(name => {
      [...document.getElementsByName(name)].forEach(node => {
        // Idempotent: the next invocation will not match an already-prefixed name.
        node.setAttribute("name", " " + name);
        changed++;
      });
    });
    console.log("[BDRIS] Leading space added before first Next:", changed,
      names.map(name => ` ${name}`));
    return changed;
  }

  function fireSelectEvents(select) {
    if (!select) return;

    // Native events.
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    select.dispatchEvent(new Event("blur", { bubbles: true }));

    // Do not trigger jQuery here. BDRIS binds the same cascade to native
    // change; firing both causes duplicate AJAX calls and resets.
  }

  function selectNow(id, value, force = false) {
    const select = el(id);
    const option = findOption(select, value);

    if (!select || !option) return false;

    if (!force && String(select.value) === String(option.value)) return true;

    select.focus();
    select.value = option.value;
    fireSelectEvents(select);

    console.log(
      "[BDRIS AutoFill] selected",
      id,
      "=>",
      select.value,
      option.textContent.trim()
    );

    return true;
  }

  async function selectWhenReady(id, value, timeout = 12000, force = false) {
    if (value === undefined || value === null || value === "") return false;

    const started = Date.now();

    while (Date.now() - started < timeout) {
      if (selectNow(id, value, force)) {
        // BDRIS may redraw/reset the select immediately after its handler.
        // Verify that the requested option remains selected.
        await sleep(250);

        const select = el(id);
        const option = findOption(select, value);

        if (
          select &&
          option &&
          String(select.value) === String(option.value)
        ) {
          return true;
        }
      }

      await sleep(150);
    }

    console.warn("[BDRIS AutoFill] option not found/stable:", id, value);
    return false;
  }

  async function selectWardWhenReady(id, value, timeout = 18000) {
    const wanted = numberToken(value);
    if (!wanted) return false;
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const select = el(id);
      if (select && select.options && select.options.length > 1) {
        // Ward option values are geo IDs (for example 33276), while JSON has
        // the ward number (for example 1). Match only the visible Ward label.
        let option = [...select.options].find(o => {
          if (!o || String(o.value) === "-1") return false;
          const label = norm(o.textContent || "");
          return /(ward|ওয়ার্ড)/i.test(label) && numberToken(label) === wanted;
        });
        // V159 Geo data may describe a ward with a locality label, e.g.
        // "তৈলটুপি-১ (1)", while BDRIS exposes that label as the actual
        // option text and uses a numeric geo ID as its value. If no exact
        // numbered Ward option exists, select the first real option from the
        // already-loaded child list. Do not try to match JSON ward text here.
        if (!option) {
          option = [...select.options].find(o => {
            if (!o || !String(o.value).trim() || String(o.value) === "-1") return false;
            const label = norm(o.textContent || "");
            return /\(\s*[০-৯0-9]+\s*\)/.test(label) || /[০-৯0-9]+/.test(label);
          });
        }
        if (option) {
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
          if (setter) setter.call(select, String(option.value));
          else select.value = String(option.value);
          fireSelectEvents(select);
          await sleep(400);
          const current = el(id);
          if (current && String(current.value) === String(option.value)) {
            console.log("[BDRIS AutoFill] exact ward selected", id, value, "=>", option.value, option.textContent.trim());
            return true;
          }
        }
      }
      await sleep(200);
    }
    console.warn("[BDRIS AutoFill] exact ward option not found/stable", id, value);
    return false;
  }

  async function selectWardFromAny(ids, value, timeout = 12000) {
    const wanted=numberToken(value);
    if(!wanted) return "";
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      for(const id of ids){
        const select=el(id);
        if(!select?.options||select.options.length<=1) continue;
        let option=[...select.options].find(o=>{
          if(!o||String(o.value)==="-1") return false;
          const label=norm(o.textContent||"");
          return /(ward|ওয়ার্ড)/i.test(label)&&numberToken(label)===wanted;
        });
        if(!option){
          // Locality-named child options such as "তৈলটুপি-১ (1)" are valid
          // BDRIS ward choices even without the literal word Ward/ওয়ার্ড.
          option=[...select.options].find(o=>{
            if(!o||!String(o.value).trim()||String(o.value)==="-1")return false;
            const label=norm(o.textContent||"");
            return /\(\s*[০-৯0-9]+\s*\)/.test(label)||/[০-৯0-9]+/.test(label);
          });
        }
        if(!option) continue;
        const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value")?.set;
        if(setter) setter.call(select,String(option.value)); else select.value=String(option.value);
        fireSelectEvents(select);
        await sleep(400);
        if(String(el(id)?.value||"")===String(option.value)){
          console.log("[BDRIS AutoFill] exact ward selected",id,value,"=>",option.value,option.textContent.trim());
          return id;
        }
      }
      await sleep(200);
    }
    console.warn("[BDRIS AutoFill] ward option not found in any candidate",ids,value);
    return "";
  }

  async function selectDivision(prefix, value) {
    const id = prefix + "Div";
    const select = el(id);
    if (!select || value === undefined || value === null || value === "") return false;

    const option = findOption(select, value);
    if (!option) {
      console.warn("[BDRIS AutoFill V3.1] division option not found:", prefix, value);
      return false;
    }

    // IMPORTANT: set the division once and fire the site's handlers once.
    // Re-triggering change repeatedly can cause BDRIS AJAX handlers to redraw
    // the dependent selects and reset already-filled address fields.
    select.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    if (setter) setter.call(select, String(option.value));
    else select.value = String(option.value);

    select.dispatchEvent(new Event("input", {bubbles:true}));
    select.dispatchEvent(new Event("change", {bubbles:true}));
    select.dispatchEvent(new Event("blur", {bubbles:true}));

    console.log("[BDRIS AutoFill V3.1] division selected:",
      id, select.value, option.textContent.trim());

    // Wait only for the dependent district list to be populated. Do NOT fire
    // another division change while waiting.
    const nextId = prefix + "Dist";
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const current = el(id);
      const next = el(nextId);
      if (current && String(current.value) === String(option.value) &&
          next && next.options && next.options.length > 1) {
        return true;
      }
      await sleep(150);
    }

    // The division itself is still selected even if the dependent AJAX list
    // takes longer than expected.
    return el(id)?.value === String(option.value);
  }

  function getGeoLocationId(prefix) {
    const node = el(prefix + "LocationId");
    const value = node?.value;
    return value == null ? "" : String(value).trim();
  }

  function getGeoLocationHiddenId(prefix) {
    const node = el(prefix + "GeolocationId");
    const value = node?.value;
    return value == null ? "" : String(value).trim();
  }

  function setHiddenGeoIds(prefix, locationId) {
    if (locationId === undefined || locationId === null || String(locationId).trim() === "") return false;
    const value = String(locationId).trim();
    const location = el(prefix + "LocationId");
    const geolocation = el(prefix + "GeolocationId");
    if (location) location.value = value;
    if (geolocation) geolocation.value = value;
    return !!(location || geolocation);
  }

  function rememberExpectedGeoId(prefix, locationId) {
    if (!locationId || locationId === "-1") return;
    window.__BDRIS_EXPECTED_GEO_IDS = window.__BDRIS_EXPECTED_GEO_IDS || {};
    window.__BDRIS_EXPECTED_GEO_IDS[prefix] = String(locationId);
  }

  function restoreExpectedGeoIds() {
    const expected = window.__BDRIS_EXPECTED_GEO_IDS || {};
    for (const [prefix, locationId] of Object.entries(expected)) {
      const current = getGeoLocationId(prefix);
      const hidden = getGeoLocationHiddenId(prefix);
      if (current !== locationId || (hidden && hidden !== locationId)) {
        setHiddenGeoIds(prefix, locationId);
        console.warn("[BDRIS AutoFill] restored geo id before navigation", prefix, locationId);
      }
    }
  }

  async function stabilizeGeoLocation(prefix, expectedId, timeout = 3000) {
    if (!expectedId || expectedId === "-1") return false;
    const deadline = Date.now() + timeout;
    let restored = false;

    while (Date.now() < deadline) {
      const current = getGeoLocationId(prefix);
      const hidden = getGeoLocationHiddenId(prefix);

      if (current === expectedId && (hidden === "" || hidden === expectedId)) {
        // Keep the hidden mirror synchronized without firing a change event.
        if (hidden !== expectedId) setHiddenGeoIds(prefix, expectedId);
        return true;
      }

      // BDRIS can asynchronously reset the location id to empty/-1 after a
      // dependent AJAX response. Restore the exact id that BDRIS itself
      // produced during this fill, but do not trigger change again.
      if (current !== expectedId || (hidden !== "" && hidden !== expectedId)) {
        restored = setHiddenGeoIds(prefix, expectedId) || restored;
      }

      await sleep(200);
    }

    return restored && getGeoLocationId(prefix) === expectedId;
  }

  function sameAddress(left, right) {
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    const fields = [
      "country","countryId","countryBn","division","divisionId","divisionBn",
      "district","districtId","districtBn","upazila","upazilaId","upazilaBn",
      "union","unionId","unionBn","ward","wardId","wardBn","area","areaBn",
      "postOfficeBn","postOfficeEn","postCode","villageBn","villageEn",
      "houseRoadBn","houseRoadEn"
    ];
    const hasAddressValue = fields.some(key => norm(left[key]) || norm(right[key]));
    return hasAddressValue && fields.every(key => norm(left[key]) === norm(right[key]));
  }

  async function waitForNativePresentCopy(timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const division = el("prsntAddrDiv");
      const locationId = getGeoLocationId("prsntAddr");
      if (division && division.value && division.value !== "-1" &&
          locationId && locationId !== "-1") {
        await sleep(500);
        if (String(el("prsntAddrDiv")?.value || "") === String(division.value) &&
            getGeoLocationId("prsntAddr") === locationId) {
          console.log("[BDRIS AutoFill] native present-address copy stable", division.value, locationId);
          return {ok:true,locationId};
        }
      }
      await sleep(200);
    }
    return {ok:false};
  }

  // Address selectors below mirror the proven V3.4.6 path. Other form selects stay unchanged.
  function geoV346FindOption(select, value) {
    if (!select || value === undefined || value === null || value === "") return null;

    const wanted = norm(value);
    const wantedUpper = norm(value).toUpperCase();

    const options = [...select.options];

    // Exact value first.
    let found = options.find(o => norm(o.value) === wanted);
    if (found) return found;

    // Exact visible text / BDRIS data attributes.
    found = options.find(o => norm(o.textContent) === wanted);
    if (found) return found;

    found = options.find(o => norm(o.dataset.nameBn) === wanted);
    if (found) return found;

    found = options.find(o => norm(o.dataset.nameEn || "").toUpperCase() === wantedUpper);
    if (found) return found;

    // Handle "ঢাকা" input against "ঢাকা বিভাগ", etc.
    found = options.find(o => {
      const bn = norm(o.dataset.nameBn || o.textContent);
      const en = norm(o.dataset.nameEn || o.textContent).toUpperCase();
      return bn === wanted || bn.includes(wanted) || wanted.includes(bn) ||
             en === wantedUpper || en.includes(wantedUpper) || wantedUpper.includes(en);
    });

    // Zone/Ward labels are inconsistent across BDRIS screens. If the
    // supplied value contains a number, compare the numeric part against
    // the option text and data attributes, while requiring a geo label.
    const wantedNumber = numberToken(value);
    if (wantedNumber) {
      found = options.find(o => {
        const label = norm([o.textContent, o.value, o.dataset.nameBn, o.dataset.nameEn].filter(Boolean).join(" "));
        const isGeoLabel = /(zone|অঞ্চল|ward|ওয়ার্ড)/i.test(label);
        return isGeoLabel && numberToken(label) === wantedNumber;
      });
    }

    return found || null;
  }

  function geoV346SelectNow(id, value, force = false) {
    const select = el(id);
    const option = geoV346FindOption(select, value);

    if (!select || !option) return false;

    if (!force && String(select.value) === String(option.value)) return true;

    select.focus();
    select.value = option.value;
    fireSelectEvents(select);

    console.log(
      "[BDRIS AutoFill] selected",
      id,
      "=>",
      select.value,
      option.textContent.trim()
    );

    return true;
  }

  async function geoV346SelectWhenReady(id, value, timeout = 12000, force = false) {
    if (value === undefined || value === null || value === "") return false;

    const started = Date.now();

    while (Date.now() - started < timeout) {
      if (geoV346SelectNow(id, value, force)) {
        // BDRIS may redraw/reset the select immediately after its handler.
        // Verify that the requested option remains selected.
        await sleep(250);

        const select = el(id);
        const option = geoV346FindOption(select, value);

        if (
          select &&
          option &&
          String(select.value) === String(option.value)
        ) {
          return true;
        }
      }

      await sleep(150);
    }

    console.warn("[BDRIS AutoFill] option not found/stable:", id, value);
    return false;
  }

  async function geoV346SelectDivision(prefix, value) {
    const id = prefix + "Div";
    if (value === undefined || value === null || value === "") return false;
    // The country select can settle before its division options arrive.
    // Wait for the actual requested option, without firing a second country change.
    const optionDeadline = Date.now() + 20000;
    let select;
    let option;
    while (Date.now() < optionDeadline) {
      select = el(id);
      option = geoV346FindOption(select, value);
      if (select && option && String(option.value) !== "-1") break;
      await sleep(200);
    }
    if (!option || String(option.value) === "-1") {
      console.warn("[BDRIS AutoFill] division option did not load:", prefix, value,
        [...(el(id)?.options || [])].map(o => [o.value, o.textContent.trim()]));
      return false;
    }

    // IMPORTANT: set the division once and fire the site's handlers once.
    // Re-triggering change repeatedly can cause BDRIS AJAX handlers to redraw
    // the dependent selects and reset already-filled address fields.
    select.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    if (setter) setter.call(select, String(option.value));
    else select.value = String(option.value);

    select.dispatchEvent(new Event("input", {bubbles:true}));
    select.dispatchEvent(new Event("change", {bubbles:true}));
    select.dispatchEvent(new Event("blur", {bubbles:true}));

    console.log("[BDRIS AutoFill V3.1] division selected:",
      id, select.value, option.textContent.trim());

    // Wait only for the dependent district list to be populated. Do NOT fire
    // another division change while waiting.
    const nextId = prefix + "Dist";
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const current = el(id);
      const next = el(nextId);
      if (current && String(current.value) === String(option.value) &&
          next && next.options && next.options.length > 1) {
        return true;
      }
      await sleep(150);
    }

    // The division itself is still selected even if the dependent AJAX list
    // takes longer than expected.
    if (el(id)?.value === String(option.value)) return true;
    // A late country AJAX response can replace the division select after the
    // initial choice. Retry only if BDRIS has actually cleared that choice.
    const refreshed = el(id);
    const again = geoV346FindOption(refreshed, value);
    if (!again || String(again.value) === "-1") return false;
    refreshed.value = again.value;
    fireSelectEvents(refreshed);
    const retryDeadline = Date.now() + 12000;
    while (Date.now() < retryDeadline) {
      if (el(id)?.value === String(again.value) && el(nextId)?.options?.length > 1) return true;
      await sleep(200);
    }
    return false;
  }

  // V130 address-only final-boundary conversion. Never applied to names.
  const BN_DIGITS={'0':'০','1':'১','2':'২','3':'৩','4':'৪','5':'৫','6':'৬','7':'৭','8':'৮','9':'৯'};
  const EN_DIGITS={'০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9'};
  const BN_ROMAN={'অ':'o','আ':'a','ই':'i','ঈ':'i','উ':'u','ঊ':'u','ঋ':'ri','এ':'e','ঐ':'oi','ও':'o','ঔ':'ou','ক':'k','খ':'kh','গ':'g','ঘ':'gh','ঙ':'ng','চ':'ch','ছ':'chh','জ':'j','ঝ':'jh','ঞ':'n','ট':'t','ঠ':'th','ড':'d','ঢ':'dh','ণ':'n','ত':'t','থ':'th','দ':'d','ধ':'dh','ন':'n','প':'p','ফ':'f','ব':'b','ভ':'bh','ম':'m','য':'j','র':'r','ল':'l','শ':'sh','ষ':'sh','স':'s','হ':'h','ড়':'r','ঢ়':'rh','য়':'y','ৎ':'t','ং':'ng','ঃ':'h','ঁ':'n','া':'a','ি':'i','ী':'i','ু':'u','ূ':'u','ৃ':'ri','ে':'e','ৈ':'oi','ো':'o','ৌ':'ou','্':''};
  function romanizeBangla(text){let out='';for(const ch of String(text||''))out+=EN_DIGITS[ch]??BN_ROMAN[ch]??ch;return out;}
  const WORD_BN={house:'হাউস',holding:'হোল্ডিং',road:'রোড',village:'ভিলেজ',post:'পোস্ট',office:'অফিস',flat:'ফ্ল্যাট',block:'ব্লক',lane:'লেন',para:'পাড়া',bazar:'বাজার',college:'কলেজ'};
  const PAIRS=[['kh','খ'],['gh','ঘ'],['ch','চ'],['jh','ঝ'],['th','থ'],['dh','ধ'],['ph','ফ'],['bh','ভ'],['sh','শ'],['ng','ং'],['oo','ু'],['ee','ি'],['ai','াই'],['oi','ৈ'],['ou','ৌ']];
  const SINGLE={a:'া',b:'ব',c:'ক',d:'দ',e:'ে',f:'ফ',g:'গ',h:'হ',i:'ি',j:'জ',k:'ক',l:'ল',m:'ম',n:'ন',o:'ো',p:'প',q:'ক',r:'র',s:'স',t:'ত',u:'ু',v:'ভ',w:'ও',x:'ক্স',y:'য়',z:'জ'};
  function bengalizeToken(token){const low=token.toLowerCase();if(WORD_BN[low])return WORD_BN[low];let out='',i=0;while(i<low.length){let hit=false;for(const [r,b] of PAIRS){if(low.startsWith(r,i)){out+=b;i+=r.length;hit=true;break;}}if(hit)continue;const c=low[i++];out+=BN_DIGITS[c]??SINGLE[c]??c;}return out.replace(/^া/,'আ').replace(/^ি/,'ই').replace(/^ু/,'উ').replace(/^ে/,'এ').replace(/^ো/,'ও');}
  function cleanAddressBn(value){let x=String(value??'').replace(/[A-Za-z]+|[0-9]+/g,t=>/^\d+$/.test(t)?[...t].map(c=>BN_DIGITS[c]).join(''):bengalizeToken(t));return x.replace(/[^\u0980-\u09FF০-৯\s,./()\-–—#]/gu,'').replace(/\s+/g,' ').trim();}
  function cleanAddressEn(value){let x=String(value??'').replace(/[\u0980-\u09FF]+/gu,t=>romanizeBangla(t));x=[...x].map(c=>EN_DIGITS[c]??c).join('');return x.replace(/[^A-Za-z0-9\s,./()\-–—#]/g,'').replace(/\s+/g,' ').trim();}
  function normalizeAddressForDom(a={}){const x={...a};for(const k of ['postOfficeBn','villageBn','houseRoadBn'])if(x[k]!=null)x[k]=cleanAddressBn(x[k]);for(const k of ['postOfficeEn','villageEn','houseRoadEn'])if(x[k]!=null)x[k]=cleanAddressEn(x[k]);return x;}

  async function geo(prefix, a) {
    if (!a) return {ok:false, reason:"missing address"};
    a = normalizeAddressForDom(a);
    const required = async (id, value, timeout=15000) => {
      if (value === "" || value == null) return true;
      const ok = await geoV346SelectWhenReady(id, value, timeout);
      if (!ok) console.error("[BDRIS AutoFill V3.3] STOP required field:", id, value);
      if (!ok) {
        const field = el(id);
        if (field) { field.style.outline = "3px solid #dc3545"; field.scrollIntoView({block:"center"}); }
        manualWarning("Auto-fill থেমে গেছে", `${id}<br>চাওয়া value: ${value}`);
      }
      return ok;
    };
    const selectAny = async (ids, value, timeout=18000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        for (const id of ids) {
          const node = el(id);
          if (node && geoV346FindOption(node, value)) {
            if (await required(id, value, 3000)) return id;
          }
        }
        await sleep(200);
      }
      return "";
    };

    // Country
    await sleep(1400);
    const countryValue = a.country ?? a.countryBn ?? "1";
    if (!await geoV346SelectWhenReady(prefix+"Country", countryValue, 7000, true)) return {ok:false,reason:"country",id:prefix+"Country"};
    // Foreign/Mission address: BDRIS uses the same field IDs for the address
    // textareas but hides the Bangladesh-only Division/District cascade.
    // Never block a foreign country on Bangladesh division options.
    if (String(countryValue).trim() !== '1') {
      const foreignBn = String(a.villageBn || a.village || 'বেউতা').trim();
      const foreignEn = String(a.villageEn || 'bewta').trim();
      const postBn = String(a.postOfficeBn || a.postOffice || 'বেউতা').trim();
      const postEn = String(a.postOfficeEn || 'bewta').trim();
      // Give the country change handler time to switch to Mission address mode.
      await sleep(650);
      fillText(prefix+'VilAreaTownBn', foreignBn);
      fillText(prefix+'VilAreaTownEn', foreignEn);
      fillText(prefix+'PostOfc', postBn);
      fillText(prefix+'PostOfcEn', postEn);
      if (a.houseRoadBn) fillText(prefix+'HouseRoadBn', a.houseRoadBn);
      if (a.houseRoadEn) fillText(prefix+'HouseRoadEn', a.houseRoadEn);
      if (a.postCode) fillText(prefix+'PostCode', a.postCode);
      console.log('[BDRIS FOREIGN ADDRESS]', prefix, 'country=', countryValue,
        'mission address fields filled; Bangladesh cascade skipped');
      return {ok:true, foreign:true};
    }
    // Do not start Division until BDRIS finishes the Country cascade.
    const countryDeadline = Date.now() + 12000;
    let countryReady = false;
    while (Date.now() < countryDeadline) {
      const country = el(prefix+"Country");
      const division = el(prefix+"Div");
      const expected = geoV346FindOption(country, countryValue);
      if (country && expected &&
          String(country.value) === String(expected.value) &&
          division && geoV346FindOption(division, a.division ?? a.divisionBn)) {
        await sleep(900);
        if (String(el(prefix+"Country")?.value) === String(expected.value) &&
            geoV346FindOption(el(prefix+"Div"), a.division ?? a.divisionBn) &&
            el(prefix+"Div") === division) {
          countryReady = true;
          break;
        }
      }
      await sleep(200);
    }
    if (!countryReady) {
      manualWarning("দেশ সম্পূর্ণ load হয়নি", prefix+"Country");
      return {ok:false,reason:"country cascade not ready",id:prefix+"Country"};
    }

    // The following are dependent selects. Trigger one, wait for the next options, continue.
    if (!await geoV346SelectDivision(prefix, a.division ?? a.divisionBn)) {
      const options = [...(el(prefix+"Div")?.options || [])]
        .filter(o => o.value && o.value !== "-1")
        .map(o => `${o.textContent.trim()} [${o.value}]`).join(", ");
      const detail = `JSON division: ${String(a.division ?? a.divisionBn ?? "(খালি)")}; ` +
        `দেশ: ${String(el(prefix+"Country")?.value ?? "(খালি)")}; ` +
        `BDRIS division options: ${options || "(খালি)"}`;
      console.error("[BDRIS AutoFill] division diagnostic", prefix, detail);
      manualWarning("বিভাগ নির্বাচন হয়নি", detail.replace(/[&<>"']/g, c =>
        ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])));
      return {ok:false,reason:"division",id:prefix+"Div"};
    }
    if (!await required(prefix+"Dist", a.district ?? a.districtBn)) return {ok:false,reason:"district",id:prefix+"Dist"};
    if (!await required(prefix+"CityCorpCantOrUpazila", a.upazila ?? a.upazilaBn)) return {ok:false,reason:"upazila",id:prefix+"CityCorpCantOrUpazila"};

    // Address-type aware mapping:
    // City Corporation screens expose the first ward/zone selector as
    // WardInCityCorp (data-geo-order=5). They do not use the ordinary
    // PaurasavaOrUnion selector. The selected City Corporation ward is the
    // JSON "union" value for backward compatibility with existing address
    // payloads. Municipality/Union Parishad flows retain the original
    // PaurasavaOrUnion requirement unchanged.
    const upazilaSelect = el(prefix+"CityCorpCantOrUpazila");
    const selectedUpazilaText = norm(upazilaSelect?.selectedOptions?.[0]?.textContent || "");
    const isCityCorporation = /সিটি\s*কর্পোরেশন|city\s*corporation/i.test(selectedUpazilaText);
    if (isCityCorporation) {
      const cityWardOrAreaValue = a.union ?? a.unionBn ?? "";
      if (cityWardOrAreaValue !== "" &&
          !await required(prefix+"WardInCityCorp", cityWardOrAreaValue)) {
        return {ok:false,reason:"city corporation ward/area",id:prefix+"WardInCityCorp"};
      }
    } else {
      if (!await required(prefix+"PaurasavaOrUnion", a.union ?? a.unionBn)) {
        return {ok:false,reason:"union",id:prefix+"PaurasavaOrUnion"};
      }
    }

    // IMPORTANT: BDRIS uses data-geo-order, not the CSS class name, as the
    // reliable sequence. In City Corporation forms the order-5 select can
    // contain the Zone/Area values, while the order-6 select contains Ward.
    // Therefore do NOT assume WardInCityCorp === ward.
    const areaValue = a.area ?? a.areaBn ?? "";
    const wardValue = a.ward ?? a.wardBn ?? "";

    const order5 = el(prefix + "WardInCityCorp");
    const order6 = el(prefix + "Area");
    const order7 = el(prefix + "WardInPaurasavaOrUnion");

    // City Corporation: order 5 = area/zone, order 6 = ward.
    if (areaValue !== "") {
      const zoneId = await selectAny([prefix+"WardInCityCorp", prefix+"Area", prefix+"WardInPaurasavaOrUnion"], areaValue);
      if (!zoneId) return {ok:false,reason:"zone/area",id:prefix+"WardInCityCorp"};
    }

    if (wardValue !== "") {
      const wardId = await selectAny([prefix+"Area", prefix+"WardInPaurasavaOrUnion", prefix+"WardInCityCorp"], wardValue);
      if (!wardId) return {ok:false,reason:"ward",id:prefix+"Area"};
    }

    fillText(prefix+"PostOfc", a.postOfficeBn ?? a.postOffice);
    fillText(prefix+"PostOfcEn", a.postOfficeEn);
    fillText(prefix+"VilAreaTownBn", a.villageBn ?? a.village);
    fillText(prefix+"VilAreaTownEn", a.villageEn);
    fillText(prefix+"HouseRoadBn", a.houseRoadBn ?? a.houseBn ?? a.house);
    fillText(prefix+"HouseRoadEn", a.houseRoadEn ?? a.houseEn);
    fillText(prefix+"PostCode", a.postCode);

    // Keep the combined hidden fields populated when the site uses them.
    const bnParts = [
      a.houseRoadBn ?? a.houseBn ?? a.house,
      a.villageBn ?? a.village,
      a.postOfficeBn ?? a.postOffice,
      a.area ?? a.areaBn,
      a.ward,
      a.union ?? a.unionBn,
      a.upazila ?? a.upazilaBn,
      a.district ?? a.districtBn,
      a.division ?? a.divisionBn
    ].filter(Boolean);
    const enParts = [
      a.houseRoadEn ?? a.houseEn,
      a.villageEn,
      a.postOfficeEn,
      a.areaEn,
      a.wardEn,
      a.unionEn,
      a.upazilaEn,
      a.districtEn,
      a.divisionEn
    ].filter(Boolean);

    if (prefix === "birthPlace") {
      fillText("birthPlaceBn", bnParts.join(", "));
      fillText("birthPlaceEn", enParts.join(", "));
    } else if (prefix === "permAddr") {
      fillText("permAddrBn", bnParts.join(", "));
      fillText("permAddrEn", enParts.join(", "));
    } else if (prefix === "prsntAddr") {
      fillText("prsntAddrBn", bnParts.join(", "));
      fillText("prsntAddrEn", enParts.join(", "));
    }

    // Return the location id that BDRIS generated from the actual selected
    // geo option. The caller uses this as the authoritative value to protect
    // against a later async reset.
    const finalLocation = getGeoLocationId(prefix);
    if (!finalLocation || finalLocation === "-1") {
      console.error("[BDRIS AutoFill V3.3] STOP: final location id missing", prefix, finalLocation);
      return {ok:false,reason:"final location id missing",id:prefix+"LocationId"};
    }
    return {ok:true, locationId:finalLocation};
  }

  function splitName(bn, en) {
    const b = String(bn ?? "").trim().split(/\s+/);
    const e = String(en ?? "").trim().split(/\s+/);
    return {
      firstBn: b.shift() || "",
      lastBn: b.join(" "),
      firstEn: e.shift() || "",
      lastEn: e.join(" ")
    };
  }

  async function fill(data, addressType = "ALL") {
    if (data?.__botSessionKey) {
      sessionStorage.setItem("bdrisBotSessionKey", data.__botSessionKey);
      // window.name survives normal navigation and even a same-tab origin
      // change, so Puppeteer can still map the final Document page.
      window.name = `BDRIS_BOT:${data.__botSessionKey}`;
    }
    if (data?.__botJid) sessionStorage.setItem("bdrisBotJid", data.__botJid);
    // V127 FINAL DOM-BOUNDARY NAME MODIFIER. The Bot also sends the already-modified
    // JSON, but the command metadata lets the Extension enforce the requested suffix
    // immediately before filling BDRIS. F/M are selectors only and are never appended.
    const mod = data?.__nameModifier || null;
    const ensureSuffix = (obj, field, suffix) => {
      if (!obj || typeof obj[field] !== 'string' || !obj[field]) return;
      obj[field] = obj[field].replace(suffix === "'" ? /['’]+$/u : /\u00AD+$/u, '') + suffix;
    };
    const ensureBnHidden = (obj, field) => {
      if (!obj || typeof obj[field] !== 'string' || !obj[field]) return;
      obj[field] = obj[field].replace(/\u3164+$/u, '') + '\u3164\u3164';
    };
    const working = structuredClone(data || {});
    if (mod?.kind === 'hidden' && (mod.target === 'F' || mod.target === 'M')) {
      const role = mod.target === 'F' ? 'father' : 'mother';
      ensureBnHidden(working[role], 'nameBn');
      ensureSuffix(working[role], 'nameEn', '\u00AD');
    } else if (mod?.kind === 'apostrophe' && (mod.target === 'F' || mod.target === 'M')) {
      const role = mod.target === 'F' ? 'father' : 'mother';
      ensureSuffix(working[role], 'nameBn', "'");
      ensureSuffix(working[role], 'nameEn', "'");
    } else if (mod?.kind === 'hidden' && mod.target === 'P') {
      const dob=String(working?.person?.birthDate||'');
      const ym=dob.match(/(?:19|20)\d{2}/); const year=ym?Number(ym[0]):0;
      if(year>=2013){
        const bnField=working.person?.lastNameBn?.trim()?'lastNameBn':'firstNameBn';
        const enField=working.person?.lastNameEn?.trim()?'lastNameEn':'firstNameEn';
        ensureBnHidden(working.person,bnField);
        ensureSuffix(working.person,enField,'\u00AD');
      }
    }
    data = working;
    const p = data.person || {};
    const f = data.father || {};
    const m = data.mother || {};

    if (addressType === "BIRTHPLACE" || addressType === "PERMANENT") {
      if (!await selectOfficeType(addressType)) return;
      const deadline=Date.now()+20000;
      let next=null;
      while(Date.now()<deadline){
        const onForm=!!document.querySelector('#personBirthDate,#personFirstNameBn,#birthPlaceCountry');
        const officeVisible=[el('officeBirthplace'),el('officePermanent')]
          .some(node=>node&&node.offsetParent!==null);
        if(onForm&&!officeVisible){
          window.__v154BridgeSend({type:'BDRIS_OFFICE_NEXT_CLICKED',data});
          console.log('[BDRIS AutoFill] office selection advanced to form automatically');
          return;
        }
        const candidates=[...document.querySelectorAll("button,input[type='button'],input[type='submit'],a.btn,a[role='button']")]
          .filter(node=>node.getClientRects().length>0&&!node.disabled&&node.getAttribute('aria-disabled')!=='true');
        next=candidates.find(node=>/^(?:পরবর্তী|পরবর্তীতে|পরের|এগিয়ে যান|আবেদন করুন|শুরু করুন|next|continue|proceed|apply)(?:\s|$)/i
          .test(String(node.innerText||node.textContent||node.value||node.getAttribute('aria-label')||'').replace(/\s+/g,' ').trim()));
        if(!next){
          const form=el(addressType==='BIRTHPLACE'?'officeBirthplace':'officePermanent')?.closest('form');
          const submits=candidates.filter(node=>form?.contains(node)&&
            ((node.tagName==='INPUT'&&node.type==='submit')||(node.tagName==='BUTTON'&&node.type==='submit')));
          if(submits.length===1)next=submits[0];
        }
        if(next)break;
        await sleep(250);
      }
      if(next){
        // Bind the next form to this application before navigation can remove
        // the office page's content-script context.
        await window.__v154BridgeSend({type:'BDRIS_OFFICE_NEXT_CLICKED',data});
        next.click();
        console.log('[BDRIS AutoFill] office next clicked',next.id||next.className||next.textContent);
        return;
      }
      reportStageFailure('office',visibleBdrisError()||'অফিস নির্বাচন হয়েছে, কিন্তু ২০ সেকেন্ডেও পরবর্তী বোতাম বা ফর্ম আসেনি');
      return;
    }

    // Supports both the nested schema and direct actual-ID keys.
    const ns = splitName(p.nameBn, p.nameEn);
    const nameField=(first,last,fullFirst,fullLast)=>{
      const givenFirst=String(first??'').trim(),givenLast=String(last??'').trim();
      const whole=[fullFirst,fullLast].filter(Boolean).join(' ').trim();
      if(!givenLast&&fullLast&&(givenFirst===whole||givenFirst===fullFirst))
        return [fullFirst,fullLast];
      if(!givenLast&&!fullLast&&givenFirst.includes(' ')){
        const parts=givenFirst.split(/\s+/);
        return [parts.shift(),parts.join(' ')];
      }
      return [givenFirst||fullFirst,givenLast||(!givenFirst?fullLast:'')];
    };
    const [firstBn,lastBn]=nameField(p.firstNameBn,p.lastNameBn,ns.firstBn,ns.lastBn);
    const [firstEn,lastEn]=nameField(p.firstNameEn,p.lastNameEn,ns.firstEn,ns.lastEn);
    fillNameText("personFirstNameBn", firstBn);
    fillNameText("personLastNameBn", lastBn);
    fillNameText("personFirstNameEn", firstEn);
    fillNameText("personLastNameEn", lastEn);
    fillNameText("personNameBn", p.nameBn);
    fillNameText("personNameEn", p.nameEn);
    fillText("personBirthDate", p.birthDate);

    // BDRIS enables the document modal from the birth-date step. Start
    // watching now, but do not ask the Bot for a document until the later
    // address/verification pages have been completed.
    // BDRIS shows the "ডকুমেন্ট আছে" control immediately after DOB is
    // accepted. Finish this click before navigating through the later pages;
    // otherwise the document step can be skipped or created too late.
    const attachmentSectionReady = await openAttachmentsWhenReady();
    if (!attachmentSectionReady) {
      manualWarning("ডকুমেন্ট section প্রস্তুত হয়নি", "জন্মতারিখের পর ‘ডকুমেন্ট আছে’ click সম্পন্ন হয়নি");
      return;
    }

    // Self/Other, Declaration, and document readiness are handled only after
    // every personal/parent/address field has completed.
    // The ready watcher above notifies the Bot only after the button click
    // and upload input creation, so upload cannot race the BDRIS modal/AJAX.
    await selectWhenReady("thChild", p.childOrder);
    const gender = String(p.gender ?? "").trim().toUpperCase();
    await selectWhenReady("gender", gender === "MALE" || gender === "পুরুষ" ? "MALE" :
      gender === "FEMALE" || gender === "মহিলা" ? "FEMALE" :
      gender === "THIRD_GENDER" || gender === "তৃতীয় লিঙ্গ" ? "THIRD_GENDER" : p.gender);
    fillText("personNid", p.nid);
    fillText("religionOther", p.religionOther);

    fillText("fatherBrn", f.brn);
    fillText("fatherBirthDate", f.birthDate);
    fillNameText("fatherNameBn", f.nameBn);
    fillNameText("fatherNameEn", f.nameEn);
    fillText("fatherPassportNumber", f.passport);
    await selectWhenReady("fatherNationality", f.nationality);

    fillText("motherBrn", m.brn);
    fillText("motherBirthDate", m.birthDate);
    fillNameText("motherNameBn", m.nameBn);
    fillNameText("motherNameEn", m.nameEn);
    fillText("motherPassportNumber", m.passport);
    await selectWhenReady("motherNationality", m.nationality);

    // The office radio only selects the registration office address type.
    // It must not decide which form address blocks are filled. Always fill
    // permanent and present addresses from their own verified JSON objects.
    // BDRIS may default this checkbox to checked, so set its state BEFORE
    // starting the dependent address cascades; otherwise it silently copies
    // permanent over present while the selectors are still loading.
    const addressesAreSame = sameAddress(data.permanentAddress, data.presentAddress);
    const copyPermToPresent = el("copyPermAddrToPrsntAddr");
    if (!copyPermToPresent) {
      manualWarning("স্থায়ী ও বর্তমান একই নির্বাচন পাওয়া যায়নি", "ঠিকানা আলাদাভাবে পূরণ করা যায়নি");
      return;
    }
    if (copyPermToPresent.checked !== addressesAreSame && !copyPermToPresent.disabled) {
      copyPermToPresent.click();
      await sleep(350);
    }
    if (copyPermToPresent.checked !== addressesAreSame) {
      manualWarning("স্থায়ী ও বর্তমান ঠিকানার checkbox state ঠিক হয়নি", "BDRIS-এ ঠিকানা পূরণ বন্ধ রাখা হয়েছে");
      return;
    }

    const permLocationId = await geo("permAddr", data.permanentAddress);
    if (!permLocationId.ok) { manualWarning("স্থায়ী ঠিকানার field পূরণ হয়নি", `${permLocationId.id}<br>${permLocationId.reason}`); return; }

    // V3.4.6 fills each address using BDRIS's own select cascade.
    // Never substitute permanentAddress here: /2 intentionally has a
    // separate office-derived presentAddress.
    let presentLocationId = await geo("prsntAddr", data.presentAddress);
    if (!presentLocationId.ok) { manualWarning("বর্তমান ঠিকানার field পূরণ হয়নি", `${presentLocationId.id}<br>${presentLocationId.reason}`); return; }

    // BDRIS can finish a previous geo callback asynchronously. Complete the
    // two normal address blocks first, then run Birth Place last so its final
    // cascade cannot reset the other address blocks during their fill.
    await sleep(1200);
    // Birth Place is always the final address cascade, so late callbacks
    // cannot overwrite the other address blocks during their fill.
    const birthLocationId = await geo("birthPlace", data.birthPlace);
    if (!birthLocationId.ok) { manualWarning("জন্মস্থানের field পূরণ হয়নি", `${birthLocationId.id}<br>${birthLocationId.reason}`); return; }
    await sleep(1500);
    // Capture BN/EN from the actual selected BDRIS DOM, not inferred JSON.
    // Many BDRIS screens have only BN composite fields; their selected <option>
    // carries the English name in data-name-en / title attributes.
    const selectedAddressText=(prefix,language)=>{
      const composite=document.getElementById(prefix+(language==='en'?'En':'Bn'))?.value?.trim()||'';
      const ids=['HouseRoad'+(language==='en'?'En':'Bn'),'VilAreaTown'+(language==='en'?'En':'Bn'),'PostOfc'+(language==='en'?'En':'Bn'),
        'Area','WardInPaurasavaOrUnion','WardInCityCorp','PaurasavaOrUnion','CityCorpCantOrUpazila','Dist','Div'];
      const parts=[];
      for(const suffix of ids){
        const node=document.getElementById(prefix+suffix);if(!node)continue;
        let value='';
        if(node.tagName==='SELECT'){
          const option=node.selectedOptions?.[0];
          if(!option||!node.value||node.value==='-1')continue;
          value=language==='en'?(option.dataset.nameEn||option.dataset.englishName||option.getAttribute('data-name-en')||''):
            (option.dataset.nameBn||option.textContent||'');
          // English must be provided by BDRIS; never transliterate BN here.
        }else if(suffix!=='Area')value=node.value||'';
        value=String(value).replace(/\s+/g,' ').trim();
        if(value&&!parts.includes(value))parts.push(value);
      }
      return parts.length?parts.join(', '):composite;
    };
    const selectedAddresses={};
    for(const [key,bnId,enId] of [
      ['birth','birthPlaceBn','birthPlaceEn'],
      ['permanent','permAddrBn','permAddrEn'],
      ['present','prsntAddrBn','prsntAddrEn']
    ]){
      const prefix=key==='birth'?'birthPlace':key==='permanent'?'permAddr':'prsntAddr';
      const bn=selectedAddressText(prefix,'bn');
      const en=selectedAddressText(prefix,'en');
      if(bn)selectedAddresses[key+'Bn']=bn;
      if(en)selectedAddresses[key+'En']=en;
    }
    sessionStorage.setItem('bdrisBotSelectedAddresses',JSON.stringify(selectedAddresses));

    // IMPORTANT: BDRIS performs asynchronous address resets while dependent
    // geo lists are being populated. In some runs that callback can change a
    // previously valid LocationId to -1/empty after the visible address still
    // looks correct. Preserve the ids produced by BDRIS itself and restore
    // only if an async callback clears them. Never trigger another geo change.
    await sleep(700);
    rememberExpectedGeoId("permAddr", permLocationId.locationId);
    rememberExpectedGeoId("prsntAddr", presentLocationId.locationId);
    rememberExpectedGeoId("birthPlace", birthLocationId.locationId);
    await Promise.all([
      stabilizeGeoLocation("permAddr", permLocationId.locationId, 3500),
      stabilizeGeoLocation("prsntAddr", presentLocationId.locationId, 3500),
      stabilizeGeoLocation("birthPlace", birthLocationId.locationId, 3500)
    ]);

    console.log("[BDRIS AutoFill V3.3] native cascade completed", {
      birthPlace: getGeoLocationId("birthPlace"),
      permanent: getGeoLocationId("permAddr"),
      present: getGeoLocationId("prsntAddr")
    });

    // No final division re-trigger here. Re-triggering it after the full
    // address chain is populated can reset district/upazila/union/ward fields.

    const app = data.applicant || {};
    const birthYear = Number(String(p.birthDate || "").split(/[\/-]/).pop());
    const relation = birthYear && birthYear <= 2007 ? "SELF" : "OTHERS";
    const relationNode = relation === "SELF"
      ? (el("self") || document.querySelector("input[name='relationWithApplicant'][value='SELF']"))
      : (el("others") || document.querySelector("input[name='relationWithApplicant'][value='OTHERS']"));
    // SELF is intentionally selected only after both documents are uploaded.
    // OTHERS must stay here because it reveals the fixed guardian fields.
    if (relation === "OTHERS" && relationNode && !relationNode.checked) relationNode.click();
    if (relation === "OTHERS") {
      // BDRIS default guardian information for births from 2008 onward.
      // This is intentionally fixed and does not come from the user JSON.
      fillText("applicantBrn", "19875919471036920");
      fillText("applicantDob", "10/08/1987");
      fillText("applicantName", "MST NIPA AKTER");
    }
    fillText("email", data.email ?? app.email);
    fillText("phone", data.phone ?? app.phone);

    // Safe checkboxes only when explicitly requested.
    if (data.copyBirthPlaceToPermAddr === true) {
      const c = el("copyBirthPlaceToPermAddr");
      if (c && !c.checked) c.click();
    }
    {
      const c = el("copyPermAddrToPrsntAddr");
      if (!c) { manualWarning("স্থায়ী ও বর্তমান একই নির্বাচন পাওয়া যায়নি", "ঠিকানা আলাদাভাবে যাচাই করা যায়নি"); return; }
      if (addressesAreSame) {
        if (!c.checked && !c.disabled) c.click();
        if (!c.checked) { manualWarning("স্থায়ী ও বর্তমান একই নির্বাচন হয়নি", "ঠিকানা কপি নিশ্চিত করা যায়নি"); return; }
        const copied = await waitForNativePresentCopy(12000);
        if (!copied.ok || String(copied.locationId) !== String(permLocationId.locationId)) {
          manualWarning("স্থায়ী ও বর্তমান একই নির্বাচন সম্পন্ন হয়নি", "BDRIS ঠিকানা কপি নিশ্চিত করেনি");
          return;
        }
        presentLocationId = copied;
      } else {
        // Different addresses must remain independent. Explicitly keep the
        // copy checkbox off and verify the present selector still matches the
        // office-derived presentAddress after all asynchronous cascades.
        if (c.checked && !c.disabled) c.click();
        if (c.checked) { manualWarning("ভিন্ন ঠিকানার checkbox বন্ধ হয়নি", "স্থায়ী ঠিকানা বর্তমান ঠিকানায় কপি হয়ে যেতে পারে"); return; }
        await sleep(500);
        const actualPresentId = getGeoLocationId("prsntAddr");
        if (String(actualPresentId) !== String(presentLocationId.locationId)) {
          manualWarning("বর্তমান ঠিকানার আলাদা নির্বাচন বদলে গেছে", `প্রত্যাশিত: ${presentLocationId.locationId}<br>পাওয়া গেছে: ${actualPresentId}`);
          return;
        }
      }
    }

    // These are deliberately the last form actions.
    console.log("[BDRIS AutoFill] relation/declaration deferred until document 2", relation);

    // Continue through the three BDRIS pages in the site's fixed order.
    restoreExpectedGeoIds();
    // Run the requested console-equivalent only after every field, including
    // birthplace, has been filled and immediately before the first Next.
    addLeadingSpaceToRequestedNames();
    pushFlowTrace('FORM_FILL_COMPLETE',{minimizeTest:true});
    const step1 = await clickNextWhenReady("button.personIntroductionPageNextButton", "নাম ও জন্মতারিখ", "button.check-is-parent-verified");
    if (!step1) return;
    const parentsOk = await verifyParentsFor2013To2026(p.birthDate);
    if (!parentsOk) return;
    const step2 = await clickNextWhenReady("button.check-is-parent-verified", "পিতা-মাতার নিবন্ধন যাচাই", "button.brAddPermPrsntAddrNextButton");
    if (!step2) return;
    const step3 = await clickNextWhenReady("button.brAddPermPrsntAddrNextButton", "ঠিকানা", "input[type=\"file\"][name=\"files\"],input[type=\"file\"]");
    if (!step3) return;

    // Ask the Bot only after the document-upload page is reached. The watcher
    // was started at birth-date and now resolves when its input is ready.
    // We are now on the actual document page. Only at this point ask the Bot
    // for document 1; never request files while earlier pages are still open.
    pushFlowTrace('DOCUMENT_PAGE_READY',{fileInputs:document.querySelectorAll("input[type=file]").length});
    notifyDocumentReady(data);
    console.log("[BDRIS AutoFill V3.1 Patched] completed. Review all fields before proceeding.");
  }

  // Upload success must mean that BDRIS added a committed attachment row.
  // Merely closing the temporary upload box is not success: on a failed
  // upload BDRIS also removes that box, which previously caused Preview to
  // be clicked too early.
  const uploadStates = new Map();
  const uploadTrace=(index,stage,extra={})=>{
    const key=String(index);
    const state=uploadStates.get(key)||{committedBefore:committedAttachmentNodes().size,startedAt:Date.now(),trace:[]};
    state.trace=Array.isArray(state.trace)?state.trace:[];
    state.trace.push(`${Date.now()-state.startedAt}ms:${stage}`);
    state.trace=state.trace.slice(-30);
    Object.assign(state,extra);
    uploadStates.set(key,state);
    console.log(`[BDRIS TRACE D${key}] ${stage}`,{visibility:document.visibilityState,hidden:document.hidden,focus:document.hasFocus(),ready:document.readyState,...extra});
  };
  const committedAttachmentNodes = () => {
    const selectors = [
      ".template-download", "tr.template-download", ".file-preview-success",
      ".file-preview-frame.file-preview-success", ".files .name a",
      "[data-file-id]", "[data-attachment-id]", "[data-attachmentid]"
    ];
    const found = new Set();
    document.querySelectorAll(selectors.join(",")).forEach(node => {
      const row = node.closest("tr,.row,.file-preview-frame,.template-download") || node;
      // V102: a committed server-side row remains evidence even when this tab
      // is backgrounded or the responsive layout temporarily hides the row.
      if (row.isConnected) found.add(row);
    });
    // BDRIS deployments do not all use the same upload plug-in classes.
    // Their saved rows do, however, show the selected Bengali document type.
    document.querySelectorAll("form tr,form .row,form li,form .panel,form .card").forEach(row => {
      if (!row.isConnected || row.querySelector("select.attchment-type-upload")) return;
      const text=(row.innerText||row.textContent||"").replace(/\s+/g," ").trim();
      if (/(পিতা\s*\/\s*মাতা|পিতামহ|পিতামহী|চিকিৎস|ডাক্তার|হাসপাতাল)/i.test(text) && row.querySelector("img,a[href]")) found.add(row);
    });
    return found;
  };

  async function freshOtpCsrfToken() {
    const response=await fetch(location.href,{method:'GET',credentials:'include',cache:'no-store',redirect:'follow'});
    const target=new URL(response.url,location.href);
    if(!response.ok||target.origin!==location.origin||/\/login|\/user\/create/i.test(target.pathname))
      throw new Error('BDRIS session শেষ হয়েছে; OTP-এর জন্য নতুন করে লগইন/আবেদন প্রস্তুত করুন');
    const html=await response.text();
    const page=new DOMParser().parseFromString(html,'text/html');
    const token=page.querySelector('meta[name="_csrf"]')?.content||
      page.querySelector('meta[name="csrf-token"]')?.content||
      page.querySelector('input[name="_csrf"]')?.value||'';
    if(!token) throw new Error('BDRIS থেকে নতুন OTP session token পাওয়া যায়নি');
    return token;
  }

  window.__v154RegisterListener((msg, sender, sendResponse) => {
    if (msg?.type === "BDRIS_UPLOAD_OPEN") {
      const findInput=()=>document.querySelector("input[type='file'][name='files'],input[type='file']");
      const first=findInput();
      // Never open the native chooser from a background command. It requires
      // a real user gesture and causes: File chooser dialog can only be shown
      // with a user activation. The bridge injects the File object directly.
      if(first){sendResponse({ok:true,ready:true});return;}
      const has=document.querySelector("#hasAttachmentsBtn");
      if(has) has.click();
      const deadline=Date.now()+10000;
      const waitForInput=()=>{
        const input=findInput();
        if(input){sendResponse({ok:true,ready:true});return;}
        if(Date.now()<deadline){setTimeout(waitForInput,300);return;}
        sendResponse({ok:false,error:"Upload box তৈরি হয়নি। আগে 'ডকুমেন্ট আছে' চাপুন।"});
      };
      setTimeout(waitForInput,400);
      return true;
    }
    if (msg?.type === "BDRIS_UPLOAD_TYPE") {
      const selects=[...document.querySelectorAll("select.attchment-type-upload")].filter(s=>s.offsetParent!==null&&s.options.length>1);
      if(!selects.length){sendResponse({ok:false,error:"File Type select পাওয়া যায়নি।"});return;}
      selects.forEach(s=>s.focus()); sendResponse({ok:true}); return;
    }
    if (msg?.type === "BDRIS_UPLOAD_START") {
      const candidates=[...document.querySelectorAll("button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload")]
        .filter(x=>x.offsetParent!==null&&!x.disabled);
      const b=candidates[candidates.length-1]||[...document.querySelectorAll("button,input[type='button']")]
        .find(x=>x.offsetParent!==null&&!x.disabled&&/^(start|upload|আপলোড)$/i.test((x.innerText||x.value||"").trim()));
      if(!b){sendResponse({ok:false,error:"Start button পাওয়া যায়নি।"});return;}
      b.click(); sendResponse({ok:true}); return;
    }
    if(msg?.type==='BDRIS_CHILD_ORDER_REPLY') {
      const candidate=String(msg.value??'').replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim();
      if(!/^(?:[1-9]|10|11)$/.test(candidate)){sendResponse({ok:false,error:'১–১১ এর মধ্যে সংখ্যা দিন'});return;}
      if(!childOrderWaiter || childOrderWaiter.sessionKey!==String(msg.sessionKey||'')){
        sendResponse({ok:false,error:'এই আবেদনে সন্তান ক্রমের অপেক্ষা নেই'});return;
      }
      const waiter=childOrderWaiter;childOrderWaiter=null;clearTimeout(waiter.timer);
      waiter.resolve(candidate);sendResponse({ok:true,accepted:true});return;
    }
    if(msg?.type==='BDRIS_PARENT_180_DAY_REPLY') {
      const rawVal = (msg.value !== undefined) ? msg.value : (msg.payload !== undefined ? msg.payload : msg.text);
      const parsed = parseParent180ReplyPayload(rawVal);
      if(!parsed.brn || parsed.brn.length!==17){
        sendResponse({ok:false,error:'১৭ ডিজিটের BRN পাওয়া যায়নি'});return;
      }
      if(!parent180Waiter || parent180Waiter.sessionKey!==String(msg.sessionKey||'')){
        sendResponse({ok:false,error:'এই আবেদনে ১৮০-দিনের তথ্য আপডেটের অপেক্ষা নেই'});return;
      }
      const waiter=parent180Waiter;parent180Waiter=null;clearTimeout(waiter.timer);
      waiter.resolve(rawVal);sendResponse({ok:true,accepted:true});return;
    }
    if (msg?.type === "BDRIS_ACTION") {
      const first = ss => ss.map(s=>document.querySelector(s)).find(Boolean);
      if(msg.action==='VERIFY_ORIGINAL_FIELDS'){
        try{
          const data=msg.json||{};
          const p=data.person||{},f=data.father||{},m=data.mother||{};
          const split=(v)=>String(v||'').trim().split(/\s+/).filter(Boolean);
          const full=(a,b)=>[a,b].filter(Boolean).join(' ').trim();
          const bn=split(p.nameBn),en=split(p.nameEn);
          const targets={
            personFirstNameBn:p.firstNameBn||bn[0]||'',
            personLastNameBn:p.lastNameBn||bn.slice(1).join(' '),
            personFirstNameEn:p.firstNameEn||en[0]||'',
            personLastNameEn:p.lastNameEn||en.slice(1).join(' '),
            fatherNameBn:f.nameBn||'',fatherNameEn:f.nameEn||'',
            motherNameBn:m.nameBn||'',motherNameEn:m.nameEn||''
          };
          const repaired=[],missing=[],mismatched=[];let checked=0;
          for(const [id,wanted] of Object.entries(targets)){
            if(!String(wanted||'').trim())continue;
            const node=document.getElementById(id);
            if(!node){missing.push(id);continue;}
            if(!('value' in node)){missing.push(id);continue;}
            checked++;
            if(!String(node.value||'').trim()){
              fillNameText(id,wanted);repaired.push(id);
            }else if(String(node.value).trim()!==String(wanted).trim()){
              mismatched.push(id);
            }
          }
          // Never overwrite a nonempty conflicting name. A user may have
          // corrected it manually; require human verification instead.
          if(mismatched.length)throw new Error('মূল JSON-এর সঙ্গে নামের অমিল: '+mismatched.join(', '));
          if(missing.length)throw new Error('BDRIS editable field পাওয়া যায়নি: '+missing.join(', '));
          if(!checked)throw new Error('এই পেজে কোনো editable নামের ঘর পাওয়া যায়নি');
          sendResponse({ok:true,checked,repaired});
        }catch(error){sendResponse({ok:false,error:error.message});}
        return;
      }
      if(msg.action==='GET_PAGE_STATUS') {
        sendResponse({ok:true,url:location.pathname,
          documentReady:!!document.querySelector("input[type='file'][name='files'],input[type='file']"),
          bdrisError:visibleBdrisError()});
        return;
      }
      if(msg.action==="GET_PAGE_SNAPSHOT"){
        try{
          const clone=document.documentElement.cloneNode(true);
          // Bot renders this HTML in an isolated local Chrome. Preserve the
          // live BDRIS layout without relying on remote CSS loading by copying
          // the important computed properties inline for every element.
          const styleProps=[
            "display","visibility","position","box-sizing","float","clear","overflow","overflow-x","overflow-y",
            "width","height","min-width","min-height","max-width","max-height","top","right","bottom","left","z-index",
            "margin","margin-top","margin-right","margin-bottom","margin-left","padding","padding-top","padding-right","padding-bottom","padding-left",
            "font","font-family","font-size","font-weight","font-style","line-height","letter-spacing","text-align","text-decoration","text-transform","white-space",
            "color","background","background-color","background-image","background-size","background-position","background-repeat",
            "border","border-width","border-style","border-color","border-radius","box-shadow","opacity",
            "flex","flex-direction","flex-wrap","align-items","align-content","justify-content","gap","grid-template-columns","grid-template-rows","grid-column","grid-row",
            "vertical-align","object-fit","object-position","transform","transform-origin"
          ];
          const sourceNodes=[document.documentElement,...document.documentElement.querySelectorAll("*")];
          const cloneNodes=[clone,...clone.querySelectorAll("*")];
          sourceNodes.forEach((source,index)=>{
            const target=cloneNodes[index]; if(!target||target.tagName==="SCRIPT") return;
            const computed=getComputedStyle(source);
            const css=styleProps.map(prop=>`${prop}:${computed.getPropertyValue(prop)}`).join(";");
            target.setAttribute("style",css);
          });
          clone.querySelectorAll("script,meta[http-equiv='Content-Security-Policy'],meta[http-equiv='refresh']").forEach(node=>node.remove());
          const originalFields=[...document.querySelectorAll("input,textarea,select")];
          const clonedFields=[...clone.querySelectorAll("input,textarea,select")];
          originalFields.forEach((source,index)=>{
            const target=clonedFields[index]; if(!target) return;
            if(source.tagName==="TEXTAREA") target.textContent=source.value;
            else if(source.tagName==="SELECT") [...target.options].forEach((option,i)=>{
              if(i===source.selectedIndex) option.setAttribute("selected",""); else option.removeAttribute("selected");
            });
            else target.setAttribute("value",source.value||"");
            if("checked" in source){if(source.checked) target.setAttribute("checked","");else target.removeAttribute("checked");}
          });
          const rootStyle="height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;overflow-y:visible!important;";
          clone.setAttribute("style",(clone.getAttribute("style")||"")+rootStyle);
          const clonedBody=clone.querySelector("body");
          if(clonedBody)clonedBody.setAttribute("style",(clonedBody.getAttribute("style")||"")+rootStyle);
          const base=document.createElement("base"); base.href=location.href; clone.querySelector("head")?.prepend(base);
          const liveNodes=[document.documentElement,document.body,...document.querySelectorAll("body *")];
          const liveBottom=Math.ceil(liveNodes.reduce((max,node)=>{const value=node.getBoundingClientRect().bottom+scrollY;return Number.isFinite(value)?Math.max(max,value):max;},0));
          sendResponse({ok:true,html:"<!doctype html>"+clone.outerHTML,url:location.href,
            width:innerWidth,height:innerHeight,fullWidth:Math.max(document.documentElement.scrollWidth,document.body?.scrollWidth||0,innerWidth),
            fullHeight:Math.max(document.documentElement.scrollHeight,document.body?.scrollHeight||0,liveBottom,innerHeight)});
        }catch(error){sendResponse({ok:false,error:error.message});}
        return;
      }
      if(msg.action==="CHECK_UPLOAD_STATUS"){
        const visible=node=>!!node&&node.offsetParent!==null;
        const failure=[...document.querySelectorAll(".file-preview-error,.file-upload-error,.kv-fileinput-error,.alert-danger")]
          .find(node=>visible(node)&&/upload|file|document|আপলোড|ফাইল/i.test(node.innerText||node.textContent||""));
        const active=[...document.querySelectorAll(".progress-bar.active,.progress-bar-striped.active,.file-uploading,.kv-upload-progress")]
          .some(node=>visible(node)&&getComputedStyle(node).display!=="none"&&getComputedStyle(node).visibility!=="hidden");
        if(failure){sendResponse({ok:true,status:"failed",error:(failure.innerText||failure.textContent||"Upload failed").trim()});return;}
        const startVisible=[...document.querySelectorAll("button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload")]
          .some(node=>visible(node)&&!node.disabled);
        const typeVisible=[...document.querySelectorAll("select.attchment-type-upload")].some(visible);
        const state=uploadStates.get(String(msg.index));
        const committedCount=committedAttachmentNodes().size;
        const committedAdded=!!state&&committedCount>state.committedBefore;
        if(!active&&!startVisible&&!typeVisible&&committedAdded){
          uploadTrace(msg.index,'COMMITTED_SUCCESS',{committedCount});
          const trace=[...(uploadStates.get(String(msg.index))?.trace||[])];
          uploadStates.delete(String(msg.index));
          sendResponse({ok:true,status:"success",committedCount,committedAdded:true,trace});return;
        }
        const diagnostics={
          visibilityState:document.visibilityState, hasFocus:document.hasFocus(), readyState:document.readyState,
          href:location.href, committedCount, committedAdded, active, startVisible, typeVisible,
          fileInputs:document.querySelectorAll("input[type='file']").length,
          typeSelects:document.querySelectorAll("select.attchment-type-upload").length,
          startButtons:document.querySelectorAll("button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload").length,
          bdrisError:visibleBdrisError()||"",
          trace:[...(state?.trace||[])]
        };
        sendResponse({ok:true,status:"pending",...diagnostics});return;
      }
      if(msg.action==="FINALIZE_PREVIEW"){
        (async()=>{
          try{
            const relation=String(msg.relation||"SELF").toUpperCase();
            const relationNode=relation==="OTHERS"
              ? first(["#others","input[name='relationWithApplicant'][value='OTHERS']"])
              : first(["#self","input[name='relationWithApplicant'][value='SELF']"]);
            if(relationNode&&!relationNode.checked) relationNode.click();
            const declaration=first(["#declaration"]);
            if(declaration&&!declaration.checked&&!declaration.disabled) declaration.click();
            const deadline=Date.now()+45000;
            let button=null;
            while(Date.now()<deadline){
              button=document.querySelector("#brPreviewButton");
              if(button&&!button.disabled&&button.getAttribute("aria-disabled")!=="true") break;
              await new Promise(r=>setTimeout(r,300));
            }
            if(!button||button.disabled) throw new Error("Preview button ready হয়নি");
            // /user/create navigation destroys this content-script context.
            // Acknowledge first, then click, otherwise Chrome reports that
            // the async response channel closed and the Bot wrongly uses CDP.
            sendResponse({ok:true,previewClickStarted:true});
            setTimeout(()=>button.click(),0);
          }catch(error){sendResponse({ok:false,error:error.message});}
        })();
        return true;
      }
      if(msg.action==="CONFIRM_PREVIEW_DOCUMENTS"){
        (async()=>{
          try{
            const visible=node=>!!node&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=="hidden";
            const modal=[...document.querySelectorAll('.modal.show,.modal.in,[role="dialog"]')]
              .find(node=>visible(node)&&/ডকুমেন্ট|attachment/i.test(node.innerText||""));
            if(!modal){sendResponse({ok:true,confirmed:false});return;}
            const button=[...modal.querySelectorAll('button,input[type="button"],input[type="submit"]')]
              .find(node=>visible(node)&&/আমার কাছে.*ডকুমেন্ট.*আছে/.test((node.innerText||node.value||"").replace(/\s+/g," ")));
            if(!button)throw new Error('BDRIS ডকুমেন্ট popup খোলা, কিন্তু সবুজ “ডকুমেন্টগুলি আছে” বোতাম পাওয়া যায়নি');
            button.click();
            const deadline=Date.now()+12000;
            while(Date.now()<deadline){
              if(!visible(modal)||!/\b(?:show|in)\b/.test(modal.className||'')){
                sendResponse({ok:true,confirmed:true});return;
              }
              await new Promise(resolve=>setTimeout(resolve,200));
            }
            throw new Error('ডকুমেন্ট আছে নির্বাচন করা হয়েছে, কিন্তু BDRIS popup বন্ধ হয়নি');
          }catch(error){sendResponse({ok:false,error:error.message});}
        })();
        return true;
      }
      if(msg.action==="WAIT_PREVIEW_READY"){
        (async()=>{
          try{
            const deadline=Date.now()+45000;
            let previous='',stableSince=0;
            while(Date.now()<deadline){
              const text=(document.body?.innerText||'').replace(/\s+/g,' ').trim();
              const visible=node=>!!node&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=="hidden";
              const blocking=[...document.querySelectorAll('.modal.show,.modal.in,[role="dialog"],.loading,.spinner,.blockUI')]
                .some(node=>visible(node));
              const otp=!!document.querySelector('#otp,input[name="otp"],input[placeholder*="OTP"],input[placeholder*="ওটিপি"]');
              const complete=document.readyState==='complete'&&otp&&
                /জন্মস্থান|জন্মস্থানের ঠিকানা/.test(text)&&/পিতার তথ্য/.test(text)&&/মাতার তথ্য/.test(text)&&!blocking;
              const signature=complete?text:'';
              if(signature&&signature===previous){
                if(Date.now()-stableSince>=1800){
                  await document.fonts?.ready;
                  await Promise.all([...document.images].filter(visible).map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.addEventListener('load',resolve,{once:true});img.addEventListener('error',resolve,{once:true});setTimeout(resolve,3000)})));
                  sendResponse({ok:true});return;
                }
              }else{previous=signature;stableSince=Date.now();}
              await new Promise(resolve=>setTimeout(resolve,250));
            }
            throw new Error('BDRIS-এর সম্পূর্ণ Preview/OTP পেজ ৪৫ সেকেন্ডেও প্রস্তুত হয়নি; অসম্পূর্ণ screenshot পাঠানো হয়নি');
          }catch(error){sendResponse({ok:false,error:error.message});}
        })();
        return true;
      }
      let n, ok=false;
      if(msg.action==="UPLOAD"){
        n=first([".fileinput-button input[type='file'][name='files']","input[type='file'][name='files']"]);
        if(n){ok=true;}
      } else if(msg.action==="OPEN_UPLOAD"){
        n=first([".fileinput-button input[type='file'][name='files']","input[type='file'][name='files']","input[type='file']"]);
        // The file input is only checked here. Opening the native chooser is
        // intentionally avoided; UPLOAD_FILE performs direct injection.
        if(n){ok=true;}
      } else if(msg.action==="UPLOAD_FILE"){
        (async()=>{
          try{
            console.log("[BDRIS UPLOAD] UPLOAD_FILE command received", {index:msg.index,name:msg.name});
            uploadStates.set(String(msg.index), {
              committedBefore: committedAttachmentNodes().size,
              startedAt: Date.now(), trace:[]
            });
            uploadTrace(msg.index,'COMMAND_RECEIVED');
            const inputSelector=".fileinput-button input[type='file'][name='files'],input[type='file'][name='files'],input[type='file']";
            const previousInputs=[...document.querySelectorAll(inputSelector)];
            if(String(msg.index)==="2"){
              const add=[...document.querySelectorAll("button,input[type='button'],a")].find(x=>{
                const label=(x.innerText||x.value||x.getAttribute("aria-label")||"").trim();
                return x.offsetParent!==null&&!x.disabled&&/সংযোজন|\badd\b/i.test(label);
              });
              if(add){
                add.click();
                const addDeadline=Date.now()+3500;
                while(Date.now()<addDeadline&&document.querySelectorAll(inputSelector).length<=previousInputs.length)
                  await new Promise(r=>setTimeout(r,150));
              }
            }
            const inputs=[...document.querySelectorAll(inputSelector)];
            n=inputs[inputs.length-1]||inputs[0];
            if(!n||!msg.base64) throw new Error("Upload input বা file data পাওয়া যায়নি");
            const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
            const waitStable=async(check,timeout=10000,stableNeeded=4)=>{
              const deadline=Date.now()+timeout;
              let stable=0;
              while(Date.now()<deadline){
                if(check()){
                  stable++;
                  if(stable>=stableNeeded) return true;
                }else stable=0;
                await sleep(200);
              }
              return false;
            };
            const startSelector="button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload";
            const findUploadScope=input=>{
              let node=input;
              for(let depth=0;node&&depth<8;depth++,node=node.parentElement){
                if(node.querySelector?.("select.attchment-type-upload")&&node.querySelector?.(startSelector)) return node;
              }
              return document;
            };
            const bytes=Uint8Array.from(atob(msg.base64), c=>c.charCodeAt(0));
            const file=new File([bytes],msg.name||"document.jpg",{type:msg.mime||"image/jpeg"});
            const dt=new DataTransfer(); dt.items.add(file); n.files=dt.files;
            n.dispatchEvent(new Event("input",{bubbles:true}));
            n.dispatchEvent(new Event("change",{bubbles:true}));
            n.dispatchEvent(new Event("blur",{bubbles:true}));
            uploadTrace(msg.index,'FILE_EVENTS_DISPATCHED',{fileName:file.name,fileSize:file.size});
            // DevTools used to hide this race by slowing the page down. Wait
            // until BDRIS has kept the chosen File object and built its row.
            const fileReady=await waitStable(()=>n.files?.length===1&&n.files[0]?.name===file.name,10000,5);
            if(!fileReady) throw new Error("Document file BDRIS upload box-এ প্রস্তুত হয়নি");
            uploadTrace(msg.index,'FILE_STABLE');
            const scope=findUploadScope(n);
            // BDRIS currently lists the parent/address document as 31 and
            // the medical/birth document as 30. Select the control belonging
            // to this file; another pending file can have its own dropdown.
            // BDRIS offers 41/40 for older applications and 31/30 for
            // applications from 2013 onward. Read the current file's actual
            // options so the birth year need not be guessed from bot state.
            const orderIds=String(msg.index)==="1" ? ["41","31","21","40","30","20"] : ["40","30","20","41","31","21"];
            const waitForTypeSelect=async(timeoutMs=12000)=>{
              const end=Date.now()+timeoutMs;
              while(Date.now()<end){
                const local=[...scope.querySelectorAll("select.attchment-type-upload")];
                const all=local.length ? local : [...document.querySelectorAll("select.attchment-type-upload")];
                const own=all.find(x=>x.id===file.name||x.name===file.name||x.id===n.files?.[0]?.name);
                const pick=own || all.filter(x=>x.offsetParent!==null).at(-1) || all.at(-1);
                if(pick && pick.options && pick.options.length>0) return pick;
                await sleep(200);
              }
              return null;
            };
            const select=await waitForTypeSelect(12000);
            let chosenVal="";
            if(select){
              const optionVals=[...select.options].map(x=>String(x.value??"").trim()).filter(Boolean);
              for(const cand of orderIds){
                if(optionVals.includes(cand)){ chosenVal=cand; break; }
              }
              if(!chosenVal){
                const firstValid=[...select.options].find(x=>String(x.value??"").trim() && !/^(0|-1|select|choose)$/i.test(String(x.value??"").trim()));
                if(firstValid) chosenVal=String(firstValid.value).trim();
              }
            }
            if(!chosenVal){
              chosenVal=String(msg.index)==="1" ? "41" : "30";
              uploadTrace(msg.index,"TYPE_FALLBACK_APPLIED",{documentType:chosenVal,hasSelect:!!select});
            }
            if(select){
              const matchedOpt=[...select.options].find(x=>String(x.value??"").trim()===chosenVal);
              if(matchedOpt){
                select.value=matchedOpt.value;
                select.dispatchEvent(new Event("input",{bubbles:true}));
                select.dispatchEvent(new Event("change",{bubbles:true}));
                await waitStable(()=>String(select.value||"").trim()===chosenVal&&!select.disabled,6000,3);
              }
            }
            uploadTrace(msg.index,"TYPE_STABLE",{documentType:chosenVal});
            // Allow the BDRIS plug-in to finish binding the selected file/type
            // before Start. This is required equally with DevTools open/closed.
            await sleep(700);
            const buttons=[...scope.querySelectorAll(startSelector)]
              .filter(x=>x.offsetParent!==null&&!x.disabled);
            if(!buttons.length){
              buttons.push(...[...scope.querySelectorAll("button,input[type='button']")]
                .filter(x=>x.offsetParent!==null&&!x.disabled&&/^(start|upload|আপলোড)$/i.test((x.innerText||x.value||"").trim())));
            }
            const start=buttons[buttons.length-1]||buttons[0];
            if(!start) throw new Error("Start Upload button পাওয়া যায়নি");
            uploadTrace(msg.index,'START_CLICK_BEFORE');
            start.click();
            uploadTrace(msg.index,'START_CLICK_AFTER');
            // Respond before BDRIS redraws/navigates the page. Waiting here
            // closes Chrome's message channel and produces the misleading
            // "message channel closed" upload error.
            sendResponse({ok:true,uploadStarted:true,index:msg.index});
          }catch(error){uploadTrace(msg.index,'UPLOAD_CODE_ERROR',{error:error.message});sendResponse({ok:false,error:error.message});}
        })();
        return true;
      } else if(msg.action==="DOC_TYPE"){
        const list=[...document.querySelectorAll("select.attchment-type-upload")].filter(x=>x.offsetParent!==null);
        n=list[list.length-1]||list[0];
        const o=n&&[...n.options].find(x=>String(x.value)===String(msg.value));
        if(o){n.value=o.value;n.dispatchEvent(new Event("change",{bubbles:true}));ok=true;}
      } else if(msg.action==="START_UPLOAD"){
        const starts=[...document.querySelectorAll("button.start,input.start,.fileinput-upload-button,button.fileinput-upload,.kv-file-upload")]
          .filter(x=>x.offsetParent!==null&&!x.disabled);
        n=starts[starts.length-1]||[...document.querySelectorAll("button,input[type='button']")]
          .find(x=>x.offsetParent!==null&&!x.disabled&&/^(start|upload|আপলোড)$/i.test((x.innerText||x.value||"").trim()));
        if(n){n.click();ok=true;}
      } else if(msg.action==="OTP_TOKEN_READY"){
        (async()=>{
          try {
            const token=await freshOtpCsrfToken();
            sendResponse({ok:true,ready:!!token});
          } catch(error) { sendResponse({ok:false,error:error.message}); }
        })();
        return true;
      } else if(msg.action==="SEND_OTP"){
        if(msg.csrfTokenMode){
          (async()=>{
          try{
            const c=msg.otpContext||{};
            const digits=String(msg.value||'').replace(/\D/g,'');
            if(!/^01[3-9]\d{8}$/.test(digits)) throw new Error("সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর দিন");
            const token=await freshOtpCsrfToken();
            const phone=digits.startsWith('880')?`+${digits}`:`+88${digits}`;
            const query=new URLSearchParams({
              appType:'BIRTH_REGISTRATION_APPLICATION', phone, email:'', officeId:'0', personUbrn:'',
              relation:c.relation||'SELF', applicantName:c.applicantName||'', applicantBrn:c.applicantBrn||'',
              applicantDob:c.applicantDob||'', officeAddressType:c.officeAddressType||'BIRTHPLACE'
            });
            const body=new URLSearchParams({
              'personInfoForBirth.personNameBn':c.personNameBn||'',
              'personInfoForBirth.personNameEn':c.personNameEn||'',
              'personInfoForBirth.father.personNameEn':c.fatherNameEn||'',
              'personInfoForBirth.mother.personNameEn':c.motherNameEn||''
            });
            const response=await fetch(`${location.origin}/api/otp/sent?${query.toString()}`,{
              method:'POST', credentials:'include', cache:'no-store',
              headers:{'X-CSRF-TOKEN':token,'X-Requested-With':'XMLHttpRequest','client':'bris','Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},
              body:body.toString()
            });
            const responseText=await response.text().catch(()=>'');
            let payload=null;try{payload=responseText?JSON.parse(responseText):null;}catch(_){}
            const serverMessage=String(payload?.message||payload?.error||payload?.detail||payload?.statusMessage||responseText||'').replace(/\s+/g,' ').trim().slice(0,300);
            const rejected=payload?.success===false||payload?.ok===false||payload?.status==='error'||/invalid|failed|error|rejected|not sent|ভুল|ব্যর্থ|পাঠানো হয়নি/i.test(serverMessage);
            if(!response.ok||rejected){sendResponse({ok:false,status:response.status===429?'limit':'unconfirmed',error:serverMessage||`BDRIS OTP API HTTP ${response.status}`,serverMessage,httpStatus:response.status});return;}
            sendResponse({ok:true,status:'submitted',csrfTokenUsed:true,httpStatus:response.status,serverMessage:serverMessage||'BDRIS original CSRF OTP request accepted'});
          }catch(error){sendResponse({ok:false,error:error.message});}
        })();
        return true;
        }
        (async()=>{
          try{
            const digits=String(msg.value||'').replace(/\D/g,'');
            if(!/^01[3-9]\d{8}$/.test(digits)) throw new Error("সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর দিন");
            const token=await freshOtpCsrfToken();
            const phone=first(["#phone","input[name='phone']","input[type='tel']"]);
            if(!phone) throw new Error("BDRIS OTP পেজে মোবাইল নম্বরের ঘর পাওয়া যায়নি");
            const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
            if(setter) setter.call(phone,digits); else phone.value=digits;
            phone.dispatchEvent(new Event("input",{bubbles:true}));
            phone.dispatchEvent(new Event("change",{bubbles:true}));

            // Refresh CSRF metadata and invoke BDRIS's own OTP form.
            // No third-party OTP provider is called from this route.
            document.querySelectorAll('meta[name="_csrf"],meta[name="csrf-token"]').forEach(meta=>meta.content=token);
            document.querySelectorAll('input[name="_csrf"],input[name="_csrf_token"]').forEach(input=>input.value=token);
            const form=phone.closest("form");
            if(!form) throw new Error("BDRIS OTP form পাওয়া যায়নি");
            const buttons=[...form.querySelectorAll('button,input[type="submit"],input[type="button"]')]
              .filter(button=>!button.disabled&&button.offsetParent!==null);
            const sendButton=buttons.find(button=>/otp|ওটিপি|কোড|send|পাঠান|প্রেরণ/i.test((button.innerText||button.value||button.getAttribute("aria-label")||"").trim()));
            if(!sendButton) throw new Error("BDRIS form-এ OTP পাঠানোর button পাওয়া যায়নি");
            sendButton.click();
            await sleep(1200);
            const visibleText=(document.body?.innerText||"").replace(/\s+/g," ").trim();
            const failure=visibleText.match(/(?:OTP|ওটিপি).{0,60}(?:ব্যর্থ|পাঠানো যায়নি|পাঠানো হয়নি|ভুল|সীমা|limit|failed|error)|(?:ব্যর্থ|পাঠানো যায়নি|পাঠানো হয়নি|সীমা|limit).{0,60}(?:OTP|ওটিপি)/i);
            if(failure) throw new Error(failure[0].slice(0,260));
            sendResponse({ok:true,status:"submitted",csrfTokenUsed:true,serverMessage:"BDRIS-এর নিজস্ব OTP form-এ request submit করা হয়েছে; SMS delivery BDRIS response-এর ওপর নির্ভরশীল"});
          }catch(error){sendResponse({ok:false,error:error.message});}
        })();
        return true;
      } else if(msg.action==="SUBMIT_OTP"){
        const phone=first(["#phone","input[name='phone']","input[type='tel']"]);
        if(phone&&msg.phone){
          const phoneSetter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
          if(phoneSetter) phoneSetter.call(phone,msg.phone); else phone.value=msg.phone;
          phone.dispatchEvent(new Event("input",{bubbles:true}));
          phone.dispatchEvent(new Event("change",{bubbles:true}));
        }
        const otpVisible=el=>!!el&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden"&&!el.disabled;
        n=first(["#otp","input[name='otp']","input[id*='otp' i]","input[name*='otp' i]","input[placeholder*='OTP' i]","input[placeholder*='ওটিপি']","input[aria-label*='otp' i]","input[autocomplete='one-time-code']","input[name*='verification' i]","input[id*='verification' i]"]);
        if(!otpVisible(n)) n=null;
        if(!n){
          const labels=[...document.querySelectorAll('label,span,div,p,strong,b')].filter(el=>{const t=(el.innerText||el.textContent||'').replace(/\s+/g,' ').trim();return t.length<100&&/otp|ওটিপি|one.?time|verification code|যাচাইকরণ কোড/i.test(t)&&otpVisible(el)});
          for(const label of labels){
            const forId=label.getAttribute('for');const byFor=forId&&document.getElementById(forId);
            if(byFor&&byFor.matches('input')&&otpVisible(byFor)){n=byFor;break;}
            const scope=label.closest('form,.form-group,.mb-3,.input-group,section,div')||label.parentElement;
            const candidate=scope&&[...scope.querySelectorAll('input:not([type=hidden])')].find(input=>otpVisible(input)&&(input.maxLength===6||/numeric|one-time-code/i.test(`${input.inputMode} ${input.autocomplete}`)));
            if(candidate){n=candidate;break;}
          }
        }
        if(!n){sendResponse({ok:false,error:"এই application page-এ OTP input পাওয়া যায়নি; Keeper page-এ Submit করা হয়নি"});return;}
        if(msg.value){
          const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
          if(setter) setter.call(n,msg.value); else n.value=msg.value;
          n.dispatchEvent(new Event("input",{bubbles:true}));
          n.dispatchEvent(new Event("change",{bubbles:true}));
        }
        const submitScope=n.closest('form')||n.parentElement?.parentElement||document;
        const b=[...submitScope.querySelectorAll("button,input[type='button'],input[type='submit']")]
          .find(x=>x.offsetParent!==null&&!x.disabled&&/সাবমিট|submit/i.test(x.innerText||x.value||x.getAttribute('aria-label')||""));
        if(!b){sendResponse({ok:false,error:"Submit button ready নয়"});return;}
        // Fill only. Background takes the main application's styled snapshot
        // before a separate command clicks Submit.
        sendResponse({ok:true,otpFilled:true,submitReady:true}); return;
      } else if(msg.action==="CLICK_OTP_SUBMIT"){
        const visible=el=>!!el&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden"&&!el.disabled;
        const otpInput=first(["#otp","input[name='otp']","input[id*='otp' i]","input[name*='otp' i]","input[placeholder*='OTP' i]","input[placeholder*='ওটিপি']","input[autocomplete='one-time-code']","input[name*='verification' i]","input[id*='verification' i]"]);
        const scope=otpInput?.closest('form')||otpInput?.parentElement?.parentElement||document;
        const b=[...scope.querySelectorAll("button,input[type='button'],input[type='submit']")]
          .find(x=>visible(x)&&/সাবমিট|submit/i.test(x.innerText||x.value||x.getAttribute('aria-label')||""));
        if(!b){sendResponse({ok:false,error:"এই application-এর OTP form-এ Submit button ready নয়"});return;}
        sendResponse({ok:true,submitStarted:true});
        setTimeout(()=>b.click(),0); return;
      } else if(msg.action==="READ_SUBMIT_RESULT"){
        const text=document.body?.innerText||"";
        const normalized=text.replace(/[\t\r ]+/g,' ').trim();
        // Read visible BDRIS validation messages on every poll. OTP expiry and
        // application validation errors must be returned immediately, not left
        // as "pending" until the 45-second timeout.
        const failurePatterns=[
          /ভুল.{0,20}ওটিপি|ওটিপি.{0,20}ভুল|সঠিক ওটিপি নয়|invalid\s*otp|otp.{0,20}incorrect|incorrect.{0,20}otp/i,
          /ওটিপি.{0,30}(?:মেয়াদ|মেয়াদ|সময়|সময়).{0,20}(?:শেষ|উত্তীর্ণ)|(?:মেয়াদ|মেয়াদ|সময়|সময়).{0,20}শেষ.{0,20}ওটিপি|otp.{0,20}expir(?:ed|y)|expired.{0,20}otp/i,
          /duplicated information|duplicate(?:d)? information|তথ্য.{0,20}(?:আগেই|ইতিমধ্যে).{0,20}(?:আছে|রয়েছে|রয়েছে)|ডুপ্লিকেট/i,
          /আবেদন.{0,20}(?:ব্যর্থ|বাতিল)|সাবমিট.{0,20}(?:ব্যর্থ|হয়নি|হয়নি)|submission.{0,20}failed|validation error/i,
          /The resource cannot be found|Requested URL:|HTTP\s*404|internal server error|service unavailable|temporarily unavailable/i
        ];
        const alerts=[...document.querySelectorAll('.alert-danger,.invalid-feedback,.text-danger,[role="alert"],.toast,.error-message')]
          .filter(node=>node.offsetParent!==null).map(node=>(node.innerText||node.textContent||'').replace(/\s+/g,' ').trim()).filter(Boolean);
        const failedLine=normalized.split('\n').map(x=>x.trim()).find(line=>failurePatterns.some(re=>re.test(line)));
        const actual=alerts.find(line=>failurePatterns.some(re=>re.test(line)))||failedLine;
        if(actual){sendResponse({ok:true,status:"failed",error:actual.slice(0,700),serverMessage:actual});return;}
        // BDRIS result page uses Bengali wording with a space: "সফল ভাবে
        // সাবমিট করা হয়েছে". Normalize Bengali digits before extracting the ID.
        const asciiText=text.replace(/[০-৯]/g,d=>'০১২৩৪৫৬৭৮৯'.indexOf(d));
        const match=asciiText.match(/(?:আবেদনপত্র\s*নম্বর|আবেদন\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
        const successText=/সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফল\s*ভাবে\s*সাবমিট\s*করা\s*হয়েছে|সফলভাবে\s*সাবমিট|সফলভাবে.*(?:জমা|দাখিল|সম্পন্ন)|application.*(?:submitted|successful)/i.test(text);
        const submitted=!!match||successText;
        // Read addresses from the BDRIS page itself after submission. Do not
        // rebuild these from the Bot JSON: BDRIS may render a fuller BN/EN
        // address than the source JSON contained.
        const cleanAddress=v=>String(v||'').replace(/\s+/g,' ').trim();
        const readLabeled=(patterns)=>{
          const nodes=[...document.querySelectorAll('tr,dt,dd,div,p,li,label,th,td')];
          for(const node of nodes){
            const own=cleanAddress(node.innerText||node.textContent);
            if(!own||!patterns.some(re=>re.test(own)))continue;
            if(node.matches('tr')){
              const cells=[...node.querySelectorAll('th,td')].map(x=>cleanAddress(x.innerText||x.textContent)).filter(Boolean);
              if(cells.length>1)return cleanAddress(cells.slice(1).join(' '));
            }
            const next=node.nextElementSibling;
            if(next){const value=cleanAddress(next.innerText||next.textContent);if(value&&!patterns.some(re=>re.test(value)))return value;}
            const parent=node.parentElement;
            if(parent){
              const kids=[...parent.children];const i=kids.indexOf(node);
              if(i>=0&&kids[i+1]){const value=cleanAddress(kids[i+1].innerText||kids[i+1].textContent);if(value)return value;}
            }
          }
          return '';
        };
        const addresses=submitted?{
          birthBn:readLabeled([/জন্মস্থানের?\s*ঠিকানা/i,/^জন্মস্থান$/i]),
          birthEn:readLabeled([/birth\s*place(?:\s*address)?/i]),
          permanentBn:readLabeled([/স্থায়ী\s*ঠিকানা/i]),
          permanentEn:readLabeled([/permanent\s*address/i]),
          presentBn:readLabeled([/বর্তমান\s*ঠিকানা/i]),
          presentEn:readLabeled([/present\s*address/i])
        }:{};
        // Only use values captured from the actual BDRIS form's selected
        // address fields. Never substitute unverified input JSON.
        if(submitted){
          try{
            const saved=JSON.parse(sessionStorage.getItem('bdrisBotSelectedAddresses')||'{}');
            for(const key of ['birthBn','birthEn','permanentBn','permanentEn','presentBn','presentEn']){
              if(!addresses[key]&&typeof saved[key]==='string')addresses[key]=saved[key];
            }
          }catch(_){}
        }
        sendResponse({ok:true,status:submitted?"success":"pending",applicationNumber:match?.[1]||"",addresses});return;
      } else if(msg.action==="SUBMIT"){
        n=first(["#otp","input[name='otp']","input[placeholder='OTP']"]);
        if(n&&msg.value){n.value=msg.value;n.dispatchEvent(new Event("input",{bubbles:true}));}
        const b=[...document.querySelectorAll("button,input[type='button'],input[type='submit']")].find(x=>(x.innerText||x.value||"").includes("সাবমিট"));
        if(b){b.click();ok=true;}
      } else if(msg.action==="HAS_ATTACHMENTS"){
        n=first(["#hasAttachmentsBtn"]); if(n){n.click();ok=true;}
      } else if(msg.action==="DECLARATION"){
        n=first(["#declaration"]); if(n&&!n.checked){n.click();ok=true;} else ok=!!n;
      } else if(msg.action==="SELF_RELATION"){
        n=first(["#self","input[name='relationWithApplicant'][value='SELF']"]); if(n){n.click();ok=true;}
      } else if(msg.action==="OTHER_RELATION"){
        n=first(["#others","input[name='relationWithApplicant'][value='OTHERS']"]); if(n){n.click();ok=true;}
      } else if(msg.action==="COPY_BIRTH_PERM"){
        n=first(["#copyBirthPlaceToPermAddr"]); if(n&&!n.checked){n.click();ok=true;} else ok=!!n;
      } else if(msg.action==="COPY_PERM_PRESENT"){
        n=first(["#copyPermAddrToPrsntAddr"]); if(n&&!n.checked){n.click();ok=true;} else ok=!!n;
      } else if(msg.action==="READ_APPLICATION_NO"){
        const text=document.body.innerText||"";
        const m=text.match(/(?:আবেদনপত্র\s*নম্বর|application\s*(?:no|number))\s*[:：]?\s*([0-9]{6,})/i);
        sendResponse({ok:!!m,applicationNumber:m?.[1]||"",error:m?undefined:"Application number পাওয়া যায়নি।"});
        return;
      }
      sendResponse({ok}); return;
    }
    if (msg?.type === "BDRIS_READY_CHECK") {
      const form=!!document.querySelector("form");
      const country=!!document.querySelector("#birthPlaceCountry,#permAddrCountry");
      const division=[...document.querySelectorAll("#birthPlaceDiv,#permAddrDiv")].some(x=>x.options?.length>1);
      const officeChoiceVisible = [el("officeBirthplace"),el("officePermanent")]
        .some(node => node && node.offsetParent !== null);
      sendResponse({ok:form&&country&&division,form,country,division,officeChoiceVisible});
      return;
    }
    if(msg?.type==="BDRIS_OTP_KEEPER_MARK"){
      document.title="[OTP KEEPER] BDRIS";
      document.documentElement.dataset.bdrisOtpKeeper="true";
      sendResponse({ok:true,marked:true});
      return;
    }
    if (msg?.type === "BDRIS_OPEN_APPLICATION") {
      const link = [...document.querySelectorAll("a[href]")].find(a =>
        a.getAttribute("href") === "/br/application" &&
        /জন্ম নিবন্ধন আবেদন/.test((a.innerText || a.textContent || "").trim())
      );
      if (link) {
        console.log("[BDRIS AutoFill] opening application from homepage");
        const target = new URL(link.getAttribute("href"), location.origin).href;
        // Navigate directly to the exact application href. A synthetic click
        // can be swallowed while the Bootstrap dropdown is open.
        sendResponse({ok:true,opened:true});
        setTimeout(()=>location.assign(target),0);
      } else {
        console.warn("[BDRIS AutoFill] application link not found on homepage");
        sendResponse({ok:false,error:'BDRIS homepage-এর আবেদন link প্রস্তুত নয়'});
      }
      return;
    }
    if (msg?.type === "BDRIS_OTP_KEEPER_READY_CHECK") {
      const phone=document.querySelector("#phone,input[name='phone'],input[type='tel']");
      const sendButton=[...document.querySelectorAll("button,input[type='button'],input[type='submit']")]
        .find(x=>x.offsetParent!==null&&!x.disabled&&/ওটিপি পাঠান|send otp/i.test(x.innerText||x.value||""));
      sendResponse({ok:true,ready:!!(phone&&sendButton),otpSender:!!(phone&&sendButton),url:location.href});
      return;
    }
    if (msg?.type === "BDRIS_OTP_KEEPER_INIT") {
      (async()=>{
        try {
          document.title="[OTP KEEPER] BDRIS";
          document.documentElement.dataset.bdrisOtpKeeper="true";
          const phone=document.querySelector("#phone,input[name='phone'],input[type='tel']");
          const sendButton=[...document.querySelectorAll("button,input[type='button'],input[type='submit']")]
            .find(x=>x.offsetParent!==null&&!x.disabled&&/ওটিপি পাঠান|send otp/i.test(x.innerText||x.value||""));
          if(phone&&sendButton){sendResponse({ok:true,ready:true,otpSender:true});return;}
          const selected=await selectOfficeType("BIRTHPLACE");
          if(!selected){sendResponse({ok:false,error:"জন্মস্থান session নির্বাচন হয়নি"});return;}
          const next=[...document.querySelectorAll("button,input[type='button'],input[type='submit'],a")]
            .find(x=>/পরবর্তী|পরিবর্তী|next|continue/i.test(String(x.innerText||x.value||x.getAttribute("aria-label")||"").replace(/\s+/g," ").trim())&&!x.disabled);
          if(next) next.click();
          sendResponse({ok:true,ready:false,navigating:!!next,birthplaceSession:true});
        }catch(error){sendResponse({ok:false,error:error.message});}
      })();
      return true;
    }
    if (msg?.type === "BDRIS_FILL") {
      sendResponse({ok:true,started:true});
      fill(msg.data || {}, msg.addressType || "ALL").catch(error => {
        console.error('[BDRIS AutoFill] fill failed',error);
        reportStageFailure('fill', error?.message || 'ফিল চলার সময় সমস্যা হয়েছে');
      });
      return;
    }
  });
})();
