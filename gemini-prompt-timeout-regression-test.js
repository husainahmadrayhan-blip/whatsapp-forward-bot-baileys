'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');
const root=__dirname;
const gateway=fs.readFileSync(path.join(root,'ai_provider_gateway.js'),'utf8');
const bridge=fs.readFileSync(path.join(root,'V153-Engine/react-parser/gemini_bridge.py'),'utf8');
const app=fs.readFileSync(path.join(root,'V153-Engine/src/react-application.js'),'utf8');
assert(gateway.includes("timeoutMs:provider==='gemini'?150000:provider==='freellmapi'?90000:60000"),
  'Gemini Bot-to-Parser timeout must exceed Python Gemini 120s timeout');
assert(bridge.includes("diag('PROMPT_READY',rawChars=len(raw),promptChars=len(prompt_text),requestBytes=len(body),model=MODEL)"),
  'Gemini must log that the complete prompt payload was prepared for dispatch');
assert(bridge.includes("diag('HTTP_REQUEST_START',timeoutSeconds=120)"),
  'Python Gemini HTTP timeout should remain 120 seconds');
assert(app.includes("config?.timeoutMs||90000"),
  'Bot parser request must use the provider-specific timeout supplied by the gateway');
console.log('Gemini prompt dispatch + timeout contract: PASS');
