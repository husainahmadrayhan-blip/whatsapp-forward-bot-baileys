from pathlib import Path
p=Path(r"C:\projacts\whatsapp-forward-bot-baileys\V153-Engine\react-parser\server.py")
lines=p.read_text(encoding='utf-8-sig').splitlines()
out=[]
for line in lines:
 if 'source_tokens=set(re.findall' in line:
  line="                                source_tokens=set(re.findall(r'[^\\W_]+',clean(source or '')))"
 elif 'raw_tokens=set(re.findall' in line:
  line="                                raw_tokens=set(re.findall(r'[^\\W_]+',raw_norm))"
 elif 'value_tokens=set(re.findall' in line:
  line="                                value_tokens=set(re.findall(r'[^\\W_]+',clean(value)))"
 elif "if field=='nameBn': grounded=grounded and bool(re.search" in line:
  line="                                    if field=='nameBn': grounded=grounded and any(0x0980<=ord(ch)<=0x09ff for ch in value) and not any(ch.isdigit() for ch in value)"
 elif "grounded=(v=='FEMALE'" in line:
  line="                                    grounded=(v=='FEMALE' and bool(FEMALE.search(raw)) and not bool(MALE.search(raw))) or (v=='MALE' and bool(MALE.search(raw)) and not bool(FEMALE.search(raw))) or (v=='THIRD_GENDER' and bool(re.search(r'third\\s*gender|third_gender',raw,re.I)))"
 out.append(line)
p.write_text('\n'.join(out)+'\n',encoding='utf-8')
print('ASCII_SAFE_REGEX_FIX')
