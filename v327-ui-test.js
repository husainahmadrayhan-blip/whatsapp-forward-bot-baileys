const assert=require('assert/strict'),fs=require('fs'),http=require('http'),path=require('path');
const {chromium}=require(process.env.PREVIEW_PLAYWRIGHT||'playwright');
(async()=>{
 const posts=[];let cfg={baseUrl:'http://127.0.0.1:3001/v1',model:'auto:fast'},provider='auto';
 const server=http.createServer((req,res)=>{
  let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
   if(req.url.startsWith('/api/')){
    if(req.method==='POST'){const body=JSON.parse(raw);posts.push({url:req.url,body});if(req.url==='/api/local-freellmapi-key'&&!body.delete)cfg={baseUrl:body.baseUrl,model:body.routerModel};if(req.url==='/api/local-ai-config')provider=body.provider;}
    const json=req.url==='/api/version'?{version:'v328-strict-provider-20261014'}:req.url==='/api/local-ai-config'?{provider}:req.url==='/api/local-freellmapi-config'?cfg:req.url==='/api/provider/test'?{ok:true,modelAvailable:true,generationTested:true}:{ok:true,districts:[],offices:[]};
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(json));return;
   }
   const file=path.join(__dirname,'V153-Engine/react-parser/dist',req.url.split('?')[0]==='/'?'index.html':req.url.split('?')[0]);res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});res.end(fs.readFileSync(file));
  });
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:process.env.PREVIEW_CHROME,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByLabel('FreeLLMAPI Local Base URL').fill('http://127.0.0.1:3011/v1');await page.getByLabel('FreeLLMAPI Model',{exact:true}).fill('auto:reliable');await page.getByLabel('FreeLLMAPI Unified key').fill('freellmapi-test');
  await page.getByRole('button',{name:'FreeLLMAPI সেভ',exact:true}).click();await page.getByText('freellmapi key browser এবং Local Bot-এ সেভ হয়েছে',{exact:true}).waitFor();
  assert.equal(posts.at(-1).body.baseUrl,'http://127.0.0.1:3011/v1');
  await page.getByRole('button',{name:'সংযোগ ও JSON পরীক্ষা',exact:true}).click();await page.getByText(/freellmapi key সংযোগ সফল/).waitFor();assert.equal(posts.at(-1).body.routerModel,'auto:reliable');
  await page.getByLabel('AI Provider নির্বাচন').selectOption('freellmapi');await page.waitForTimeout(100);assert.equal(posts.at(-1).body.provider,'freellmapi');
  await page.reload();assert.equal(await page.getByLabel('FreeLLMAPI Unified key').inputValue(),'freellmapi-test');await page.waitForTimeout(100);assert.equal(await page.getByLabel('FreeLLMAPI Local Base URL').inputValue(),'http://127.0.0.1:3011/v1');
  await page.getByLabel('AI Provider নির্বাচন').selectOption('cloudflare');await page.waitForTimeout(100);
  await page.locator('textarea.source-textarea').fill('Name: AMIN\nDOB: 01/02/2000');
  await page.getByRole('button',{name:'JSON তৈরি করুন',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.source-panel .error')?.textContent.includes('সার্ভার সংস্করণ'));
  assert.deepEqual(posts.filter(x=>x.url==='/api/parse').map(x=>x.body.provider),['cloudflare','']);
  await page.goto('http://127.0.0.1:'+server.address().port+'/?review=test');assert.equal(await page.getByLabel('FreeLLMAPI Unified key').count(),0);
  console.log('PASS: React save/test/reload and Cloudflare failure calls only Cloudflare then Rules; public review hides keys.');
 }finally{await browser.close();await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
