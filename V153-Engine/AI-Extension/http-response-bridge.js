// Forwards sanitized BDRIS display messages, including parent verification results.
(() => {
  const SOURCE='__BDRIS_DISPLAY_CAPTURE_V3__';
  window.addEventListener('message',event=>{
    if(event.source!==window||event.origin!==location.origin)return;
    const data=event.data;
    if(!data||data.source!==SOURCE||data.type!=='DISPLAY_RESPONSE')return;
    const sessionKey=sessionStorage.getItem('bdrisBotSessionKey');
    if(!sessionKey)return;
    chrome.runtime.sendMessage({type:'BDRIS_DISPLAY_RESPONSE',sessionKey,item:data.item||{}}).catch(()=>{});
  });
})();
