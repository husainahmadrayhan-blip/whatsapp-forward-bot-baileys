from pathlib import Path
import re
root=Path(r'C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser')
server=root/'server.py'; main=root/'main.jsx'
sv=server.read_text(encoding='utf-8-sig')
jsx=main.read_text(encoding='utf-8-sig')
# Make the HTTP parse and provider-test allowlists reject Gemini explicitly.
sv=sv.replace("('gemini','groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini','auto','rules')","('groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini','auto','rules')")
sv=sv.replace("('groq','gemini','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')","('groq','openrouter','mistral','cloudflare','sambanova','freellmapi','playwright-gemini')")
sv=sv.replace("('groq','gemini','openrouter','mistral','cloudflare','sambanova','freellmapi')","('groq','openrouter','mistral','cloudflare','sambanova','freellmapi')")
# Remove explicit Gemini dropdown item.
jsx=re.sub(r'<option value="gemini">Gemini[^<]*</option>','',jsx)
server.write_text(sv,encoding='utf-8')
main.write_text(jsx,encoding='utf-8')
print('Gemini provider allowlists/dropdown finalized.')
