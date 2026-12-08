from pathlib import Path
import re
root=Path(r'C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser')
server=root/'server.py'; main=root/'main.jsx'
s=server.read_text(encoding='utf-8-sig')
m=main.read_text(encoding='utf-8-sig')
# Disable Gemini as an active provider and remove Gemini-assisted address candidate fallback.
repls_s=[
("AI_PROVIDERS=('gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')","AI_PROVIDERS=('groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')"),
("choices=candidates_with_gemini(raw,geo_hints) if geo_hints else address_candidates(raw)","choices=address_candidates(raw)"),
("provider not in ('groq','gemini','openrouter','mistral','cloudflare','sambanova','freellmapi')","provider not in ('groq','openrouter','mistral','cloudflare','sambanova','freellmapi')"),
("path in ('/api/local-gemini-key','/api/local-groq-key','/api/local-openrouter-key','/api/local-mistral-key','/api/local-cloudflare-key','/api/local-sambanova-key','/api/local-freellmapi-key')","path in ('/api/local-groq-key','/api/local-openrouter-key','/api/local-mistral-key','/api/local-cloudflare-key','/api/local-sambanova-key','/api/local-freellmapi-key')"),
("provider in ('gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi')","provider in ('groq','openrouter','mistral','cloudflare','sambanova','freellmapi')"),
("provider not in ('','groq','gemini','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')","provider not in ('','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')"),
]
for old,new in repls_s:
    if old not in s: print('SERVER MISSING:',old)
    else: s=s.replace(old,new)
# Main UI: Gemini no longer offered or enabled in provider registry.
m_repls=[
("const AI_PROVIDER_NAMES={gemini:'Gemini',groq:","const AI_PROVIDER_NAMES={groq:"),
("const[geminiKey,setGeminiKey]=useState(()=>localStorage.getItem('bdris-gemini-key')||'');",""),
("const key=({gemini:geminiKey,groq:groqKey,","const key=({groq:groqKey,"),
("if(['gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi' ,'auto','rules'].includes(j.provider))","if(['groq','openrouter','mistral','cloudflare','sambanova','freellmapi' ,'auto','rules'].includes(j.provider))"),
("({gemini:setGeminiKey,groq:setGroqKey,","({groq:setGroqKey,"),
]
for old,new in m_repls:
    if old not in m: print('MAIN MISSING:',old)
    else: m=m.replace(old,new)
# Remove Gemini from dropdown options and provider list UI.
m=m.replace('<option value="gemini">Gemini \u001a Rules</option>','')
# Remove the dedicated Gemini key controls block, if present.
pattern=r'<label>Gemini API key.*?</div><small>key browser.*?</small></div>'
m2,n=re.subn(pattern,'',m,flags=re.S)
if n!=1: print('Gemini panel regex matches:',n)
else: m=m2
# write after all transformations
server.write_text(s,encoding='utf-8')
main.write_text(m,encoding='utf-8')
print('WROTE source changes; Gemini provider disabled; DeepSeek CDP mapping retained')
