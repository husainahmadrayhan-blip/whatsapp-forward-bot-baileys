const assert=require('assert'),path=require('path'),fs=require('fs');
const {chromium}=require(process.env.PREVIEW_PLAYWRIGHT||'playwright');
const fill=require('./V153-Engine/src/preview-name-fill');
const person={firstNameBn:'আব্দুর',lastNameBn:'রহমান',firstNameEn:'ABDUR',lastNameEn:'RAHMAN'};
const labels=['নামের প্রথম অংশ (বাংলায়):','নামের শেষ অংশ বাংলায়','নামের প্রথম অংশ ইংরেজিতে','নামের শেষ অংশ ইংরেজিতে'];
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.PREVIEW_CHROME||undefined,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:500}});
  const variants=[
   labels.map(l=>`<tr><td>${l}</td><td></td></tr>`).join(''),
   labels.map(l=>`<tr><td><span>${l}</span></td><td style="display:none;width:0;height:0;visibility:hidden;opacity:0"></td></tr>`).join(''),
   labels.map(l=>`<div class="row"><div class="label"><span>${l}</span></div><div style="display:none;width:0;height:0"></div></div>`).join(''),
   labels.map(l=>`<div class="row"><div class="label"><b><span>${l}</span></b></div><div style="width:0;height:0;overflow:hidden"></div></div>`).join(''),
   labels.map(l=>`<div class="row"><label>${l}</label></div>`).join('')
  ];
  for(let i=0;i<variants.length;i++){
   await page.setContent(`<meta charset="utf-8"><style>body{font-family:Arial;font-size:16px}.row{display:flex;gap:20px;margin:16px}.label{width:280px}td{padding:10px}</style>${i<2?'<table>'+variants[i]+'</table>':variants[i]}`);
   await page.addStyleTag({content:'@font-face{font-family:BDRISPreviewBangla;src:url(data:font/ttf;base64,'+fs.readFileSync(path.join(__dirname,'Make-Server/fonts/NotoSerifBengali-Regular.ttf')).toString('base64')+')} body{font-family:BDRISPreviewBangla,sans-serif}'});
   const report=await page.evaluate(fill,person);
   await page.evaluate(async()=>await document.fonts.ready);assert.equal(report.filled.length,4,JSON.stringify(report));
   const values=await page.locator('[data-preview-name]').evaluateAll(nodes=>nodes.map(n=>({text:n.textContent,width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height,visible:getComputedStyle(n).visibility,parent:getComputedStyle(n.parentElement).display})));
   assert.deepEqual(values.map(v=>v.text),Object.values(person));assert(values.every(v=>v.width>0&&v.height>=21&&v.visible==='visible'&&v.parent!=='none'),JSON.stringify(values));
   const second=await page.evaluate(fill,{firstNameBn:'OTHER',lastNameBn:'OTHER',firstNameEn:'OTHER',lastNameEn:'OTHER'});assert.equal(second.alreadyFilled.length,4,JSON.stringify(second));
   if(i===2&&process.env.PREVIEW_TEST_SHOT)await page.screenshot({path:process.env.PREVIEW_TEST_SHOT});
  }
  console.log('PASS: Chromium rendered 5 layouts, all four names visibly sized; existing names preserved.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
