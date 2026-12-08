'use strict';
const http=require('http'),{spawn}=require('child_process'),{chromium}=require('playwright');
const PORT=62631,CDP_PORT=9224,PROFILE='C:/projacts/whatsapp-forward-bot-baileys/V153-Engine/react-parser/deepseek-cdp-profile',CHROME='C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';
let browser=null,context=null,page=null,chromeProc=null,busy=false;
function hideChromeWindow(pid){
 if(!pid)return;
 const script='$targetPid='+pid+'; Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class WinHide { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd,int nCmdShow); }\'; $p=Get-Process -Id $targetPid -ErrorAction SilentlyContinue; if($p -and $p.MainWindowHandle -ne 0){[WinHide]::ShowWindow($p.MainWindowHandle,0)|Out-Null}';
 try{const h=spawn('powershell.exe',['-NoProfile','-WindowStyle','Hidden','-Command',script],{windowsHide:true,stdio:'ignore'});h.unref();}catch{}
}
async function connect(force=false){
 // Recover stale CDP sessions after Chrome/worker interruptions.
 if(force){try{if(browser)await browser.close().catch(()=>{});}catch{} browser=null;context=null;page=null;}
 if(browser){try{if(!browser.isConnected())throw Error('CDP disconnected');const pages=context?.pages()||[];page=pages.find(p=>!p.isClosed()&&p.url().startsWith('https://chat.deepseek.com/'))||null;if(!page)page=await context.newPage();if(!page.url().startsWith('https://chat.deepseek.com/'))await page.goto('https://chat.deepseek.com/',{waitUntil:'domcontentloaded',timeout:45000});return page;}catch(e){try{await browser.close().catch(()=>{});}catch{}browser=null;context=null;page=null;}}
 // Reuse an already-running CDP Chrome first; spawn only when it is not available.
 try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+CDP_PORT,{timeout:2500});}
 catch{
  try{chromeProc=spawn(CHROME,['--remote-debugging-port='+CDP_PORT,'--user-data-dir='+PROFILE,'--no-first-run','--start-maximized','https://chat.deepseek.com/'],{detached:true,stdio:'ignore',windowsHide:true});chromeProc.unref();}catch(e){throw Error('Chrome launch failed: '+e.message);}
  const deadline=Date.now()+25000;while(Date.now()<deadline){try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+CDP_PORT,{timeout:1200});break;}catch{await new Promise(r=>setTimeout(r,500));}}
  if(!browser)throw Error('DeepSeek CDP Chrome auto-connect timeout (25s)');
 }
 browser.on('disconnected',()=>{browser=null;context=null;page=null;console.warn('[DS-CDP] Browser disconnected; next request will auto-reconnect');});
 context=browser.contexts()[0];if(!context)throw Error('CDP connected but browser context missing');
 const pages=context.pages();page=pages.find(p=>!p.isClosed()&&p.url().startsWith('https://chat.deepseek.com/'))||await context.newPage();
 if(!page.url().startsWith('https://chat.deepseek.com/'))await page.goto('https://chat.deepseek.com/',{waitUntil:'domcontentloaded',timeout:45000});
 return page;
}
function normalize(obj){
 if(!obj||typeof obj!=='object'||Array.isArray(obj))return null;
 const rootContainer=(obj.fields&&typeof obj.fields==='object'&&!Array.isArray(obj.fields))?obj.fields:obj;
 const fields={};
 function mapKey(k){
  const s=String(k||'').trim();
  if(s==='person.dob')return 'person.birthDate';
  if(s==='father.dob')return 'father.birthDate';
  if(s==='mother.dob')return 'mother.birthDate';
  return s;
 }
 function collect(node,prefix){
  if(node===null||node===undefined)return;
  if(typeof node==='string'||typeof node==='number'||typeof node==='boolean'){
   const mapped=mapKey(prefix);
   if(/^(person|father|mother|birthPlace|permanentAddress|presentAddress)\.[A-Za-z]+$/.test(mapped)){
    fields[mapped]={value:String(node),source:''};
   }
   return;
  }
  if(typeof node!=='object'||Array.isArray(node))return;
  if(('value' in node)||('source' in node)){
   const mapped=mapKey(prefix);
   if(/^(person|father|mother|birthPlace|permanentAddress|presentAddress)\.[A-Za-z]+$/.test(mapped)){
    const v=node.value;
    const s=node.source;
    fields[mapped]={value:(v===null||v===undefined)?'':String(v),source:(s===null||s===undefined)?'':String(s)};
   }
   return;
  }
  for(const [k,v] of Object.entries(node)){
   const ks=String(k||'').trim();
   if(!ks)continue;
   const nextPrefix=prefix?`${prefix}.${ks}`:ks;
   collect(v,nextPrefix);
  }
 }
 collect(rootContainer,'');
 if(rootContainer!==obj){
  for(const [k,v] of Object.entries(obj)){
   if(k==='fields')continue;
   collect({[k]:v},'');
  }
 }
 return Object.keys(fields).length?{fields}:null;
}

function tryRepairAndParse(rawJsonStr){
 try{const parsed=normalize(JSON.parse(rawJsonStr));if(parsed)return parsed;}catch{}
 return null;
}

function extractJson(text){
 for(let i=0;i<text.length;i++){if(text[i]!=='{')continue;let depth=0,inString=false,escape=false;
 for(let j=i;j<text.length;j++){const c=text[j];if(inString){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')inString=false;continue;}if(c==='"')inString=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0){const res=tryRepairAndParse(text.slice(i,j+1));if(res)return res;break;}}
 }return null;
}
async function extract(prompt){
 let p;try{p=await connect();}catch(e){return{ok:false,error:'CDP connection/auto-recovery failed: '+e.message};}
 if(p.url().includes('/sign_in'))return{ok:false,needsLogin:true,error:'DeepSeek login required',url:p.url()};
 const input=p.locator('textarea:visible,[contenteditable="true"]:visible').last();await input.waitFor({state:'visible',timeout:20000});
 const md=p.locator('.ds-markdown');const beforeCount=await md.count();const beforeText=beforeCount?await md.nth(beforeCount-1).innerText().catch(()=>'' ):'';
 const sendButtons=p.locator('button:visible');let beforeSendState='';try{beforeSendState=await sendButtons.last().getAttribute('aria-label')||'';}catch{}
 await input.fill(prompt).catch(async()=>{await input.click();await p.keyboard.insertText(prompt);});
 await input.press('Enter').catch(()=>p.keyboard.press('Enter'));
 const end=Date.now()+45000;let body='',parsed=null,lastChange=Date.now(),lastText='';let freshSeen=false;
 while(Date.now()<end){
  if(p.isClosed())return{ok:false,error:'DeepSeek tab closed during generation; next request will auto-reconnect'};
  const count=await md.count();if(count){const candidate=await md.nth(count-1).innerText().catch(()=>'' );
   // Fresh response: a new markdown node OR changed latest node from the pre-send snapshot.
   const fresh=(count>beforeCount)||(candidate&&candidate!==beforeText);
   if(candidate&&fresh){freshSeen=true;body=candidate;if(candidate!==lastText){lastText=candidate;lastChange=Date.now();}parsed=extractJson(body);if(parsed){console.log('[DEEPSEEK RESPONSE CAPTURED] '+JSON.stringify({chars:body.length,parsed:true}));return{ok:true,json:parsed,rawReply:body};}}
   if(freshSeen&&body&&Date.now()-lastChange>3500){console.log('[DEEPSEEK RESPONSE INCOMPLETE] '+body.slice(-500));return{ok:false,error:'Fresh DeepSeek response stopped updating; JSON/schema parse failed',responseTail:body.slice(-2000)};}
  }
  await p.waitForTimeout(300);
 }
 if(body)console.log('[DEEPSEEK FULL REPLY] '+body.slice(-1200));
 return{ok:false,error:'DeepSeek response timeout: 45s',responseTail:body.slice(-2000)};
}
const s=http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:62529');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}if(req.method==='GET'&&req.url==='/health'){const loginRequired=!!(page&&!page.isClosed()&&(/\/sign_in|\/login/i.test(page.url())));res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,provider:'DeepSeek Web CDP',browserOpen:!!browser,busy,cdpPort:CDP_PORT,loginRequired,loginUrl:loginRequired?page.url():null,profilePersistent:true}));}if(req.method!=='POST'||req.url!=='/extract'){res.writeHead(404);return res.end('not found');}if(busy){res.writeHead(429);return res.end(JSON.stringify({ok:false,error:'DeepSeek worker busy'}));}let d='';req.on('data',c=>{d+=c;if(d.length>300000)req.destroy();});req.on('end',async()=>{busy=true;try{const b=JSON.parse(d);if(typeof b.prompt!=='string'||!b.prompt.trim())throw Error('Prompt missing');const strictPrompt=b.prompt+'\n\nSTRICT JSON: Return only the requested schema, no prose/markdown. Keep keys unchanged; fill only from source, never guess. Missing values are empty strings. For gender fields, use English enum only: MALE or FEMALE (never Bengali); preserve the original Bengali/English evidence in source if schema has source.';const result=await extract(strictPrompt);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));}catch(e){console.error('[DS-WORKER-ERR]',e&&e.stack?e.stack:e);if(!res.headersSent){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,error:String((e&&e.message)||e)}));}}finally{busy=false;}});});
if (require.main === module) {
 s.listen(PORT,'127.0.0.1',()=>console.log('DeepSeek CDP worker listening '+PORT+' (CDP '+CDP_PORT+')'));
}
module.exports = { normalize, tryRepairAndParse, extractJson };
