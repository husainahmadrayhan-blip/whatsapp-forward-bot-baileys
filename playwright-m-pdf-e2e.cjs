const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:9222');
 const pages=browser.contexts().flatMap(c=>c.pages());
 const page=pages.find(p=>p.url().includes('web.whatsapp.com'))||pages[0];
 if(!page)throw new Error('WhatsApp Web tab not found');
 const header=await page.locator('header').innerText().catch(()=> '');
 if(!header.toLowerCase().includes('husainahmadrayhan'))throw new Error('Own WhatsApp chat not confirmed; stopped without sending. Header='+header);
 const composer=page.locator('div[contenteditable=true][role=textbox]');
 if(await composer.count()!==1)throw new Error('WhatsApp composer is not unique');
 const before=await page.locator('body').innerText();
 await composer.fill('/m');await composer.press('Enter');await page.waitForTimeout(3500);
 const afterCommand=(await page.locator('body').innerText()).slice(-1800);
 const demo=`📋 DEMO FORMAT — শুধু /m PDF পরীক্ষা
নাম (বাংলা): মোঃ ডেমো পরীক্ষার্থী
Name (English): Md Demo Candidate
জন্ম তারিখ: 01/01/2000
Date of Birth: 01/01/2000
লিঙ্গ: পুরুষ
Gender: Male
পিতার নাম (বাংলা): মোঃ ডেমো পিতা
Father Name (English): Md Demo Father
মাতার নাম (বাংলা): মোছাঃ ডেমো মাতা
Mother Name (English): Demo Mother
জন্মস্থান (বাংলা): লাঙ্গলকোট, কুমিল্লা
Place of Birth (English): Laksam, Cumilla
স্থায়ী ঠিকানা:
বাড়ি: ১২/এ
গ্রাম: পাঁচগাও চরপাড়া
ডাকঘর: সনডেলি
ওয়ার্ড: ০৩
ইউনিয়ন: নিশন্তনপুর
উপজেলা: লাঙ্গলকোট
জেলা: কুমিল্লা
Permanent Address:
House: 12/A
Village: Panchgaon Charpara
Post Office: Shondayle
Ward: 03
Union: Nishantanpur
Upazila: Laksam
District: Cumilla`;
 await composer.fill(demo);await composer.press('Enter');
 await page.waitForTimeout(90000);
 const tail=(await page.locator('body').innerText()).slice(-5000);
 const media=await page.locator('div.message-in,div.message-out').evaluateAll(es=>es.slice(-15).map(e=>({text:(e.innerText||'').slice(0,600),media:!!e.querySelector('a[href*="blob"],img,video,[data-testid*="document"],[data-icon*="document"]'),labels:e.querySelectorAll('img,video').length})));
 console.log(JSON.stringify({header,commandReply:afterCommand,tail,lastMessages:media,hasPdf:media.some(m=>/pdf/i.test(m.text)||m.media),startedFrom:before.slice(-500)},null,2));
 await browser.close();
})().catch(e=>{console.error(e.stack||e);process.exit(1)});
