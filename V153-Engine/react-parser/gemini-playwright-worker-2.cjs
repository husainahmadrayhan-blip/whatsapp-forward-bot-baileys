'use strict';
const http = require('http');
const { chromium } = require('playwright');
const PORT = 62630;
const PROFILE = 'C:/projacts/whatsapp-forward-bot-baileys/V153-Engine/react-parser/gemini-playwright-profile-2';
const CHROME = 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';
let context = null, page = null, busy = false;
async function ensureBrowser() {
 if (!context) { context = await chromium.launchPersistentContext(PROFILE,{headless:false,executablePath:CHROME,viewport:{width:1280,height:900}}); page=context.pages()[0]||await context.newPage(); }
 if (!page||page.isClosed()) page=context.pages()[0]||await context.newPage();
 if (!page.url().startsWith('https://gemini.google.com/')) await page.goto('https://gemini.google.com/app',{waitUntil:'domcontentloaded',timeout:45000});
 return page;
}
function extractJson(text) {
 for(let i=text.length-1;i>=0;i--){if(text[i]!=='{')continue;let depth=0,q=false,esc=false;for(let j=i;j<text.length;j++){const c=text[j];if(q){if(esc)esc=false;else if(c==='\\')esc=true;else if(c==='"')q=false;continue;}if(c==='"')q=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0){try{const v=JSON.parse(text.slice(i,j+1));if(v&&v.fields&&typeof v.fields==='object')return v;}catch{}break;}}}
 return null;
}
async function extract(prompt) {
 const p=await ensureBrowser();const n=await p.getByRole('button',{name:/sign in/i}).count().catch(()=>0);if(n)return{ok:false,needsLogin:true,error:'Gemini login required'};
 const input=p.getByRole('textbox',{name:/enter a prompt for gemini/i}).first();await input.waitFor({state:'visible',timeout:15000});await input.fill(prompt);await p.getByRole('button',{name:/send message/i}).first().click();await p.waitForTimeout(18000);const text=await p.locator('body').innerText();const parsed=extractJson(text);return parsed?{ok:true,json:parsed}:{ok:false,error:'No JSON with fields found',responseTail:text.slice(-3000)};
}
const server=http.createServer((req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','http://127.0.0.1:62529');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
 if(req.method==='GET'&&req.url==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,browserOpen:!!context,busy}));}
 if(req.method==='GET'&&req.url==='/status'){(async()=>{try{const p=await ensureBrowser();const n=await p.getByRole('button',{name:/sign in/i}).count().catch(()=>0);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,browserOpen:!!context,loggedIn:n===0,needsLogin:n>0,busy}));}catch(e){res.writeHead(500);res.end(JSON.stringify({ok:false,error:e.message}));}})();return;}
 if(req.method!=='POST'||req.url!=='/extract'){res.writeHead(404);return res.end('not found');}
 if(busy){res.writeHead(429,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:false,error:'Worker busy'}));}
 let data='';req.on('data',c=>{data+=c;if(data.length>300000)req.destroy();});req.on('end',async()=>{busy=true;try{const b=JSON.parse(data);if(typeof b.prompt!=='string'||!b.prompt.trim()){res.writeHead(400,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:false,error:'Prompt missing'}));}const result=await extract(b.prompt);res.writeHead(result.ok||result.needsLogin?200:422,{'Content-Type':'application/json'});res.end(JSON.stringify(result));}catch(e){if(!res.headersSent){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,error:String(e.message||e)}));}}finally{busy=false;}});});
server.listen(PORT,'127.0.0.1',()=>{console.log('Worker 2 listening on '+PORT);ensureBrowser().then(()=>console.log('Chrome Worker 2 ready')).catch(e=>console.error('Worker 2 startup error:',e.message));});
