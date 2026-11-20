const fs = require('fs');
const p = 'C:\\projacts\\whatsapp-forward-bot-baileys\\index.js';
let s = fs.readFileSync(p, 'utf8');

const fnStart = s.indexOf('async function tryAutoSolveMakeCaptcha(');
if (fnStart === -1) throw new Error('tryAutoSolveMakeCaptcha not found');

const fnEnd = s.indexOf('\nasync function ', fnStart + 10);
if (fnEnd === -1) throw new Error('next async function not found');

const nextFn = `async function tryAutoSolveMakeCaptcha(session, captchaDataUrl){
    try{
      assertMakeSessionActive(session);
      const m=String(captchaDataUrl||'').match(/^data:([^;,]+)?;base64,(.+)$/s); if(!m)return null;
      const media={mimetype:m[1]||'image/png',data:m[2],filename:'captcha.png'};
      let cnnItem=null, paddleItem=null, geminiItem=null;

      const cnnDisabled = /^(1|true|yes|off|disabled)$/i.test(String(process.env.DISABLE_CNN || '1').trim());

      // 1. Local PaddleOCR (+ ddddocr & original-scaled) first, using the same pipeline as captcha_ocr_lab.html / paddle_lab_server.py.
      if(typeof runPaddleOcrOnImage === 'function'){
        try{
          const paddleStarted=Date.now();
          const paddleRes=await runPaddleOcrOnImage(media.data);
          paddleItem=normalizeCaptchaExpr(paddleRes, 'paddle');
          console.log('[MAKE CAPTCHA PADDLE]',JSON.stringify({
            source: 'captcha_ocr_lab_pipeline',
            expression: paddleItem?.expr || sanitizeCaptchaRawString(paddleRes).slice(0,100),
            accepted: paddleItem?.expr || null,
            rescued: Boolean(paddleItem?.rescued),
            ms: Date.now()-paddleStarted
          }));
        }catch(paddleError){console.log('[MAKE CAPTCHA PADDLE FAILED]',paddleError.message);}
      }

      // 2. Local Custom CNN (disabled by default unless ENABLE_CNN=1).
      const cnnExplicitlyEnabled = /^(1|true|yes|on|enabled)$/i.test(String(process.env.ENABLE_CNN || '').trim());
      if(!cnnDisabled || cnnExplicitlyEnabled){
        try{
          const cnnStarted=Date.now();
          const cnnRes=await runCnnCaptcha(media);
          cnnItem=normalizeCaptchaExpr(cnnRes, 'cnn');
          console.log('[MAKE CAPTCHA CNN]',JSON.stringify({
            expression: cnnItem?.expr || sanitizeCaptchaRawString(cnnRes).slice(0,100),
            accepted: cnnItem?.expr || null,
            rescued: Boolean(cnnItem?.rescued),
            suspicious: cnnItem ? isSuspiciousCaptchaResult(cnnItem) : true,
            agreesWithPaddle: !!(cnnItem && paddleItem && cnnItem.expr === paddleItem.expr),
            ms: Date.now()-cnnStarted
          }));
        }catch(cnnError){console.log('[MAKE CAPTCHA CNN FAILED]',cnnError.message);}
      }else{
        console.log('[MAKE CAPTCHA CNN] skipped (CNN off; PaddleOCR path active)');
      }

      const paddleValid = paddleItem && !isSuspiciousCaptchaResult(paddleItem) && !paddleItem.rescued;
      const cnnValid = cnnItem && !isSuspiciousCaptchaResult(cnnItem) && !cnnItem.rescued;

      let chosen = null;
      if(paddleValid && cnnValid){
        chosen = paddleItem.expr === cnnItem.expr ? paddleItem : paddleItem;
      }else if(paddleValid){
        chosen = paddleItem;
      }else if(cnnValid){
        chosen = cnnItem;
      }

      // 3. Gemini fallback only when local OCR did not produce a valid explicit expression AND Gemini is not in 429 cooldown.
      if(!chosen && Date.now() >= _geminiQuotaCooldownUntil){
        try{
          const geminiStarted=Date.now();
          const geminiRes=await makeGeminiReadImage(media,'captcha');
          geminiItem=normalizeCaptchaExpr(geminiRes?.expression || '', 'gemini');
          console.log('[MAKE CAPTCHA GEMINI]',JSON.stringify({
            expression: geminiItem?.expr || sanitizeCaptchaRawString(geminiRes?.expression || '').slice(0,100),
            accepted: geminiItem?.expr || null,
            agreesWithCnn: !!(cnnItem && geminiItem && cnnItem.expr === geminiItem.expr),
            agreesWithPaddle: !!(paddleItem && geminiItem && paddleItem.expr === geminiItem.expr),
            ms: Date.now()-geminiStarted
          }));
        }catch(geminiError){
          const msg = String(geminiError?.message || geminiError || '');
          if(/429|quota|rate-limit/i.test(msg)){
            _geminiQuotaCooldownUntil = Date.now() + 5 * 60 * 1000;
            console.log('[MAKE CAPTCHA GEMINI COOLDOWN] 429 quota hit; skipping Gemini for 5m');
          }else{
            console.log('[MAKE CAPTCHA GEMINI FAILED]',msg);
          }
        }

        if(geminiItem && !isSuspiciousCaptchaResult(geminiItem) && !geminiItem.rescued){
          chosen = geminiItem;
        }
      }

      assertMakeSessionActive(session);
      if(!chosen)return null;
      const mm=chosen.match;
      const captcha=String(chosen.ans);
      console.log(\`[MAKE CAPTCHA AUTO] \${mm[1]} \${mm[2]} \${mm[3]} = \${captcha} (via \${chosen.sourceTag}\${chosen.rescued ? '-rescued' : ''})\`);
      console.log('[MAKE CAPTCHA AUTO] AUTO_VERIFY_START session='+String(session.serverSessionId||'').slice(0,8));
      if(session._makeCaptchaSubmitPending) {console.warn('[MAKE CAPTCHA AUTO] DUPLICATE_SUBMIT_BLOCKED'); return {__autoCaptchaFailed:true,category:'SUBMIT_IN_PROGRESS',error:'CAPTCHA submission already in progress'};}
      session._makeCaptchaSubmitPending=true;
      let verified;
      try { verified = await makeApi('/api/submit-captcha',{sessionId:session.serverSessionId,captcha,captureVerified:session.mode==='verified'},session); } finally {session._makeCaptchaSubmitPending=false;}
      assertMakeSessionActive(session);

`;

s = s.slice(0, fnStart) + nextFn + s.slice(fnEnd);

const retryOld = `                if(autoResult?.__autoCaptchaFailed){
                    console.log('[MAKE CAPTCHA AUTO] first submit failed; fetching fresh CAPTCHA for one automatic retry');
                    const fresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                    session.serverSessionId=fresh.sessionId;
                    const freshUrl=String(fresh.captchaImage||'');
                    autoResult=await tryAutoSolveMakeCaptcha(session,freshUrl);
                    assertMakeSessionActive(session);
                if(autoResult?.__autoCaptchaFailed && autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                        console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE after retry; no further CAPTCHA');
                        throw new Error(autoResult.error);
                    }
                if(autoResult?.__autoCaptchaFailed){
                        console.log('[MAKE CAPTCHA AUTO] automatic retry failed; fetching a live CAPTCHA for manual fallback');
                        const manualFresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=manualFresh.sessionId;
                        session.step='captcha';
                        const manualUrl=String(manualFresh.captchaImage||'');
                        const manualMatch=manualUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
                        if(!manualMatch) throw new Error('Fresh CAPTCHA image পাওয়া যায়নি');
                        const manualMedia={mimetype:manualMatch[1]||'image/png',data:manualMatch[2],filename:'captcha.png'};
                        const manualCaption='⚠️ Auto CAPTCHA দুইবার verify হয়নি। নতুন LIVE CAPTCHA দেওয়া হলো—শুধু এই নতুন CAPTCHA-র code/হিসাব পাঠান।';
                        rememberMakeBotReply(manualCaption);
                        await client.sendMessage(message.from,manualMedia,{caption:manualCaption});
                        return true;
                    }
                }`;

const retryNew = `                if(autoResult?.__autoCaptchaFailed){
                    const maxAutoRetries = Math.max(1, Math.min(4, Number(process.env.MAKE_CAPTCHA_MAX_RETRIES || 3)));
                    let retryAttempt = 0;
                    while(autoResult?.__autoCaptchaFailed && retryAttempt < maxAutoRetries){
                        if(autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                            console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE after retry; no further CAPTCHA');
                            throw new Error(autoResult.error);
                        }
                        retryAttempt += 1;
                        console.log(\`[MAKE CAPTCHA AUTO] submit failed; fetching fresh CAPTCHA for retry \${retryAttempt}/\${maxAutoRetries}\`);
                        const fresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=fresh.sessionId;
                        const freshUrl=String(fresh.captchaImage||'');
                        autoResult=await tryAutoSolveMakeCaptcha(session,freshUrl);
                        assertMakeSessionActive(session);
                    }
                    if(autoResult?.__autoCaptchaFailed && autoResult.category==='BDRIS_DATA_INCOMPLETE'){
                        console.log('[MAKE VERIFY STOP] BDRIS_DATA_INCOMPLETE after retry; no further CAPTCHA');
                        throw new Error(autoResult.error);
                    }
                    if(autoResult?.__autoCaptchaFailed){
                        console.log(\`[MAKE CAPTCHA AUTO] automatic retry failed after \${retryAttempt} attempt(s); fetching a live CAPTCHA for manual fallback\`);
                        const manualFresh=await makeApi('/api/init-search',{brn:session.brn,dob:session.dob},session);
                        session.serverSessionId=manualFresh.sessionId;
                        session.step='captcha';
                        const manualUrl=String(manualFresh.captchaImage||'');
                        const manualMatch=manualUrl.match(/^data:([^;,]+)?;base64,(.+)$/s);
                        if(!manualMatch) throw new Error('Fresh CAPTCHA image পাওয়া যায়নি');
                        const manualMedia={mimetype:manualMatch[1]||'image/png',data:manualMatch[2],filename:'captcha.png'};
                        const manualCaption=\`⚠️ Auto CAPTCHA \${retryAttempt + 1}বার verify হয়নি। নতুন LIVE CAPTCHA দেওয়া হলো—শুধু এই নতুন CAPTCHA-র code/হিসাব পাঠান।\`;
                        rememberMakeBotReply(manualCaption);
                        await client.sendMessage(message.from,manualMedia,{caption:manualCaption});
                        return true;
                    }
                }`;

if (!s.includes(retryOld)) throw new Error('retryOld block not found');
s = s.replace(retryOld, retryNew);

fs.writeFileSync(p, s, 'utf8');
console.log('CNN_OFF_PADDLE_PATH_AND_3X_RETRY_DONE');
