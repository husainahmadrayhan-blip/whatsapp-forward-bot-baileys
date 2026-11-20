(()=>{
  if(window.__BDRIS_DISPLAY_CAPTURE_V2__) return 'already-installed';
  window.__BDRIS_DISPLAY_CAPTURE_V2__=true;
  const SOURCE='__BDRIS_DISPLAY_CAPTURE_V2__';
  let activeAction={label:'',at:0,id:''};
  let seq=0;
  const clean=v=>String(v||'').replace(/\s+/g,' ').trim().slice(0,500);
  // Ignore instructional/review copy. It is normal page content, not a validation result.
  const isInstructional=t=>/(আবেদনপত্রটি\s*সাবমিট\s*করার\s*পূর্বে|আবেদনকারীকে\s*দেখান|মনে\s*রাখবেন|একবার\s*সাবমিট\s*করা\s*হলে|আর\s*এডিট\s*করার\s*সুযোগ)/i.test(t);
  const isError=t=>/(\berror\b|failed|failure|invalid|incorrect|wrong|expired|duplicate|limit\s*(?:exceeded|reached)|has\s*to\s*be|must\s*be|otp.{0,25}(?:expired|invalid|wrong)|father\s+gender\s+has\s+to\s+be\s+male|ভুল\s*(?:ওটিপি|তথ্য|লিঙ্গ)|ওটিপি.{0,20}(?:ভুল|মেয়াদ|মেয়াদ)|মেয়াদ\s*শেষ|মেয়াদ\s*শেষ|ব্যর্থ|সর্বোচ্চ.{0,30}বার|ইতিমধ্যে\s*ব্যবহার|সঠিক\s*নয়|সঠিক\s*নয়)/i.test(t);
  const isSuccess=t=>/(successfully\s+(?:submitted|saved|verified)|application\s+(?:submitted|number)|সফলভাবে\s*(?:সাবমিট|জমা|যাচাই)|আবেদন\s*(?:সফল|জমা\s*হয়েছে|জমা\s*হয়েছে))/i.test(t);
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
  const selectors='.toast,.toast-message,.alert-danger,.alert-success,.alert-error,[role="alert"],.swal2-popup,.swal2-html-container,.invalid-feedback,.notification,.iziToast,.error-message,.success-message';
  const scan=root=>{
    try{
      if(root?.nodeType===1&&root.matches?.(selectors))emitDisplay(root);
      root?.querySelectorAll?.(selectors).forEach(emitDisplay);
    }catch(_){}
  };
  const start=()=>{
    if(!document.documentElement||window.__BDRIS_DISPLAY_OBSERVER_V2__)return;
    window.__BDRIS_DISPLAY_OBSERVER_V2__=true;
    new MutationObserver(records=>{
      for(const r of records){
        if(r.type==='characterData')scan(r.target.parentElement);
        for(const n of r.addedNodes||[])if(n.nodeType===1)scan(n);
        if(r.type==='attributes')scan(r.target);
      }
    }).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','aria-hidden']});
  };
  if(document.documentElement)start();else document.addEventListener('DOMContentLoaded',start,{once:true});
  return 'installed';
})();