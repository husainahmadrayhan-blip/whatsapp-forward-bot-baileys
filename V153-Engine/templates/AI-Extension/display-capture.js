(()=>{
  if(window.__BDRIS_DISPLAY_CAPTURE_V3__) return 'already-installed';
  window.__BDRIS_DISPLAY_CAPTURE_V3__=true;
  const SOURCE='__BDRIS_DISPLAY_CAPTURE_V3__';
  let activeAction={label:'',at:0,id:''};
  let seq=0;
  const clean=v=>String(v||'').replace(/\s+/g,' ').trim().slice(0,500);
  // Ignore instructional/review copy. It is normal page content, not a validation result.
  const isInstructional=t=>/(আবেদনপত্রটি\s*সাবমিট\s*করার\s*পূর্বে|আবেদনকারীকে\s*দেখান|মনে\s*রাখবেন|একবার\s*সাবমিট\s*করা\s*হলে|আর\s*এডিট\s*করার\s*সুযোগ)/i.test(t);
  const parentSuccess=t=>/(?:father|mother)\s+(?:record\s+)?(?:found|verified|matched)|(?:পিতা|পিতার|মাতা|মাতার).{0,65}(?:রেকর্ড|নিবন্ধন).{0,35}(?:পাওয়া গেছে|পাওয়া গেছে|সঠিক|মিলেছে|যাচাই হয়েছে|যাচাই হয়েছে)|(?:record|নিবন্ধন).{0,35}(?:found|verified|matched)/i.test(t);
  const parentError=t=>/(?:father|mother).{0,80}(?:record\s+not\s+found|not\s+found|multiple\s+records|wrong\s+gender|gender.{0,20}(?:wrong|incorrect)|not\s+matched|does\s+not\s+match)|(?:record\s+not\s+found|multiple\s+records|wrong\s+gender|not\s+matched)|(?:পিতা|পিতার|মাতা|মাতার).{0,75}(?:পাওয়া যায়নি|পাওয়া যায়নি|নেই|একাধিক|সঠিক নয়|সঠিক নয়|মিলেনি|ভুল লিঙ্গ|লিঙ্গ ভুল)|(?:নিবন্ধন|রেকর্ড).{0,45}(?:পাওয়া যায়নি|পাওয়া যায়নি|একাধিক|মিলেনি)|(?:ভুল লিঙ্গ|লিঙ্গ সঠিক নয়|লিঙ্গ সঠিক নয়)/i.test(t);
  const isError=t=>parentError(t)||/(\berror\b|failed|failure|invalid|incorrect|wrong|expired|duplicate|limit\s*(?:exceeded|reached)|has\s*to\s*be|must\s*be|otp.{0,25}(?:expired|invalid|wrong)|father\s+gender\s+has\s+to\s+be\s+male|ভুল\s*(?:ওটিপি|তথ্য|লিঙ্গ)|ওটিপি.{0,20}(?:ভুল|মেয়াদ|মেয়াদ)|মেয়াদ\s*শেষ|মেয়াদ\s*শেষ|ব্যর্থ|সর্বোচ্চ.{0,30}বার|ইতিমধ্যে\s*ব্যবহার|সঠিক\s*নয়|সঠিক\s*নয়)/i.test(t);
  const isSuccess=t=>parentSuccess(t)||/(successfully\s+(?:submitted|saved|verified)|application\s+(?:submitted|number)|সফলভাবে\s*(?:সাবমিট|জমা|যাচাই)|আবেদন\s*(?:সফল|জমা\s*হয়েছে|জমা\s*হয়েছে))/i.test(t);
  const meaningful=t=>!!t && !isInstructional(t) && (isError(t)||isSuccess(t));
  const buttonLabel=el=>clean(el?.innerText||el?.value||el?.getAttribute?.('aria-label')||el?.title||'বাটন');
  document.addEventListener('click',ev=>{
    const el=ev.target?.closest?.('button,input[type="button"],input[type="submit"],[role="button"],a');
    if(!el)return;
    const label=buttonLabel(el);
    if(!label)return;
    activeAction={label,at:Date.now(),id:`act-${Date.now()}-${++seq}`};
  },true);
  const seen=new Map();
  const emitDisplay=(node)=>{
    try{
      const msg=clean(node?.innerText||node?.textContent||'');
      if(!meaningful(msg))return;
      const now=Date.now();
      // Only report a display message that appears shortly after a user/automation button click.
      if(!activeAction.at || now-activeAction.at>45000)return;
      const key=msg.toLowerCase(); if(now-(seen.get(key)||0)<7000)return; seen.set(key,now);
      for(const [k,t] of seen)if(now-t>20000)seen.delete(k);
      const error=isError(msg);
      if(!error&&!isSuccess(msg))return;
      window.postMessage({source:SOURCE,type:'DISPLAY_RESPONSE',item:{at:new Date().toISOString(),source:'BDRIS_DISPLAY',method:'DISPLAY',actionId:activeAction.id,action:activeAction.label,path:location.pathname.slice(0,160),status:0,ok:!error,kind:error?'validation-error':'success',message:msg}},location.origin);
    }catch(_){}
  };
  const selectors='.toast,.toast-message,.toast-body,.alert,.alert-danger,.alert-success,.alert-error,[role="alert"],[aria-live],.swal2-popup,.swal2-html-container,.swal2-validation-message,.invalid-feedback,.notification,.iziToast,.error-message,.success-message,.field-validation-error,.validation-summary-errors,.modal,.modal-dialog,.modal-content,.modal-body,.help-block,.text-danger,.text-success,.form-error';
  const scan=root=>{
    try{
      if(root?.nodeType===1&&root.matches?.(selectors))emitDisplay(root);
      root?.querySelectorAll?.(selectors).forEach(emitDisplay);
    }catch(_){}
  };
  let lastParentBodyText='';
  const scanParentBody=()=>{
    const action=activeAction.label||'';
    if(!activeAction.at||Date.now()-activeAction.at>45000||!/(mother|father|মাতা|পিতা|verify|যাচাই)/i.test(action))return;
    const body=String(document.body?.innerText||'').replace(/\\s+/g,' ').trim();
    if(!body||body===lastParentBodyText)return;
    lastParentBodyText=body;
    const re=/(?:father|mother).{0,90}(?:record\s+found|record\s+not\s+found|not\s+found|multiple\s+records|wrong\s+gender|not\s+matched|gender.{0,20}(?:wrong|incorrect))|(?:record\s+found|record\s+not\s+found|multiple\s+records|wrong\s+gender|not\s+matched)|(?:পিতা|পিতার|মাতা|মাতার).{0,90}(?:রেকর্ড|নিবন্ধন|পাওয়া যায়নি|পাওয়া যায়নি|নেই|একাধিক|সঠিক নয়|সঠিক নয়|মিলেছে|মিলেনি|পাওয়া গেছে|পাওয়া গেছে|ভুল লিঙ্গ)|(?:ভুল লিঙ্গ|লিঙ্গ সঠিক নয়|লিঙ্গ সঠিক নয়)/ig;
    const matches=[...body.matchAll(re)].map(m=>m[0]).filter(Boolean);
    if(matches.length)emitDisplay({innerText:matches.slice(-3).join(' | ')});
  };
  const start=()=>{
    if(!document.documentElement||window.__BDRIS_DISPLAY_OBSERVER_V3__)return;
    window.__BDRIS_DISPLAY_OBSERVER_V3__=true;
    new MutationObserver(records=>{
      for(const r of records){
        if(r.type==='characterData')scan(r.target.parentElement);
        for(const n of r.addedNodes||[])if(n.nodeType===1)scan(n);
        if(r.type==='attributes')scan(r.target);
      }
      scanParentBody();
    }).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','aria-hidden']});
  };
  if(document.documentElement)start();else document.addEventListener('DOMContentLoaded',start,{once:true});
  return 'installed';
})();